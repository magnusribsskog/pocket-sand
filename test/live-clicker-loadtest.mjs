// Pocket Sand — a clicker that is running while you do something else, in a
// real Chromium with the extension loaded and real (trusted) mouse and keys.
//
//   node test/live-clicker-loadtest.mjs          (CHROME=/path/to/chromium to override; see find-chrome.mjs)
//
// Two field reports, Magnus, 2026-12-22:
//   1. the click rate of a live clicker went back to the stored value unless
//      the edit was finished within one interval;
//   2. a running clicker kept taking Bug Jar's pick. Since then Bug Jar pauses
//      the clickers, and only the user starts them again.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromePath } from "./find-chrome.mjs";

const EXT = process.env.EXT || join(dirname(fileURLToPath(import.meta.url)), "..", "extension");
const S = mkdtempSync(join(tmpdir(), "mt-live-"));
const BTN = (id, top) => `<button id="${id}" style="position:absolute;left:40px;top:${top}px;width:120px;height:40px">${id}</button>`;
const COUNT = `<script>window.n = {}; window.ev = [];
  for (const b of document.querySelectorAll("button")) for (const t of ["mousedown", "mouseup", "click"])
    b.addEventListener(t, e => { ev.push(b.id + ":" + t); if (t === "click") n[b.id] = (n[b.id] || 0) + 1; });</script>`;
const PAGE = `<!DOCTYPE html><meta charset="utf-8"><body style="margin:0">${BTN("alpha", 40)}${BTN("beta", 140)}${BTN("gamma", 240)}
<p id="t" style="position:absolute;left:40px;top:340px;width:200px">Words here</p>
<iframe id="fr" src="/frame.html" style="position:absolute;left:40px;top:420px;width:300px;height:200px"></iframe>${COUNT}`;
const FRAME = `<!DOCTYPE html><meta charset="utf-8"><body style="margin:0">${BTN("inner", 40)}${COUNT}`;
const server = createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end(q.url.startsWith("/frame") ? FRAME : PAGE); });
await new Promise(r => server.listen(0, "127.0.0.1", r));
const URL0 = `http://127.0.0.1:${server.address().port}/page.html`;
const PORT = 9400 + Math.floor(Math.random() * 90);
const chrome = spawn(chromePath(), ["--headless=new", "--disable-gpu", "--no-sandbox", `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${S}/prof`, `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`,
  "--window-size=1200,900", URL0], { stdio: "ignore" });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const J = async (p, init) => (await fetch(`http://127.0.0.1:${PORT}` + p, init)).json();
