// Pocket Sand — a clicker that is running while you do something else, in a
// real Chromium with the extension loaded and real (trusted) mouse and keys.
//
//   node test/live-clicker-loadtest.mjs          (CHROME=/path/to/chromium to override; see find-chrome.mjs)
//   HEIGHT=700 node test/live-clicker-loadtest.mjs          (a viewport of that height)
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
const BTN = (id, top, left = 40) => `<button id="${id}" style="position:absolute;left:${left}px;top:${top}px;width:120px;height:40px">${id}</button>`;
const COUNT = `<script>window.n = {}; window.ev = [];
  for (const b of document.querySelectorAll("button")) for (const t of ["mousedown", "mouseup", "click"])
    b.addEventListener(t, e => { ev.push(b.id + ":" + t); if (t === "click") n[b.id] = (n[b.id] || 0) + 1; });</script>`;
const PAGE = `<!DOCTYPE html><meta charset="utf-8"><body style="margin:0">${BTN("alpha", 40)}${BTN("beta", 140)}${BTN("gamma", 240)}
<p id="t" style="position:absolute;left:40px;top:340px;width:200px">Words here</p>
<iframe id="fr" src="/frame.html" style="position:absolute;left:40px;top:420px;width:300px;height:200px"></iframe>
${BTN("thief", 40, 800)}<input id="own" style="position:absolute;left:800px;top:700px">${COUNT}
<script>window.steal = () => own.focus(); window.down = () => {};
  thief.addEventListener("click", () => steal()); thief.addEventListener("mousedown", () => down());</script>`;
const FRAME = `<!DOCTYPE html><meta charset="utf-8"><body style="margin:0">${BTN("inner", 40)}<input id="grab" style="position:absolute;left:200px;top:150px;width:60px">${COUNT}
<script>onmessage = () => grab.focus();</script>`;
const server = createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end(q.url.startsWith("/frame-tiny") ? FRAME.replace("top:40px", "top:4px") : q.url.startsWith("/frame") ? FRAME : PAGE); });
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
const watchdog = setTimeout(() => { console.log("FAIL  the run took over 12 minutes"); chrome.kill("SIGKILL"); process.exit(1); }, 720000);