async function waitFor(f, ms = 8000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await Promise.resolve().then(f).catch(() => null); if (v) return v; await sleep(100); } return null; }
let seq = 0;
async function conn(ws) {
  const w = new WebSocket(ws), pend = new Map(), events = [];
  w.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { pend.get(m.id)?.(m); pend.delete(m.id); } else events.push(m); };
  await new Promise(r => w.onopen = r);
  return { events, close: () => w.close(), send: (method, params = {}) => new Promise((r, no) => { const i = ++seq; pend.set(i, r);
    w.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pend.delete(i)) no(new Error(method + " got no answer")); }, 15000); }) };
}
let passed = 0, failed = 0;
const ok = (n, c, d = "") => { c ? passed++ : failed++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${c ? "" : "  — " + (typeof d === "string" ? d : JSON.stringify(d))}`); };
const watchdog = setTimeout(() => { console.log("FAIL  the run took over 5 minutes"); chrome.kill("SIGKILL"); process.exit(1); }, 300000);

try {
  const page = await waitFor(async () => (await J("/json/list")).find(t => t.type === "page" && t.url === URL0), 30000);
  if (!page) throw new Error("Chromium did not open the test page within 30 seconds");
  const P = await conn(page.webSocketDebuggerUrl);
  await P.send("Runtime.enable"); await P.send("Page.enable");
  const evalAt = async (expression, contextId) => {
    const r = (await P.send("Runtime.evaluate", { expression, contextId, returnByValue: true, awaitPromise: true })).result;
    if (!r || r.exceptionDetails) throw new Error((r && r.exceptionDetails.exception?.description) || "no such context");
    return r.result.value;
  };
  // The extension's world in the page, or in its frame.
  const world = (path, ms) => waitFor(async () => {
    for (const e of P.events.filter(e => e.method === "Runtime.executionContextCreated").reverse()) {
      const c = e.params.context;
      if (c.auxData?.type === "isolated" && await evalAt(`!!window.__MT && location.pathname === "${path}"`, c.id).catch(() => false)) return c.id;
    }
  }, ms);
  let top, sub;
  const HELP = `window.R = chrome.dom.openOrClosedShadowRoot(document.getElementById("pocket-sand-root"));
    window.make = (id, o = {}, go = true) => { const el = document.getElementById(id), r = el.getBoundingClientRect();
      const c = __MT.makeClicker({ mode: "element", fp: __MT.fingerprint(el), x: r.right + 30, y: r.top + 46, intervalMs: 1000, stopAfterMin: 0, ...o });
      if (go) __MT.start(c); return c; }; 1`;
  async function worlds() {
    top = await world("/page.html", 6000);
    if (!top) { await P.send("Page.reload"); top = await world("/page.html", 15000); }   // the first load can beat the extension
    sub = await world("/frame.html", 15000);
    await evalAt(HELP, top); await evalAt(HELP, sub);
  }
  await worlds();
  const iso = x => evalAt(x, top), inSub = x => evalAt(x, sub), inPage = x => evalAt(x);
  const extId = await iso("chrome.runtime.id");

  const mouse = (type, x, y, button = "none", buttons = 0) => P.send("Input.dispatchMouseEvent", { type, x, y, button, buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
  async function clickAt([x, y], button = "left") {
    await mouse("mouseMoved", x, y); await mouse("mousePressed", x, y, button, button === "right" ? 2 : 1); await mouse("mouseReleased", x, y, button);
  }
  async function key(k, code, vk, modifiers = 0) {
    await P.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers, text: k === "Enter" ? "\r" : k.length === 1 && !modifiers ? k : undefined });
    P.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk }).catch(() => {});
  }
  const box = js => iso(`(() => { const r = (${js}).getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()`);
  const mid = async js => { const [x, y, w, h] = await box(js); return [x + w / 2, y + h / 2]; };
  const field = sel => `R.querySelector(${JSON.stringify(sel)})`;
  const val = sel => iso(`${field(sel)}.value`);
  const openPanel = async v => { await clickAt(await mid(`${v}.iconEl`), "right"); await waitFor(() => iso(`${field(".panel")}.style.display === "block"`)); };
  const clear = async () => { await iso("ReportKit.disarm(); ReportKit.close(); __MT.removeAll(); 1"); await inSub("__MT.removeAll(); 1"); await inPage("n = {}; ev.length = 0; 1"); };
  const n = id => inPage(`n.${id} || 0`);

  // ── 1. Editing a live clicker ─────────────────────────────────────────────
  await iso(`window.c = make("alpha"); 1`);
  await openPanel("c");
  {
    const [x, y, w, h] = await box(field(".p-interval"));
    const up = [x + w - 8, y + h / 2 - 5];
    await mouse("mouseMoved", ...up); await mouse("mousePressed", ...up, "left", 1);
    await sleep(1400); const early = +await val(".p-interval");
    await sleep(1400);
    await mouse("mouseReleased", ...up, "left"); const late = +await val(".p-interval");
    ok("holding the arrow of a live clicker's rate keeps counting through its clicks", early > 1000 && late > early + 10, { early, late });
    ok("and letting go applies the new rate", await iso("c.intervalMs") === late, { field: late, stored: await iso("c.intervalMs") });
    await key("Escape", "Escape", 27); await openPanel("c");
    ok("THE REPORTED BUG: the panel, opened again, still has the new rate", +await val(".p-interval") === late, await val(".p-interval"));
    ok("the clicker never stopped", await iso("c.running") && await n("alpha") >= 3, await n("alpha"));
  }
  await iso("c.intervalMs = 1000; 1");
  await clickAt(await mid(field(".p-action")));
  const open1 = await iso(`${field(".p-action")}.matches(":open")`); await sleep(1500);
  ok("an open dropdown stays open through a click", open1 && await iso(`${field(".p-action")}.matches(":open")`), { open1 });
  await key("Escape", "Escape", 27); await clear();

  await iso(`window.c = make("alpha", { sensor: { fp: __MT.fingerprint(document.getElementById("t")), cond: "contains", value: "Words" } }); 1`);
  await openPanel("c");
  for (const [sel, text, prop] of [[".p-interval", "1200", "c.intervalMs"], [".p-jitter", "10", "c.jitterMs"], [".p-nmax", "500", "c.stopAfterN"],
                                   [".p-tmax", "45", "c.stopAfterMin"], [".p-sval", "Wor", "c.sensor.value"]]) {
    await clickAt(await mid(field(sel))); await key("a", "KeyA", 65, 2);
    const kept = [];
    for (let i = 0; i < text.length; i++) { await key(text[i], "", text.charCodeAt(i)); await sleep(800); kept.push(await val(sel) === text.slice(0, i + 1)); }
    await key("Tab", "Tab", 9);
    ok(`${sel} typed slowly keeps every key and applies, still running`, kept.every(Boolean) && String(await iso(prop)) === text && await iso("c.running"),
       { kept, stored: await iso(prop) });
  }
  await clear();
  await iso(`window.c = make("alpha", { action: "hold" }); 1`); await openPanel("c");
  await clickAt(await mid(field(".p-hold"))); await key("a", "KeyA", 65, 2);
  for (const k of "900") await key(k, "Digit" + k, 48 + +k);
  await key("Tab", "Tab", 9);
  ok(".p-hold applies while holding", await iso("c.holdMs === 900 && c.running"));
  await clear();

  // ── 2. Bug Jar pauses the clickers ────────────────────────────────────────
  const pop = await J(`/json/new?chrome-extension://${extId}/popup.html`, { method: "PUT" });
  const Q = await conn(pop.webSocketDebuggerUrl);
  const inPop = async x => (await Q.send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true })).result.result.value;
  await waitFor(() => inPop("typeof Basket === 'object'"));
  const tab = await inPop(`chrome.tabs.query({}).then(ts => ts.find(t => t.url === ${JSON.stringify(URL0)}).id)`);
  await P.send("Page.bringToFront");
  const arm = async () => { if (!await inPop(`chrome.tabs.sendMessage(${tab}, { type: "report-arm" }, { frameId: 0 }).then(r => r.armed)`)) throw new Error("not armed"); await sleep(250); };
  const NOTE = `${"R"}.querySelector(".jarnote")`;
  const note = () => iso(`!!${NOTE} && ${NOTE}.getBoundingClientRect().height > 0 && ${NOTE}.textContent.replace(/\\s+/g, " ").trim()`);
  const cardShown = () => iso(`[...document.querySelectorAll("[data-bug-jar-ui]")].some(h => chrome.dom.openOrClosedShadowRoot(h)?.querySelector("iframe"))`);
  const cardTarget = () => waitFor(async () => (await J("/json/list")).find(t => /\/card\.html/.test(t.url)));
  const here = () => clickAt([0, 0]).then(async () => clickAt(await mid(`R.querySelector(".jn-here")`)));
  const WORDS = "All clickers paused for Bug Jar. Click here to restart clickers.";
  const P0 = [80, 366];   // on "Words here"

  await iso(`window.a = make("alpha"); window.b = make("beta", { mode: "point", x: 100, y: 160 }); window.g = make("gamma", {}, false); 1`);
  await inSub(`window.i = make("inner", { intervalMs: 400 }); 1`);
  await sleep(1700); await arm();
  const n0 = [await n("alpha"), await n("beta"), await inSub("i.count")];
  for (let k = 0; k < 16; k++) { await mouse("mouseMoved", 60 + k * 5, 362 + k % 5); await sleep(200); }
  ok("THE REPORTED BUG: with two clickers going, Bug Jar waits for the user's own click", await iso("ReportKit.armed") && !await cardShown());
  ok("every clicker holds still, in the frame too", JSON.stringify([await n("alpha"), await n("beta"), await inSub("i.count")]) === JSON.stringify(n0), n0);
  ok("they are waiting, not stopped", await iso("a.running && b.running && a.misses === 0 && a.count > 0"));
  ok("no notice while pointing", await note() === false, await note());
  ok("nor in the frame", await inSub(`!R.querySelector(".jarnote") || R.querySelector(".jarnote").getBoundingClientRect().height === 0`));
  await inPage(`for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
    document.getElementById("alpha").dispatchEvent(new PointerEvent(t, { bubbles: true, clientX: 100, clientY: 60 })); 1`);
  ok("a click made by the page's own script does not pick", await iso("ReportKit.armed") && !await cardShown());
  await inPage("ev.length = 0; 1");
  await clickAt(P0);
  let C = await cardTarget();
  const K = C && await conn(C.webSocketDebuggerUrl);
  const inCard = async x => (await K.send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true })).result.result.value;
  ok("the real click picks what it was on", !!C && !!await waitFor(async () => (await inCard("document.getElementById('seen').textContent")).includes("Words here")));
  ok("and the page hears none of it", (await inPage("ev.length")) === 0, await inPage("ev"));
  await sleep(1300);
  ok("still paused while the card is open", await n("alpha") === n0[0] + 1);   // +1: the scripted click above
  await waitFor(() => inCard("!document.getElementById('add').disabled"));
  await inCard("document.getElementById('add').click()").catch(() => {}); K.close();
  await waitFor(async () => !await cardShown());
  await sleep(1300);
  ok("saving the bug does not restart them", await n("alpha") === n0[0] + 1 && await inSub("i.count") === n0[2]);
  ok("the notice says so, in Magnus's words", await note() === WORDS, await note());
  await openPanel("a");
  ok("the panel's status says why it waits", /^paused for Bug Jar/.test(await iso(`R.querySelector(".status").textContent`)), await iso(`R.querySelector(".status").textContent`));
  await key("Escape", "Escape", 27);
  // Both notices at once.
  await iso(`window.sn = R.querySelector(".storenote:not(.jarnote)"); sn.querySelector(".sn-msg").textContent = "x"; sn.style.display = "block"; 1`);
  { const p = await box("sn"), q = await box(NOTE);
    ok("the storage notice and this one fit side by side", p[3] > 0 && q[3] > 0 && (p[1] + p[3] <= q[1] || q[1] + q[3] <= p[1]), { p, q }); }
  await iso(`sn.style.display = "none"; 1`);

  await arm(); ok("arming again hides the notice", await note() === false);
  await key("Escape", "Escape", 27); await sleep(200);
  ok("Escape: still paused, and the notice is back", await note() === WORDS && await iso("!!a.paused && !!b.paused"));

  await inPage("n = {}; 1"); const counts = await iso("[a.count, b.count]"), subCount = await inSub("i.count");
  await iso(`R.querySelector(".jn-here").focus(); 1`); await key("Enter", "Enter", 13);
  await sleep(350);
  ok("'here' works from the keyboard, and fires no burst", await n("alpha") <= 1 && await n("beta") <= 1 && await note() === false, [await n("alpha"), await n("beta"), await note()]);
  await sleep(2300);
  ok("both go on from their counts", await iso(`a.count > ${counts[0]} && b.count > ${counts[1]} && a.count <= ${counts[0]} + 3`), [counts, await iso("[a.count, b.count]")]);
  ok("so does the one in the frame", await inSub(`i.count > ${subCount} && !i.paused`));
  ok("the one the user never started stays stopped", await iso("!g.running && g.count === 0"));

  // One by one.
  await arm(); await key("Escape", "Escape", 27); await sleep(200);
  await clickAt(await mid("a.iconEl"));
  ok("a paused clicker's own icon restarts that one", await iso("a.running && !a.paused && !!b.paused") && await note() === WORDS);
  await arm();
  ok("arming again pauses it too, and keeps the other", await iso("!!a.paused && !!b.paused"));
  await key("Escape", "Escape", 27); await sleep(200);
  await openPanel("a"); await clickAt(await mid(field(".p-toggle"))); await key("Escape", "Escape", 27);
  ok("STOP on a paused clicker stops it", await iso("!a.running && !a.paused"));
  await iso("__MT.removeClicker(b); 1");
  ok("with none left paused here, the notice goes", await note() === false);
  await inSub("__MT.stopAll(); 1");
  await arm(); await key("Escape", "Escape", 27); await sleep(200);
  ok("with nothing running there is no pause and no notice", await note() === false && await iso("!a.paused && !g.paused"));
  await clear();

  // The other ways Bug Jar ends.
  const ends = {
    "Cancel": async () => { const p = await iso(`(() => { const r = [...document.querySelectorAll("[data-bug-jar-ui]")].map(h => chrome.dom.openOrClosedShadowRoot(h)).find(r => r.querySelector(".shield")).querySelectorAll(".notice button")[1].getBoundingClientRect(); return [r.x + 9, r.y + 9]; })()`); await clickAt(p); },
    "the time-out": async () => { await iso("ReportKit.arm({ timeout: 200 }); 1"); await sleep(500); },
    "leaving the tab": async () => { await Q.send("Page.bringToFront"); await sleep(500); await P.send("Page.bringToFront"); await sleep(200); },
    "closing the card": async () => { await clickAt(P0); await cardTarget(); await waitFor(cardShown); await iso("ReportKit.close(); 1"); },
    "the page removing the card": async () => { await clickAt(P0); await cardTarget(); await waitFor(cardShown); await inPage(`document.querySelector("[data-bug-jar-ui]").remove(); 1`); },
  };
  for (const [name, end] of Object.entries(ends)) {
    await iso(`window.a = make("alpha", { intervalMs: 300 }); 1`); await sleep(400); await arm(); await end(); await sleep(200);
    const before = await n("alpha"); await sleep(900);
    ok(`${name}: paused, with the notice`, !await cardShown() && await note() === WORDS && await n("alpha") === before, [await cardShown(), await note(), before, await n("alpha")]);
    await here(); await sleep(700);
    ok(`${name}: and 'here' restarts it`, await n("alpha") > before && await note() === false);
    await clear();
  }

  // Hold: stays held, its timer waits.
  await iso(`window.h = make("alpha", { action: "hold", holdMs: 1500 }); 1`); await sleep(200); await arm(); await sleep(2000);
  ok("a held press stays held through the pause", (await inPage("ev.join()")) === "alpha:mousedown" && await iso("h.running && !!h.held"), await inPage("ev"));
  await key("Escape", "Escape", 27); await sleep(200); await here(); await sleep(1700);
  ok("and is let go when its time is up after the restart", (await inPage("ev.join()")) === "alpha:mousedown,alpha:mouseup,alpha:click", await inPage("ev"));
  await clear();

  // A guarded one-shot.
  await iso(`window.o = make("alpha", { navGuard: true }); 1`); await sleep(1200); await arm(); await sleep(3500);
  ok("a guarded one-shot does not fire during the pause", await n("alpha") === 0 && await iso("o.running && !!o.paused"));
  await key("Escape", "Escape", 27); await sleep(200); await here();
  ok("it fires once after the restart", !!await waitFor(async () => await n("alpha") === 1 && await iso("!o.running"), 6000), await iso("o.status"));
  await clear();

  // The time limit does not run out during the pause; the user can still start one.
  await iso(`window.a = make("alpha", { intervalMs: 300, stopAfterMin: 0.05 }); 1`); await sleep(500); await arm(); await sleep(3200);
  await iso(`window.b = make("beta", { mode: "point", x: 100, y: 160, intervalMs: 200 }); 1`); await sleep(700);
  ok("a clicker the user starts while pointing runs, and clicks the page, not Bug Jar", await n("beta") >= 2 && await iso("ReportKit.armed"), await n("beta"));
  await key("Escape", "Escape", 27); await sleep(200); await here(); await sleep(700);
  ok("a time limit does not run out during the pause", await iso("a.running"), await iso("a.status"));
  await clear();

  // Auto-start arriving during the pause, in the page and in a frame that loads then.
  await inSub(`make("inner", { intervalMs: 200, autoStart: true }, false); 1`); await sleep(600);
  await iso(`window.a = make("alpha", { intervalMs: 300 }); 1`); await sleep(300); await arm();
  await inPage(`document.getElementById("fr").contentWindow.location.reload(); 1`); await sleep(500);
  sub = await world("/frame.html", 8000); await evalAt(HELP, sub); await sleep(4000);
  const ST = "(c => c && { running: c.running, paused: !!c.paused, count: c.count, status: c.status })([...__MT.clickers.values()][0])";
  const st = await inSub(ST);
  ok("an auto-start in a frame that loads during the pause waits too", st && st.running && st.paused && st.count === 0, st);
  await key("Escape", "Escape", 27); await sleep(200); await here(); await sleep(900);
  ok("and starts with the others", (await inSub(ST)).count > 0, await inSub(ST));
  await clear();

  // A reload forgets the pause: auto-start does as it always did.
  await iso(`window.a = make("alpha", { intervalMs: 300, autoStart: true }); 1`); await sleep(700); await arm();
  await key("Escape", "Escape", 27); await sleep(200);
  P.events.length = 0; await P.send("Page.reload"); await sleep(500); await worlds();
  await waitFor(() => iso(`${ST}?.count > 0`), 9000);
  const re = await iso(ST);
  ok("after a reload the pause is forgotten and auto-start starts", re && re.running && !re.paused && re.count > 0, re);
  await arm(); await P.send("Page.reload"); P.events.length = 0; await sleep(300); await worlds(); await arm(); await sleep(4200);
  const wait = await iso(ST);
  ok("an auto-start that comes due while Bug Jar is armed waits", wait && wait.paused && wait.count === 0 && await iso("ReportKit.armed"), wait);
  await key("Escape", "Escape", 27); await sleep(200);
  ok("with the notice to restart it", await note() === WORDS); await here(); await sleep(800);
  ok("which does", (await iso(ST)).count > 0, await iso(ST));
  Q.close(); P.close();
} catch (e) { ok("the run got to its end", false, e.stack); }
clearTimeout(watchdog); chrome.kill("SIGKILL"); server.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