try {
  const page = await waitFor(async () => (await J("/json/list")).find(t => t.type === "page" && t.url === URL0), 30000);
  if (!page) throw new Error("Chromium did not open the test page within 30 seconds");
  const P = await conn(page.webSocketDebuggerUrl);
  await P.send("Runtime.enable"); await P.send("Page.enable");
  if (process.env.HEIGHT) await P.send("Emulation.setDeviceMetricsOverride", { width: 1200, height: +process.env.HEIGHT, deviceScaleFactor: 1, mobile: false });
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
    if (!top || !await evalAt("typeof ReportKit === 'object'", top)) { P.events.length = 0; await P.send("Page.reload"); top = await world("/page.html", 15000); }   // the first load can beat the extension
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
  const on = id => mid(`document.getElementById("${id}")`), blank = async () => [700, await inPage("innerHeight") - 30];
  const openPanel = async v => { await clickAt(await mid(`${v}.iconEl`), "right"); await waitFor(() => iso(`${field(".panel")}.style.display === "block"`)); };
  const clear = async () => { await iso("ReportKit.disarm(); ReportKit.close(); __MT.removeAll(); 1"); await inSub("__MT.removeAll(); 1"); await inPage("n = {}; ev.length = 0; scrollTo(0, 0); 1"); };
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

  // ── 1b. The panel is a form: typed text is a draft until it is committed ───
  const fill = async (sel, text) => { await clickAt(await mid(field(sel))); await key("a", "KeyA", 65, 2); if (!text) await key("Backspace", "Backspace", 8); for (const k of text) await key(k, "", /\w/.test(k) ? k.charCodeAt(0) : 0);
    if (!await iso(`${field(sel)} === R.activeElement`)) ok(`(the keys "${text}" went into ${sel})`, false, await state()); };
  const enter = () => key("Enter", "Enter", 13), escape = () => key("Escape", "Escape", 27), tabKey = () => key("Tab", "Tab", 9);
  const shut = () => iso(`${field(".panel")}.style.display === "none"`);
  const state = async () => ({ shown: await val(".p-interval"), stored: await iso("c.intervalMs"), running: await iso("c.running"), closed: await shut(),
    focus: await iso(`document.activeElement.id + "/" + (R.activeElement?.className || "")`), own: await inPage("own.value") });
  const is = async (name, shown, stored, more = {}) => { await sleep(150); const s = await state();
    ok(name, s.shown === String(shown) && s.stored === stored && Object.entries(more).every(([k, v]) => s[k] === v), s); };
  const begin = async (o = {}, go = true, id = "alpha") => { await clear(); await inPage(`own.value = ""; 1`); await iso(`window.c = make("${id}", ${JSON.stringify(o)}, ${go}); 1`); await openPanel("c"); };

  // The page takes the focus when our click lands: it goes back to the field.
  const HERE = "pocket-sand-root/p-interval", STEAL = "steal = () => own.focus(); down = () => {}; own.onblur = null; 1";
  await begin({}, true, "thief"); await fill(".p-interval", "3"); await sleep(1300);
  await is("a page that takes the focus at our click gives it back, and nothing is committed", 3, 1000, { running: true, focus: HERE });
  await key("5", "Digit5", 53);
  await is("the next key goes on where the typing was", 35, 1000, { own: "", focus: HERE });
  await enter(); await is("and Enter commits it", 35, 35, { running: true });
  const left = (modifiers = 0) => key("ArrowLeft", "ArrowLeft", 37, modifiers);
  for (const [name, move, want] of [["the caret inside a number", [0, 0], "12534"], ["a selection in a number", [0, 8, 8], "154"]]) {
    await begin({}, true, "thief"); await fill(".p-interval", "1234"); for (const m of move) await left(m);
    await sleep(1300); await key("5", "Digit5", 53);
    await is(`${name} is where it was`, want, 1000, { own: "" });
  }
  await begin({ sensor: { fp: await iso(`__MT.fingerprint(document.getElementById("t"))`), cond: "contains", value: "Words" } }, true, "thief");
  await fill(".p-sval", "Word"); await left(); await left(8); await left(8);
  const sel = () => iso(`(f => [f === R.activeElement, f.selectionStart, f.selectionEnd, f.selectionDirection].join())(${field(".p-sval")})`);
  await sleep(1300); ok("so is a selection in a text field, with its direction", await sel() === "true,1,3,backward", await sel());

  await begin({}, true, "thief"); await fill(".p-interval", "3"); await inPage("steal = () => document.activeElement.blur(); 1"); await sleep(1300);
  await is("a page that only drops the focus gives it back too", 3, 1000, { focus: HERE });
  await inPage("window.fights = 0; steal = () => { own.onblur = () => { fights++; own.focus(); }; own.focus(); own.onblur && (n.steals = (n.steals || 0) + 1); }; 1");
  await waitFor(() => inPage("n.steals === 1")); await sleep(100);
  ok("a page that fights back gets one attempt and keeps the focus", await inPage("fights") === 1, await inPage("fights"));
  await is("and the draft is untouched", 3, 1000, { focus: "own/", running: true });
  await inPage(STEAL);

  await begin({}, true, "thief"); await fill(".p-interval", "3");
  await inPage("document.body.style.height = '4000px'; steal = () => own.focus({ preventScroll: true }); scrollTo(0, 2000); 1"); await sleep(1300);
  ok("giving it back does not scroll the page", await inPage("scrollY") === 2000, await inPage("scrollY"));
  await is("though the field is out of sight", 3, 1000, { focus: HERE });
  await inPage("document.body.style.height = ''; scrollTo(0, 0); 1"); await inPage(STEAL);

  // Only a field that had the focus, and never against the person.
  await begin({}, true, "thief"); await fill(".p-interval", "35"); await inPage("own.scrollIntoView(); 1"); await clickAt(await on("own")); const s0 = await n("thief"); await sleep(1300);
  await is("a real press in the page's field leaves ours for good", 35, 35, { focus: "own/" }); ok("through a later click", await n("thief") > s0);
  await begin({}, true, "thief"); await fill(".p-interval", "1500"); await tabKey(); await sleep(1700);
  await is("a real Tab commits, and the next field keeps the focus", 1500, 1500, { focus: "pocket-sand-root/p-jitter" });
  for (const how of ["close", "remove"]) {
    await begin({}, true, "thief"); await fill(".p-interval", "3");
    await inPage(`steal = () => { document.getElementById("pocket-sand-root").shadowRoot.querySelector(".b-${how}").click(); own.focus(); }; 1`); await sleep(1300);
    ok(`a click that makes the page ${how} the panel's clicker leaves the focus alone`.replace("close the panel's clicker", "close the panel"),
       await shut() && (await state()).focus === "own/", await state());
    await inPage(STEAL);
  }

  // Hold presses and lets go through the same path.
  await begin({ action: "hold", holdMs: 2500 }, true, "thief"); await fill(".p-hold", "9"); await waitFor(() => iso("!c.running")); await sleep(100);
  ok("letting go of a hold gives the focus back", await n("thief") === 1 && (await state()).focus === "pocket-sand-root/p-hold" && await val(".p-hold") === "9", await state());
  await begin(); await fill(".p-interval", "3"); await inPage("down = () => own.focus(); 1");
  await iso(`window.d = make("thief", { action: "hold" }); 1`);
  await is("and so does pressing, by another clicker than the panel's", 3, 1000, { focus: HERE }); ok("which is holding", await iso("!!d.held"));
  await inPage(STEAL);

  // A page that takes the focus later, not during our click, keeps it.
  // It does so once, after the typing, or it could come between the keys.
  const robbed = async (text, o = {}) => { await begin(o, false, "thief"); await fill(".p-interval", text);
    await inPage("steal = () => { steal = () => {}; setTimeout(() => own.focus()); }; 1"); await iso("__MT.start(c); 1");
    await waitFor(() => inPage("document.activeElement === own")); await sleep(300); const s = await state();
    ok(`(a draft of "${text}" that has lost the focus)`, s.shown === text && s.focus === "own/" && s.stored === (o.intervalMs || 1000), s); };
  await robbed("3");
  await is("a page that takes the focus does not commit a half-typed rate", 3, 1000, { running: true, focus: "own/" });
  await key("5", "Digit5", 53);
  await is("the next key goes to the page's own field, and the draft stays", 3, 1000, { own: "5" });
  await clickAt(await mid(field(".p-interval"))); await key("End", "End", 35); await key("5", "Digit5", 53); await enter();
  await is("typing on from the draft and Enter commits the whole number", 35, 35, { running: true });
  await robbed("", { intervalMs: 700 }); await openPanel("c");
  await is("an emptied field whose focus is taken leaves the stored rate alone", 700, 700);
  await robbed("35"); await clickAt(await blank());
  await is("a draft that lost the focus to the page commits at the person's next click elsewhere", 35, 35);
  await robbed("35"); await clickAt(await mid(field(".b-close"))); await openPanel("c");
  await is("and at CLOSE", 35, 35);
  await inPage(STEAL);

  // Nothing but the person changes a draft.
  await begin(); await fill(".p-interval", "3"); await iso(`${field(".p-interval")}.value = "1000"; 1`); await sleep(1300);
  await is("a field changed by something else gets its draft back", 3, 1000);
  await key("End", "End", 35); await key("5", "Digit5", 53); await iso(`${field(".p-interval")}.value = "1000"; 1`); await enter();
  await is("and the draft is what gets committed", 35, 35);

  // Every way of finishing.
  for (const [name, end] of Object.entries({ "Enter": enter, "Tab": tabKey, "a click on the page": async () => clickAt(await blank()),
    "CLOSE": async () => clickAt(await mid(field(".b-close"))), "opening the panel again": () => openPanel("c") })) {
    await begin(); await fill(".p-interval", "35"); await end(); await sleep(150);
    if (await shut()) await openPanel("c");
    await is(`${name} commits a rate, and the clicker runs on`, 35, 35, { running: true });
  }
  await begin(); await fill(".p-interval", "35"); await enter(); await sleep(1000); const c0 = await n("alpha"); await sleep(1000);
  ok("a committed rate is the running clicker's rate from its next interval", await n("alpha") >= c0 + 10, [c0, await n("alpha")]);
  await begin(); await fill(".p-interval", "35"); await escape();
  await is("Escape cancels the draft and shows the stored rate", 1000, 1000, { closed: false });
  await escape(); await is("Escape without a draft closes the panel", 1000, 1000, { closed: true });

  await begin(); await iso(`window.d = make("beta", { intervalMs: 2000 }, false); 1`);
  await fill(".p-interval", "35"); await iso(`d.iconEl.focus(); 1`); await key("c", "KeyC", 67); await sleep(200);
  ok("opening another clicker's panel commits the draft to the one it was typed for", await iso("c.intervalMs === 35 && d.intervalMs === 2000") && await val(".p-interval") === "2000",
     [await iso("[c.intervalMs, d.intervalMs]"), await val(".p-interval")]);

  // Only what was typed, and what was stored is what shows.
  await begin(); await fill(".p-interval", "3"); await iso(`${field(".p-auto")}.click(); 1`);
  await is("a checkbox commits itself, not a half-typed rate", 3, 1000); ok("the checkbox did commit", await iso("c.autoStart"));
  await begin(); await iso("c.jitterMs = 7; 1"); await fill(".p-interval", "500"); await enter();
  ok("a commit writes only the field that was typed in", await iso("c.intervalMs === 500 && c.jitterMs === 7"), await iso("[c.intervalMs, c.jitterMs]"));
  for (const [text, want] of [["10", 30], ["", 700], ["-5", 700], ["1e", 700]]) {
    await begin({ intervalMs: 700 }); await fill(".p-interval", text); await enter();
    await is(`a rate of "${text}" shows what was stored`, want, want);
  }
  for (const [text, want] of [["0", 0], ["", 9], ["-1", 9], ["0.5", 9]]) {
    await begin({ stopAfterN: 9 }, false); await fill(".p-nmax", text); await enter();
    ok(`a click limit of "${text}" is ${want}`, await iso("c.stopAfterN") === want && await val(".p-nmax") === String(want), [await iso("c.stopAfterN"), await val(".p-nmax")]);
  }

  // What a commit sets off besides.
  const pickOption = (sel, v) => iso(`${field(sel)}.value = "${v}"; ${field(sel)}.dispatchEvent(new Event("change", { bubbles: true })); 1`);
  await begin(); await pickOption(".p-action", "hold");
  ok("changing the action stops a running clicker", await iso(`c.action === "hold" && !c.running`));
  await begin(); await iso(`${field(".p-navguard")}.click(); 1`);
  ok("so does the navigation guard", await iso("c.navGuard && !c.running"));
  await begin({ sensor: { fp: await iso(`__MT.fingerprint(document.getElementById("t"))`), cond: "contains", value: "Words" } }, false);
  await iso(`c._sensorLast = "x"; 1`); await fill(".p-sval", "here"); await tabKey();
  ok("changing the watched value resets the baseline", await iso(`c.sensor.value === "here" && c._sensorLast === undefined`));
  await iso(`c._sensorLast = "x"; 1`); await pickOption(".p-scond", "changes");
  ok("and so does its condition", await iso(`c.sensor.cond === "changes" && c._sensorLast === undefined`));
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

  await iso(`window.a = make("alpha"); window.b = make("beta", { mode: "point", x: 100, y: 160 }); window.g = make("gamma", {}, false); 1`);
  await inSub(`window.i = make("inner", { intervalMs: 400 }); 1`);
  await sleep(1700); await arm();
  const n0 = [await n("alpha"), await n("beta"), await inSub("i.count")];
  const [wx, wy] = await on("t");
  for (let k = 0; k < 16; k++) { await mouse("mouseMoved", wx - 40 + k * 5, wy - 2 + k % 5); await sleep(200); }
  ok("THE REPORTED BUG: with two clickers going, Bug Jar waits for the user's own click", await iso("ReportKit.armed") && !await cardShown());
  ok("every clicker holds still, in the frame too", JSON.stringify([await n("alpha"), await n("beta"), await inSub("i.count")]) === JSON.stringify(n0), n0);
  ok("they are waiting, not stopped", await iso("a.running && b.running && a.misses === 0 && a.count > 0"));
  ok("no notice while pointing", await note() === false, await note());
  ok("nor in the frame", await inSub(`!R.querySelector(".jarnote") || R.querySelector(".jarnote").getBoundingClientRect().height === 0`));
  await inPage(`for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
    document.getElementById("alpha").dispatchEvent(new PointerEvent(t, { bubbles: true, clientX: 100, clientY: 60 })); 1`);
  ok("a click made by the page's own script does not pick", await iso("ReportKit.armed") && !await cardShown());
  await inPage("ev.length = 0; 1");
  await clickAt(await on("t"));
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
  await iso("__MT.removeClicker(b); 1"); await sleep(400);
  ok("with none left paused here but one in the frame, the notice stays", await note() === WORDS, await note());
  await inSub("__MT.stopAll(); 1");
  ok("and goes with the last one", !!await waitFor(async () => await note() === false, 3000), await note());
  await arm(); await key("Escape", "Escape", 27); await sleep(200);
  ok("with nothing running there is no pause and no notice", await note() === false && await iso("!a.paused && !g.paused"));
  await clear();

  // The other ways Bug Jar ends.
  // Without a card there is nothing to close, and the clickers would be paused all the same.
  const cardOpen = async () => { if (!await cardTarget() || !await waitFor(cardShown)) throw new Error("the card never came"); };
  const ends = {
    "the whole page, from the popup": async () => { await key("Escape", "Escape", 27); await clear(); await iso(`window.a = make("alpha", { intervalMs: 300 }); 1`); await sleep(400);
        await inPop(`chrome.tabs.sendMessage(${tab}, { type: "report-page" }, { frameId: 0 })`); await cardOpen(); await iso("ReportKit.close(); 1"); },
    "the time-out": async () => { await iso("ReportKit.arm({ timeout: 200 }); 1"); await sleep(500); },
    "leaving the tab": async () => { await Q.send("Page.bringToFront"); await sleep(500); await P.send("Page.bringToFront"); await sleep(200); },
    "closing the card": async () => { await clickAt(await on("t")); await cardOpen(); await iso("ReportKit.close(); 1"); },
    "the page removing the card": async () => { await clickAt(await on("t")); await cardOpen(); await inPage(`document.querySelector("[data-bug-jar-ui]").remove(); 1`); },
  };
  for (const [name, end] of Object.entries(ends)) {
    await iso(`window.a = make("alpha", { intervalMs: 300 }); 1`); await sleep(400); await arm(); await end(); await sleep(200);
    const before = await n("alpha"); await sleep(900);
    ok(`${name}: paused, with the notice`, !await cardShown() && await note() === WORDS && await n("alpha") === before, [await cardShown(), await note(), before, await n("alpha")]);
    await here(); await sleep(700);
    ok(`${name}: and 'here' restarts it`, await n("alpha") > before && await note() === false);
    await clear();
  }

  // The page cannot pass its own cover off as ours.
  await iso(`window.a = make("alpha", { intervalMs: 200 }, false); 1`);
  await inPage(`window.cover = Object.assign(document.createElement("div"), { id: "cover" }); cover.style.cssText = "position:fixed;inset:0;background:#888;z-index:111"; document.body.append(cover); 1`);
  await iso("__MT.start(a); 1"); await sleep(900);
  const covered0 = await n("alpha");
  await inPage(`cover.setAttribute("data-bug-jar-ui", ""); 1`); await sleep(900);
  ok("a page's cover marked data-bug-jar-ui still covers", covered0 === 0 && await n("alpha") === 0, [covered0, await n("alpha"), await iso("a.status")]);
  await iso(`window.b = make("beta", { mode: "point", x: 100, y: 160, intervalMs: 200 }); 1`); await sleep(700);
  ok("for a point clicker too", await n("beta") === 0, await n("beta"));
  await inPage("cover.remove(); 1"); await clear();
  await inSub(`window.i = make("inner", { intervalMs: 200 }, false); 1`);
  await inSub(`window.cover = document.createElement("div"); cover.setAttribute("data-bug-jar-ui", ""); cover.style.cssText = "position:fixed;inset:0;background:#888;z-index:111"; document.body.append(cover); __MT.start(i); 1`); await sleep(900);
  ok("and in a frame", await inSub("i.count") === 0, await inSub("i.count"));
  await inSub("cover.remove(); 1"); await clear();

  // One notice for the whole tab, in the top frame.
  const tiny = async () => {
    await inPage(`window.tf = document.createElement("iframe"); tf.src = "/frame-tiny.html"; tf.style.cssText = "position:absolute;left:800px;top:500px;width:170px;height:48px"; document.body.append(tf); 1`);
    const w = await world("/frame-tiny.html", 10000); await evalAt(HELP, w);
    await evalAt(`window.t = make("inner", { intervalMs: 300 }); 1`, w); await sleep(500);
    await arm(); await key("Escape", "Escape", 27); await sleep(400);
    return x => evalAt(x, w);
  };
  const gone = () => waitFor(async () => await note() === false, 3000);
  { let inTiny = await tiny();
    ok("a clicker paused in a small frame: the notice is in the top page", await note() === WORDS && await inTiny("!!t.paused"), await note());
    ok("and not in the frame", await inTiny(`R.querySelector(".jarnote").getBoundingClientRect().height === 0`));
    const at = await inTiny("t.count"); await sleep(1300);
    ok("it stays up", await note() === WORDS); await here(); await sleep(700);
    ok("and 'here' restarts the one in the frame", await inTiny("t.running && !t.paused && t.count") > at && !!await gone());
    for (const [how, end] of [["restarted", "__MT.start(t)"], ["stopped", "__MT.stop(t)"], ["removed", "__MT.removeClicker(t)"]]) {
      await inPage("tf.remove(); 1"); inTiny = await tiny(); const up = await note();
      await inTiny(end + "; 1");
      ok(`the notice goes when the frame's clicker is ${how}`, up === WORDS && !!await gone(), up);
    }
    await inPage("tf.remove(); 1"); await tiny(); const up = await note(); await inPage("tf.remove(); 1");
    ok("and when the frame itself goes away", up === WORDS && !!await gone(), up); }
  await clear();

  // The page's own scripts can reach into our shadow root. They end no pause.
  const PR = (d = "document") => `${d}.getElementById("pocket-sand-root").shadowRoot`, FD = `document.getElementById("fr").contentDocument`;
  const paused = async () => await iso("[a, g, h].every(c => c.running && c.paused && __MT.clickers.has(c.id)) && !!h.held && a.action === 'click' && !a.navGuard && a.count") && await inSub("i.running && !!i.paused && i.count");
  const pauseAll = async () => { await clear(); await iso(`window.a = make("alpha", { intervalMs: 300 }); window.g = make("gamma", { intervalMs: 300 }); window.h = make("beta", { action: "hold" }); 1`);
    await inSub(`window.i = make("inner", { intervalMs: 300 }); 1`); await sleep(700); await arm(); await escape(); await sleep(400); };
  const script = async (name, js) => { if (!await paused()) await pauseAll(); await openPanel("a"); const c0 = await iso("a.count + g.count") + await inSub("i.count");
    await inPage(`{ const press = (el, key) => { for (const t of ["keydown", "keypress", "keyup"]) el.dispatchEvent(new KeyboardEvent(t, { key, code: key === " " ? "Space" : key, keyCode: key === " " ? 32 : 13, bubbles: true, cancelable: true, composed: true })); };
      const click = el => { for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) el.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, composed: true, detail: 1 })); el.click(); }; ${js} } 1`); await sleep(700);
    ok(`the page's script on ${name} leaves the pause alone`, !!await paused() && await iso("a.count + g.count") + await inSub("i.count") === c0 && await note() === WORDS, [await iso("[a, g, h].map(c => [c.running, !!c.paused, c.count, c.action])"), await inSub("[i.running, !!i.paused, i.count]")]); };
  await pauseAll(); ok("(top page, hold and frame are paused)", !!await paused());
  await script('"here", clicked', `click(${PR()}.querySelector(".jn-here"))`);
  await script('"here", with keys', `press(${PR()}.querySelector(".jn-here"), "Enter"); press(${PR()}.querySelector(".jn-here"), " ")`);
  await script("the icons, clicked", `for (const i of ${PR()}.querySelectorAll(".icon")) click(i)`);
  await script("the icons, clicked once", `for (const i of ${PR()}.querySelectorAll(".icon")) i.click()`);
  await script("the icons, with keys", `for (const i of ${PR()}.querySelectorAll(".icon")) { press(i, "Enter"); }`);
  await script("the icons, with Space", `for (const i of ${PR()}.querySelectorAll(".icon")) { press(i, " "); }`);
  await script("an icon in a frame", `${PR(FD)}.querySelector(".icon").click()`);
  await script("the panel's STOP", `${PR()}.querySelector(".p-toggle").click()`);
  await script("the panel's STOP and then START", `${PR()}.querySelector(".p-toggle").click(); ${PR()}.querySelector(".p-toggle").click()`);
  await script("REMOVE", `${PR()}.querySelector(".b-remove").click()`);
  await script("the action", `{ const f = ${PR()}.querySelector(".p-action"); f.value = "hold"; f.dispatchEvent(new Event("change", { bubbles: true })); }`);
  await script("the navigation guard", `${PR()}.querySelector(".p-navguard").click()`);
  await script("the navigation guard's label", `${PR()}.querySelector(".navopt").click()`);
  await script("the other aim", `${PR()}.querySelector(".p-aim").click()`);
  await script("an icon, right-clicked", `{ const i = ${PR()}.querySelector(".icon"); for (const t of ["pointerdown", "pointerup", "contextmenu"]) i.dispatchEvent(new PointerEvent(t, { button: 2, bubbles: true, cancelable: true, composed: true })); }`);
  // The person's hand and keyboard do.
  const enterKey = () => key("Enter", "Enter", 13), space = () => key(" ", "Space", 32), all = () => iso("[a, g, h].every(c => c.running && !c.paused)");
  for (const [name, press] of [["Enter", enterKey], ["Space", space]]) {
    await pauseAll(); await iso(`R.querySelector(".jn-here").focus(); 1`); await press(); await sleep(700);
    ok(`the person's ${name} on "here" restarts them all`, await all() && await inSub("i.running && !i.paused"), await iso("[a, g, h].map(c => [c.running, !!c.paused])"));
    await pauseAll(); await iso("a.iconEl.focus(); 1"); await press(); await sleep(300);
    ok(`and ${name} on an icon that one`, await iso("a.running && !a.paused && !!g.paused"), await iso("[a, g].map(c => [c.running, !!c.paused])"));
  }
  await pauseAll(); await clickAt(await mid("a.iconEl")); await sleep(300); ok("so does a click on an icon", await iso("a.running && !a.paused && !!g.paused"));
  await openPanel("g"); await clickAt(await mid(field(".p-toggle"))); await sleep(200); ok("a real STOP in the panel stops a paused one", await iso("!g.running && !g.paused"));
  await pauseAll(); await inPop(`chrome.tabs.sendMessage(${tab}, { type: "MT_START_ALL" }).then(() => 1)`); await sleep(300); ok("START ALL restarts them, in the frame too", await all() && await inSub("i.running && !i.paused"));
  await clear(); await iso(`window.a = make("alpha", { intervalMs: 300 }); 1`); await inPage(`${PR()}.querySelector(".icon").click(); 1`); await sleep(200);
  ok("without a pause a script's click on an icon does what it did", await iso("!a.running")); await clear();

  // The page takes the shield away.
  for (const [how, js] of [["removes", "remove()"], ["moves", "parentNode === document.body || document.body.append(document.querySelector('[data-bug-jar-ui]'))"]]) {
    await iso(`window.a = make("alpha", { intervalMs: 300 }); 1`); await sleep(400); await arm();
    await inPage(`document.querySelector("[data-bug-jar-ui]").${js}; 1`); await sleep(150);
    ok(`a page that ${how} the shield disarms Bug Jar, with the notice up`, await iso("!ReportKit.armed && !!a.paused") && await note() === WORDS, [await iso("ReportKit.armed"), await note()]);
    await inPage("ev.length = 0; 1"); await clickAt(await on("beta")); await sleep(300);
    ok("and the next press is the page's", (await inPage("ev.join()")) === "beta:mousedown,beta:mouseup,beta:click" && !await cardShown(), [await inPage("ev"), await cardShown()]);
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

  await iso(`window.o = make("alpha", { navGuard: true, sensor: { fp: __MT.fingerprint(document.getElementById("t")), cond: "contains", value: "Words" } }); 1`);
  await sleep(1200); await arm(); await inPage(`t.textContent = "Changed"; 1`); await key("Escape", "Escape", 27); await sleep(200); await here();
  await sleep(4000); ok("one whose condition changed during the pause waits for it", await iso("o.running && !o.paused") && await n("alpha") === 0 && /^waiting.*Changed/.test(await iso("o.status")), await iso("o.status"));
  await inPage(`t.textContent = "Words here"; 1`); await clear();

  // The time limit does not run out during the pause; the user can still start one.
  await iso(`window.a = make("alpha", { intervalMs: 300, stopAfterMin: 0.05 }); 1`); await sleep(500); await arm(); await sleep(3200);
  await iso(`window.b = make("beta", { mode: "point", x: 100, y: 160, intervalMs: 200 }); 1`); await sleep(700);
  ok("a clicker the user starts while pointing runs, and clicks the page, not Bug Jar", await n("beta") >= 2 && await iso("ReportKit.armed"), await n("beta"));
  await key("Escape", "Escape", 27); await sleep(200); await here(); await sleep(700);
  ok("a time limit does not run out during the pause", await iso("a.running"), await iso("a.status"));
  await clear();

  // Our own interface is never clicked, over a button inside web components too.
  await inPage(`window.wc = 0; window.covers = 0; {
    const box = "position:absolute;left:0;top:0;width:800px;height:600px", o = document.createElement("div"), i = document.createElement("div"), b = document.createElement("button"), v = document.createElement("div");
    o.id = "wc-host"; o.style.cssText = box + ";left:300px;top:100px"; i.style.cssText = b.style.cssText = v.style.cssText = box;
    b.onclick = () => wc++; v.onclick = () => covers++; window.wcCover = v;
    o.attachShadow({ mode: "open" }).append(i); i.attachShadow({ mode: "open" }).append(b); document.body.append(o); } 1`);
  const WCB = `document.getElementById("wc-host").shadowRoot.firstChild.shadowRoot.firstChild`;
  // Goes for the page's button at x, y, where something of ours lies.
  const goes = async (mode, x, y) => { await inPage("wc = covers = 0; 1"); await iso(`window.w = __MT.makeClicker({ mode: "${mode}", x: ${x}, y: ${y}, fp: ${mode === "element"} ? __MT.fingerprint(${WCB}) : null, intervalMs: 200, stopAfterMin: 0 });
    if ("${mode}" === "element") w.el = ${WCB}; w.widget.style.visibility = "hidden"; __MT.start(w); 1`); await sleep(900); return await inPage("wc") === await iso("w.count") && await inPage("wc") >= 3; };
  const over = (js, x, y) => iso(`{ const e = ${js}, r = e.getBoundingClientRect(); e.style.left = (parseFloat(getComputedStyle(e).left) + ${x} - r.x) + "px"; e.style.top = (parseFloat(getComputedStyle(e).top) + ${y} - r.y) + "px"; } 1`);
  for (const mode of ["point", "element"]) {
    const X = 700, Y = 400;   // the middle of the button, where an element clicker aims
    for (const sel of [".b-remove", ".p-toggle"]) {
      await clear(); await iso(`window.d = make("beta", { intervalMs: 60000 }); 1`); await openPanel("d"); await over(field(".panel"), 400, 150);
      const [bx, by] = await mid(field(sel)); await over(field(".panel"), 400 + X - bx, 150 + Y - by);
      ok(`a ${mode} clicker clicks through ${sel} of the panel`, await goes(mode, X, Y) && await iso("__MT.clickers.has(d.id) && d.running"), [await inPage("wc"), await iso("[w.count, w.status, __MT.clickers.has(d.id), d.running]")]);
    }
    await clear(); await iso(`window.d = make("beta", { intervalMs: 60000 }, false); 1`);
    { const [ix, iy] = await mid("d.iconEl"), [wx, wy] = await box("d.widget"); await over("d.widget", wx + X - ix, wy + Y - iy); }
    ok(`a ${mode} clicker clicks through another clicker's icon`, await goes(mode, X, Y) && await iso("!d.running && !d.count"), [await inPage("wc"), await iso("[w.count, w.status, d.running, d.count]")]);
    await clear(); await iso(`window.a = make("alpha", { intervalMs: 300 }); 1`); await sleep(400); await arm(); await key("Escape", "Escape", 27); await sleep(200);
    { const [hx, hy] = await mid(`R.querySelector(".jn-here")`); await iso(`R.querySelector(".notes").style.translate = "${X - hx}px ${Y - hy}px"; 1`); }
    ok(`a ${mode} clicker clicks through the notice`, await goes(mode, X, Y) && await iso("!!a.paused") && await note() === WORDS, [await inPage("wc"), await iso("[w.count, w.status, !!a.paused]")]);
    await iso(`R.querySelector(".notes").style.translate = ""; 1`);
    await clear(); await arm(); await clickAt([X - 100, Y - 100]); await waitFor(cardShown); await sleep(500);
    const card = await iso(`document.elementFromPoint(${X}, ${Y}).hasAttribute("data-bug-jar-ui")`);
    ok(`a ${mode} clicker clicks through Bug Jar's card`, card && await goes(mode, X, Y) && await cardShown(), [card, await inPage("wc"), await iso("[w.count, w.status]")]);
  }
  await clear(); await inPage(`wcCover.setAttribute("data-bug-jar-ui", ""); wcCover.id = "pocket-sand-root"; document.getElementById("wc-host").shadowRoot.firstChild.shadowRoot.append(wcCover); 1`);
  await goes("element", 700, 400);
  ok("a page's own cover inside the web component still covers, whatever it calls itself", await inPage("wc + covers") === 0 && /covered/.test(await iso("w.status")), await iso("w.status"));
  await clear(); await goes("point", 700, 400);
  ok("and a point clicker clicks that cover", await inPage("wc === 0 && covers >= 3"), await inPage("[wc, covers]"));
  await clear(); await inPage(`document.getElementById("wc-host").remove(); 1`);

  // The area of an image map, which only elementFromPoint names.
  const MAP = id => `<img usemap="#${id}-m" width="100" height="60" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"><map name="${id}-m"><area shape="rect" coords="0,0,100,60" href="#${id}"></map>`;
  await inPage(`{ window.hit = []; const o = document.createElement("div"), q = document.createElement("div"); o.id = "maps"; o.innerHTML = ${JSON.stringify(MAP("inpage"))}; q.attachShadow({ mode: "open" }).innerHTML = ${JSON.stringify(MAP("inroot"))};
    o.style.cssText = "position:absolute;left:500px;top:60px;width:100px"; q.style.cssText = "position:absolute;left:0;top:100px"; o.append(q); document.body.append(o);
    o.addEventListener("click", e => { e.preventDefault(); hit.push(e.composedPath()[0].tagName); }); } 1`);
  for (const [where, y] of [["the page", 90], ["a shadow root", 190]]) {
    await clear(); await inPage("hit.length = 0; 1"); await iso(`window.w = __MT.makeClicker({ mode: "point", x: 550, y: ${y}, intervalMs: 200, stopAfterMin: 0 }); __MT.start(w); 1`); await sleep(700);
    ok(`a point clicker on an image map in ${where} clicks its area`, await inPage(`hit.length >= 3 && hit.every(t => t === "AREA")`), await inPage("hit"));
    await iso(`__MT.stop(w); window.d = make("beta", { intervalMs: 60000 }, false); 1`); await openPanel("d"); await over(field(".panel"), 450, 50); await inPage("hit.length = 0; 1"); await iso("__MT.start(w); 1"); await sleep(700);
    ok("under our panel it gets the image, a known limit", await inPage(`hit.length >= 3 && hit.every(t => t === "IMG")`), await inPage("hit"));
  }
  await clear(); await inPage("maps.remove(); 1");

  // Nobody guesses whether the person has left: what is typed stays a draft,
  // and shows that it is one, until the person settles it here.
  const LINE = "Not saved yet: press Enter";
  const marked = (sel = ".p-interval", at = iso) => at(`(l => !!l && l.textContent === ${JSON.stringify(LINE)} && l.getBoundingClientRect().height > 0 && ${field(sel)}.closest(".frow").hasAttribute("data-unsaved"))(${field(".unsaved")})`);
  const unmarked = (at = iso) => at(`!!${field(".unsaved")} && !${field(".unsaved")}.textContent && !R.querySelector("[data-unsaved]")`);
  const stays = async (name, text = "3", at = iso, stored = 1000) => { const got = [await at(`${field(".p-interval")}.value`), await at("c.intervalMs"), await marked(".p-interval", at)];
    ok(name, got[0] === text && got[1] === stored && got[2], got); };
  const saves = async (name, want, at = iso) => { await sleep(200); const got = [await at("c.intervalMs"), await at(`${field(".p-interval")}.value`), await unmarked(at)]; ok(name, got[0] === want && got[1] === String(want) && got[2], got); };

  await begin(); ok("an open panel without a draft shows no mark", await unmarked());
  const shape = () => iso(`JSON.stringify([...R.querySelectorAll(".panel, .panel *")].filter(e => !e.closest(".status, .anchor")).map(e => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }))`);
  const shape0 = await shape();
  await iso(`window.said = 0; if (${field(".unsaved")}) new MutationObserver(() => said++).observe(${field(".unsaved")}, { childList: true, characterData: true, subtree: true }); 1`);
  await fill(".p-interval", "3"); await stays("the first key brings the mark"); for (const k of "456") await key(k, "Digit" + k, 48 + +k);
  ok("it moves nothing in the panel", await shape() === shape0);
  ok("a screen reader hears it once, politely", await iso(`said === 1 && ${field(".unsaved")}.getAttribute("role") === "status"`), await iso("said"));
  ok("it is more than a colour", await marked() && await iso(`getComputedStyle(${field(".p-interval")}).borderTopStyle === "dashed" && /✎/.test(getComputedStyle(${field(".p-interval")}.closest(".frow"), "::before").content)`));
  ok("and it takes no clicks", await marked() && await iso(`(r => R.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) !== ${field(".unsaved")})(${field(".unsaved")}.getBoundingClientRect())`));
  await escape(); await saves("Escape takes it away", 1000);
  await fill(".p-interval", "1000"); ok("what is stored already is not marked", await unmarked()); await fill(".p-interval", "35"); await enter(); await saves("nor is what Enter saved", 35);
  await begin(); await fill(".p-jitter", "7"); ok("the mark is on the field it is about", await marked(".p-jitter") && !await marked(".p-interval")); await tabKey(); await sleep(100); ok("and Tab settles it", await unmarked() && await iso("c.jitterMs === 7"));

  const away = async () => { await Q.send("Page.bringToFront"); await sleep(400); }, back = async () => { await P.send("Page.bringToFront"); await sleep(400); };
  await inPage(`window.FW = fr.contentWindow; FW.go = () => {}; FW.document.getElementById("inner").addEventListener("click", () => { const g = FW.go; FW.go = () => {}; g(); }); 1`);
  for (const [name, js] of [["opens a window", `FW.open("about:blank")`], ["shows an alert", `FW.alert("x")`], ["takes the focus", `FW.document.getElementById("grab").focus()`]]) {
    await begin(); await fill(".p-interval", "3"); await inPage(`FW.go = () => { ${js}; }; 1`); inSub(`make("inner", { intervalMs: 60000 }); 1`).catch(() => {}); await sleep(800);
    if (/alert/.test(js)) await P.send("Page.handleJavaScriptDialog", { accept: true }); else if (/open/.test(js)) ok("(the window did come to the front)", await iso("document.hidden"));
    await sleep(300); await stays(`a clicker in a frame whose page ${name}: still a draft, and marked`); await back();
  }
  for (const [name, js] of [["opens a window", `open("about:blank")`], ["opens one from a timer", `setTimeout(() => open("about:blank"), 50)`], ["shows an alert", `alert("x")`]]) {
    await begin({}, false, "thief"); await fill(".p-interval", "3"); await inPage(`steal = () => { steal = () => {}; ${js}; }; 1`); iso("__MT.start(c); 1").catch(() => {}); await sleep(800);
    if (/alert/.test(js)) await P.send("Page.handleJavaScriptDialog", { accept: true }); else ok("(the window did come to the front)", await iso("document.hidden"));
    await sleep(300); await stays(`a page that ${name} at our click: still a draft, and marked`); await back();
  }
  await begin(); await fill(".p-interval", "3"); await away(); await stays("a tab switch: still a draft, and marked"); await back(); await stays("also when the person comes back");
  await key("5", "Digit5", 53); await enter(); await saves("and can type on", 35);
  await begin({ intervalMs: 600 }, true, "thief"); await fill(".p-interval", "3"); await inPage(`steal = () => { const t = performance.now(); while (performance.now() - t < 250); }; 1`); await sleep(1500); await away(); await sleep(1500);
  await stays("a page that is slow at our click, and a tab switch: still a draft, and marked", "3", iso, 600); await inPage(STEAL); await back();

  // A press in a frame may never be heard, so it settles nothing either.
  for (const [name, set] of [["an ordinary frame", `f.src = "/frame-x.html"`], ["a frame from another site", `f.src = "http://localhost:" + location.port + "/frame-far.html"`], ["a blob: frame", `f.src = URL.createObjectURL(new Blob(["<body>b"], { type: "text/html" }))`],
                             ["a data: frame", `f.src = "data:text/html,<body>d"`], ["a sandboxed srcdoc frame", `f.sandbox = "allow-scripts"; f.srcdoc = "<body>s"`]]) {
    await inPage(`{ const f = document.createElement("iframe"); f.id = "other"; ${set}; f.style.cssText = "position:absolute;left:560px;top:420px;width:200px;height:200px"; document.body.append(f); } 1`); await sleep(1000);
    await begin(); await fill(".p-interval", "35"); await clickAt(await on("other")); await sleep(400);
    ok("(the press went into the frame)", await iso(`!${field(".p-interval")}.matches(":focus")`)); await stays(`a press inside ${name}: marked`, "35");
    await clickAt(await mid(field(".p-interval"))); await enter(); await saves("and Enter in the field saves it", 35); await inPage("other.remove(); 1");
  }

  await begin({}, false, "thief"); await fill(".p-interval", "3"); await clickAt(await on("fr")); await iso("__MT.start(c); 1"); await sleep(300);
  await stays("our click does not fetch the focus back from a frame the person is in"); ok("(the page took it)", (await state()).focus === "own/", await state());

  // The other ways the person settles one.
  const startAll = () => inPop(`chrome.tabs.sendMessage(${tab}, { type: "MT_START_ALL" }).then(() => 1)`);
  await begin({}, false); await fill(".p-interval", "35"); await away(); await startAll(); await saves("START ALL saves what is typed", 35); ok("and starts with it", await iso("c.running")); await back();
  await begin({}, false); await fill(".p-interval", "35"); await clickAt(await mid(field(".p-toggle"))); await saves("so does START", 35); ok("which starts", await iso("c.running"));
  await begin(); await fill(".p-interval", "35"); await inPage(`window.pd = e => e.preventDefault(); window.addEventListener("mousedown", pd); 1`); await clickAt(await blank()); await inPage(`window.removeEventListener("mousedown", pd); 1`);
  await saves("and a press on a page that keeps the focus from moving", 35);
  // A frame's own panel is no different.
  const inFr = async js => { const [x, y, w, h] = await inSub(`(r => [r.x, r.y, r.width, r.height])((${js}).getBoundingClientRect())`), [fx, fy] = await box(`document.getElementById("fr")`); return [fx + 2 + x + w / 2, fy + 2 + y + h / 2]; };
  await clear(); await inSub(`window.c = make("inner", { intervalMs: 60000 }, false); 1`); await clickAt(await inFr("c.iconEl"), "right"); await sleep(300);
  await clickAt(await inFr(field(".p-interval"))); await key("a", "KeyA", 65, 2); for (const k of "35") await key(k, "Digit" + k, 48 + +k);
  await clickAt(await blank()); await sleep(400); await stays("a frame's own panel, and a press in the page: marked", "35", inSub, 60000); await startAll(); await saves("START ALL saves it there too", 35, inSub);
  await clear();

  // ── 3. Found by walking the checklist as a person ─────────────────────────
  {
  // 3a. A one-time click with a watch that is not true yet waits for it.
  const say = text => inPage(`t.textContent = ${JSON.stringify(text)}; 1`);
  const watched = async (o = {}) => { await clear(); await iso(`window.o = make("alpha", { navGuard: true, intervalMs: 300, sensor: { fp: __MT.fingerprint(document.getElementById("t")), cond: "contains", value: "Words" }, ...${JSON.stringify(o)} }, false); 1`); };
  const now = async () => ({ clicks: await n("alpha"), ...await iso("({ running: o.running, status: o.status, icon: o.iconEl.textContent })") });
  const waits = async (name, more = "") => { const s = await now(); ok(name, s.clicks === 0 && s.running && s.icon === "👁" && /^waiting/.test(s.status) && s.status.includes(more), s); };
  const once = async (name, ms = 7000) => { await waitFor(async () => await n("alpha") > 0 || !await iso("o.running"), ms); await sleep(1000); const s = await now(); ok(name, s.clicks === 1 && !s.running && /fired once/.test(s.status), s); };
  await watched(); await say("Not yet"); await iso("__MT.start(o); 1"); await sleep(4000);
  await waits("a one-time click whose watch is not true yet waits, and says for what", "Not yet");
  await say("Words"); await sleep(1500);
  ok("when it becomes true the page settles first", await n("alpha") === 0 && /settl/.test(await iso("o.status")), await now());
  await say("Not now"); await sleep(3500);
  await waits("a watch that turns false again before the click sends it back to waiting", "Not now");
  await say("Words"); await once("and then it clicks, once");
  await watched({ sensor: { fp: await iso(`__MT.fingerprint(document.getElementById("t"))`), cond: "changes", value: "" } });
  await iso("__MT.start(o); 1"); await sleep(3500); await waits("one that waits for a change waits"); await say("Other"); await once("and clicks once after it");

  await say("Not yet");
  for (const [name, end, why] of [["STOP in the panel", async () => { await openPanel("o"); await clickAt(await mid(field(".p-toggle"))); }, /stopped by you/],
    ["STOP ALL", () => iso("__MT.stopAll(); 1"), /stop-all/], ["unticking the guard", async () => { await openPanel("o"); await clickAt(await mid(field(".p-navguard"))); }, /navigation handling/],
    ["clearing the watch", async () => { await openPanel("o"); await clickAt(await mid(field(".p-spick"))); }, /watch cleared/], ["the time limit", () => waitFor(() => iso("!o.running"), 9000), /time limit/]]) {
    await watched({ stopAfterMin: /limit/.test(name) ? 0.12 : 0, nav: { kind: "link", to: "https://elsewhere.example/", guard: true } }); await say("Not yet"); await iso("__MT.start(o); 1"); await sleep(3200);
    const before = await iso("o.running"); await end(); await say("Words"); await sleep(3400);
    const s = await now(); ok(`${name} ends the wait, and nothing is clicked later`, before && s.clicks === 0 && !s.running && why.test(s.status), { before, ...s });
  }

  // The page's own handlers run between the press and the click, and can turn the watch.
  await inPage(`{ const a = document.createElement("a"); a.id = "lnk"; a.href = "#destination"; a.textContent = "Go"; a.style.cssText = "position:fixed;left:8px;top:8px;z-index:5"; document.body.append(a); } 1`);
  for (const [name, type, spec, clicks] of [["on mouseup", "mouseup", {}, 0], ["on pointerdown", "pointerdown", {}, 0], ["back to where it began, for a watch on changes", "mouseup", { cond: "changes", value: "" }, 0], ["nothing: it clicks", "", {}, 1]]) {
    await clear(); await say("Not yet");
    await inPage(`{ const a = document.getElementById("lnk"), log = window.seen = []; if (location.hash) history.replaceState(null, "", location.pathname + location.search);
      for (const k of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) a["on" + k] = () => { log.push(k); if (k === ${JSON.stringify(type)}) t.textContent = "Not yet"; }; } 1`);
    await iso(`window.o = make("lnk", { navGuard: true, intervalMs: 300, sensor: { fp: __MT.fingerprint(document.getElementById("t")), cond: "contains", value: "Words", ...${JSON.stringify(spec)} } }, false); __MT.start(o); 1`);
    await sleep(700); await say("Words"); await waitFor(() => iso("!o.running"), 8000); await say("Words"); await sleep(3500);
    const s = await iso("({ running: o.running, count: o.count, status: o.status })"), seen = await inPage("seen.join()"), hash = await inPage("location.hash");
    ok(`a press that turns the watch (${name})`, !s.running && s.count === clicks && (clicks ? /fired once/ : /turned false during the press/).test(s.status) && seen === "pointerdown,mousedown,pointerup,mouseup" + (clicks ? ",click" : "") && hash === (clicks ? "#destination" : ""), { ...s, seen, hash }); }
  await clear(); await inPage(`document.getElementById("lnk").remove(); history.replaceState(null, "", location.pathname + location.search); 1`);

  // Dragged from a link to a button: no longer a one-time click, so the wait ends too, and clearing the watch must not let it go on.
  await watched({ nav: { kind: "link", to: "https://elsewhere.example/", guard: true } }); await say("Not yet"); await iso("o.placed = true; __MT.start(o); 1"); await sleep(1000);
  { const before = await iso("o.running"), [x, y] = await mid(`document.getElementById("beta")`), clicksBefore = await n("beta");
    await iso(`o.x = ${x} + scrollX; o.y = ${y} + scrollY; __MT._reaimAfterDrag(o); 1`); await say("Words"); await sleep(3400);
    const s = await now(); ok("dragging it from a link to a button ends the wait, and nothing is clicked", before && !s.running && /aimed at something else/.test(s.status) && await n("beta") === clicksBefore, { before, beta: await n("beta"), ...s }); }

  await watched(); await say("Not yet"); await iso("__MT.start(o); 1"); await sleep(3200); await arm(); await say("Words"); await sleep(3500);
  ok("a Bug Jar pause holds the wait too", await n("alpha") === 0 && await iso("o.running && !!o.paused"), await now());
  await key("Escape", "Escape", 27); await sleep(200); await here(); await sleep(1500);
  ok("after it the page settles from the beginning", await n("alpha") === 0 && await iso("o.running"), await now()); await once("and it clicks once");
  await say("Words here"); await clear();

  // 3b. The status is about the last tick.
  const cover = on => inPage(on ? `{ const d = document.createElement("div"); d.id = "banner"; d.style.cssText = "position:absolute;left:0;top:0;width:300px;height:120px;background:#cde"; document.body.append(d); } 1` : "banner.remove(); 1");
  for (const sensor of [false, true]) {
    await clear(); await iso(`window.o = make("alpha", { intervalMs: 200, sensor: ${sensor} ? { fp: __MT.fingerprint(document.getElementById("t")), cond: "contains", value: "Words" } : null }); 1`); await openPanel("o");
    const line = () => iso(`${field(".status")}.textContent`), w = sensor ? " (with a watch)" : "";
    await cover(true); await sleep(700); const under = await line(); await cover(false); await sleep(700); const c1 = await n("alpha"); await sleep(500);
    ok("a cover that is gone is gone from the status" + w, /covered/.test(under) && /^running/.test(await line()) && await n("alpha") > c1, [under, await line()]);
    await cover(true); await sleep(700); await inPage("window.kept = alpha; kept.remove(); banner.remove(); 1"); await sleep(700); const lost = await line();
    await inPage("document.body.prepend(kept); 1"); await sleep(700); const c2 = await n("alpha"); await sleep(500);
    ok("a target that is missing is said to be missing, and only then" + w, /missing/.test(lost) && /^running/.test(await line()) && await n("alpha") > c2, [lost, await line()]);
  }
  await clear();
  await iso(`window.o = make("alpha", { mode: "point", x: 100, y: 60, intervalMs: 200 }); 1`); await sleep(400); await inPage("document.body.style.height = '4000px'; scrollTo(0, 2000); 1"); await sleep(600); const off = await iso("o.status");
  await inPage("scrollTo(0, 0); 1"); await sleep(600); ok("so is a point that was scrolled away", /off-screen/.test(off) && await iso("o.status") === "running", [off, await iso("o.status")]);
  await inPage("document.body.style.height = ''; 1"); await clear();

  // 3c. The whole panel is inside the window, wherever its clicker is.
  const fits = async () => { const h = await inPage("innerHeight"), [, y, , t] = await box(field(".panel")), [, by, , bt] = await box(field(".b-close")); return { h, top: y, bottom: y + t, close: by + bt, in: y >= 0 && y + t <= h && by + bt <= h }; };
  const low = async (o = {}) => { await clear(); await inPage(`window.low = document.createElement("button"); low.id = "lowest"; low.textContent = "Pick one of these apples"; low.style.cssText = "position:fixed;left:60px;bottom:4px"; low.onclick = () => n.low = (n.low || 0) + 1; document.body.append(low); 1`);
    await iso(`{ const el = document.getElementById("lowest"), r = el.getBoundingClientRect(); window.o = __MT.makeClicker({ mode: "element", fp: __MT.fingerprint(el), x: r.right + 30, y: r.bottom, intervalMs: 200, stopAfterMin: 0, ...${JSON.stringify(o)} }); } 1`); };
  const gone = () => inPage("low.remove(); 1");
  // Another clicker's panel first, with little to say, so nothing tall is left in the fields.
  const T = { fp: await iso(`__MT.fingerprint(document.getElementById("t"))`), cond: "contains", value: "No such words, whatever happens" };
  const small = async () => { await iso(`window.s = make("beta", {}, false); 1`); await openPanel("s"); await clickAt(await mid(field(".b-close"))); };
  await low({ sensor: T }); await small(); await iso("__MT.start(o); 1"); await openPanel("o"); let f = await fits();
  ok("a panel for something low in the window opens wholly inside it", f.in, f); await gone();
  await low(); await openPanel("o"); await iso("__MT.start(o); 1"); await sleep(400); const f0 = await fits();
  await inPage(`{ const d = document.createElement("div"); d.id = "cover-with-quite-a-long-name-that-takes-more-than-one-line-of-the-panel-to-say"; d.className = "lid"; d.style.cssText = "position:fixed;left:0;bottom:0;width:100%;height:60px"; document.body.append(d); } 1`); await sleep(700); f = await fits();
  ok("and stays inside when its status grows", f0.in && f.in && f.bottom - f.top > f0.bottom - f0.top, [f0, f]);
  await inPage(`document.querySelector(".lid").remove(); 1`); await gone();
  await P.send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 260, deviceScaleFactor: 1, mobile: false }); await sleep(200);
  await low({ sensor: T }); await openPanel("o"); f = await fits(); const [px, py] = await box(field(".panel"));
  await mouse("mouseMoved", px + 20, py + 60); await P.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: px + 20, y: py + 60, deltaX: 0, deltaY: 2000 }); await waitFor(async () => (await fits()).in, 3000); const f2 = await fits();
  ok("in a window too low for it, it scrolls to its buttons", f.top >= 0 && f.bottom <= f.h && f.close > f.h && f2.in, [f, f2]);
  await gone(); await clear();
  if (process.env.HEIGHT) await P.send("Emulation.setDeviceMetricsOverride", { width: 1200, height: +process.env.HEIGHT, deviceScaleFactor: 1, mobile: false }); else await P.send("Emulation.clearDeviceMetricsOverride");
  await sleep(200);

  // 3d. The notice about the pause gives way to Bug Jar's card.
  const cardBox = () => iso(`(h => { const r = h.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })([...document.querySelectorAll("[data-bug-jar-ui]")].find(h => chrome.dom.openOrClosedShadowRoot(h)?.querySelector("iframe")))`);
  const cross = (p, q) => p[2] > 0 && q[2] > 0 && p[0] < q[0] + q[2] && q[0] < p[0] + p[2] && p[1] < q[1] + q[3] && q[1] < p[1] + p[3];
  for (const [name, close] of [["Escape", () => key("Escape", "Escape", 27)], ["the page taking the card away", () => inPage(`document.querySelector("[data-bug-jar-ui]").remove(); 1`)]]) {
    await iso(`window.a = make("alpha", { intervalMs: 300 }); 1`); await sleep(400); await arm(); await key("Escape", "Escape", 27); await sleep(200); const was = await box(NOTE);
    await arm(); await iso(`window.seen = 0; { const f = () => { if (${NOTE}.getBoundingClientRect().height) seen++; if (seen < 1e6) requestAnimationFrame(f); }; f(); } 1`);
    const [W, H] = await inPage("[innerWidth, innerHeight]"); await clickAt([W - 60, H - 60]); await waitFor(cardShown); await sleep(700);
    const lies = [await cardBox(), await box(NOTE)];
    ok("the card lies where the notice was, and the notice is not on it", cross(lies[0], was) && !cross(...lies), [was, ...lies]);
    ok("the notice did not flash up before the card", await iso("seen") === 0, await iso("seen")); await iso("seen = 1e6; 1");
    await iso("document.activeElement.blur(); 1"); await close(); await sleep(800);
    ok(`after ${name} the notice is back`, !await cardShown() && await note() === WORDS && await iso("!!a.paused"), [await cardShown(), await note()]); await iso("ReportKit.close(); 1"); await clear();
  }

  // 3e. Pressing "here" is not leaving the field.
  await begin(); await fill(".p-interval", "3"); await arm(); await key("Escape", "Escape", 27); await sleep(200); await stays("a draft is there while the notice is up");
  await clickAt(await mid(`R.querySelector(".jn-here")`)); await sleep(300); await stays("pressing 'here' leaves it a draft, and marked"); ok("and restarts the clicker", await iso("c.running && !c.paused"));
  await clickAt(await mid(field(".p-interval"))); await key("End", "End", 35); await key("5", "Digit5", 53); await enter(); await saves("typing goes on from there", 35); await clear();
  }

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

  // Auto-starts that waited spread out as on a load without a pause.
  await clear(); await iso(`for (const id of ["alpha", "beta", "gamma"]) make(id, { intervalMs: 3000, autoStart: true }, false); 1`); await sleep(600);
  P.events.length = 0; await P.send("Page.reload"); await sleep(400); await worlds();
  await inPage(`window.when = []; for (const b of [alpha, beta, gamma]) b.addEventListener("click", () => when.push(Math.round(performance.now()))); 1`);
  await arm(); await waitFor(() => iso("[...__MT.clickers.values()].filter(c => c.paused).length === 3")); await key("Escape", "Escape", 27); await sleep(200); await here(); await sleep(2700);
  const gaps = await inPage("when.map(w => w - when[0])");
  ok("three auto-starts at one rate that waited spread out after the restart", gaps.length === 3 && Math.abs(gaps[1] - 1500) < 300 && Math.abs(gaps[2] - 2000) < 300, [gaps, await iso("[...__MT.clickers.values()].map(c => c.status)")]);

  // A page that keeps the press from us, with a listener from before ours.
  const { identifier } = (await P.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.addEventListener("mousedown", e => e.stopImmediatePropagation(), true)` })).result;
  await clear(); await sleep(400); P.events.length = 0; await P.send("Page.reload"); await sleep(500); await worlds(); await P.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  await begin(); await fill(".p-interval", "35"); await inPage("own.scrollIntoView(); 1"); await clickAt(await on("own")); await sleep(300); ok("(the press took the focus)", await inPage(`document.activeElement === own`));
  await stays("a press the page keeps from us: marked", "35"); await clickAt(await mid(field(".p-interval"))); await enter(); await saves("and Enter in the field saves it", 35);
  await clear();
  Q.close(); P.close();
} catch (e) { ok("the run got to its end", false, e.stack); }
clearTimeout(watchdog); chrome.kill("SIGKILL"); server.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
