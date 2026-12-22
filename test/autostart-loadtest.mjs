// Pocket Sand — auto-start across reloads, with the REAL extension (2026-09-24).
//
// Field report, Magnus: "the autostart toggle does nothing, and all clickers
// pause on reload". The trap detector took the user's own reload or tab
// close as evidence that the clicker had navigated the page away, and
// refused to auto-start it. Only a real browser can show this: the stubbed
// harnesses have no reload, no tab close, no storage that survives either.
//
//   node test/autostart-loadtest.mjs          (CHROME=/path/to/chromium to override; see find-chrome.mjs)
//
// Both sides are held: a clicker that did NOT navigate must come back running
// after a reload and after a tab close and reopen; a clicker whose click DID
// navigate must still be refused, with the reason said.
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromePath } from "./find-chrome.mjs";
const B = chromePath();
const EXT = join(dirname(fileURLToPath(import.meta.url)), "..", "extension");
const S = mkdtempSync(join(tmpdir(), "mt-auto-"));
const PAGE = `file://${S}/page.html`;
writeFileSync(join(S, "page.html"), `<!DOCTYPE html><html><body style="margin:0">
<div id="cookie" style="position:absolute;left:40px;top:40px;width:120px;height:120px;cursor:pointer;background:#c96">cookie</div>
<a id="away" href="page2.html" style="position:absolute;left:300px;top:40px">leave</a></body></html>`);
writeFileSync(join(S, "page2.html"), `<!DOCTYPE html><p>elsewhere</p>`);
// A page that builds its button late, as a game does on a slow machine
// (Magnus's laptop, 2026-09-24): nothing to click for the first 6 seconds.
writeFileSync(join(S, "slow.html"), `<!DOCTYPE html><html><body style="margin:0"><p>loading…</p><script>
setTimeout(() => { const b = document.createElement("div"); b.id = "late"; b.textContent = "late cookie";
  b.style.cssText = "position:absolute;left:40px;top:40px;width:120px;height:120px;cursor:pointer;background:#c96";
  document.body.append(b); }, window.name === "fast" ? 0 : 6000);
</script></body></html>`);
const PORT = 9300 + Math.floor(Math.random() * 90);   // random: a slow-dying Chromium from the last run may still hold a fixed port
const chrome = spawn(B, ["--headless=new", "--no-sandbox", `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${S}/prof`, `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`,
  "--window-size=1200,800", PAGE], { stdio: ["ignore", "ignore", "ignore"] });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const J = async (p, init) => (await fetch(`http://127.0.0.1:${PORT}` + p, init)).json();
let id = 0;
function conn(ws) {
  const w = new WebSocket(ws), pend = new Map(), events = [];
  w.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else events.push(m); };
  const ready = new Promise(r => w.onopen = r);
  return { ready, events, send: (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); w.send(JSON.stringify({ id: i, method, params })); }), close: () => w.close() };
}
const out = []; const ok = (n, c, d = "") => out.push(`${c ? "PASS" : "FAIL"}  ${n}${c ? "" : "  — " + d}`);
async function waitFor(f, ms = 8000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await f(); if (v) return v; await sleep(150); } return null; }

// Attach to the page tab and find AutoClicker's isolated world, which is
// created afresh by every load.
let reloadedOnce = false;   // the start-up reload below happens at most once in the whole run
async function attach() {
  const page = await waitFor(async () => (await J("/json/list")).find(t => t.type === "page" && /page\.html$/.test(t.url)));
  const P = conn(page.webSocketDebuggerUrl); await P.ready;
  await P.send("Page.enable"); await P.send("Runtime.enable");
  P.iso = async () => {
    const find_inner = async () => {
      const cs = P.events.filter(e => e.method === "Runtime.executionContextCreated").map(e => e.params.context)
                         .filter(c => c.auxData && c.auxData.type === "isolated" && c.auxData.isDefault === false);
      for (const c of cs.reverse()) {
        const r = await P.send("Runtime.evaluate", { expression: "!!window.__MT", contextId: c.id, returnByValue: true });
        if (r.result && r.result.result && r.result.result.value === true) return c;
      }
      return null;
    };
    let ctx = await waitFor(find_inner);
    // First attach only: the page was opened on Chrome's command line and may have loaded before the
    // extension registered its content scripts, so they never arrived. Reload once, then look again.
    if (!ctx && !reloadedOnce) { reloadedOnce = true; await P.send("Page.reload"); ctx = await waitFor(find_inner, 15000); }
    return async expr => {
      const r = await P.send("Runtime.evaluate", { expression: expr, contextId: ctx.id, returnByValue: true, awaitPromise: true });
      return r.result && r.result.result ? r.result.result.value : undefined;
    };
  };
  P.freshLoad = () => { P.events.length = 0; };
  return { page, P };
}
const STATE = `JSON.stringify([...window.__MT.clickers.values()].map(c => ({ id: c.id, running: c.running, trapped: c.trapped, status: c.status, auto: c.autoStart })))`;

try {
  const up = await waitFor(async () => { try { return (await J("/json/list")).some(t => t.type === "service_worker"); } catch { return false; } }, 30000);   // Chromium can take a while to start on a busy machine
  if (!up) throw new Error("Chromium did not start with the extension within 30 seconds");
  let { page, P } = await attach();
  let run = await P.iso();

  // 1. A cookie clicker, auto-start on, fast, running.
  await run(`(() => { const el = document.getElementById("cookie");
    const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 60, y: 60,
      intervalMs: 100, jitterMs: 0, stopAfterMin: 0, autoStart: true });
    window.__MT.start(c); return c.id; })()`);
  await sleep(700);
  ok("the cookie clicker runs", (JSON.parse(await run(STATE))[0] || {}).running === true);

  // 2. The user reloads (browser-initiated, like the reload button).
  P.freshLoad(); await P.send("Page.reload"); run = await P.iso();
  const afterReload = await waitFor(async () => { const s = JSON.parse(await run(STATE) || "[]"); return s[0] && s[0].running ? s : null; }, 7000);
  const s2 = afterReload || JSON.parse(await run(STATE) || "[]");
  ok("THE REPORTED BUG: after the user's reload it auto-starts again", !!afterReload, JSON.stringify(s2));
  ok("and it was not branded trapped", s2[0] && s2[0].trapped === false, JSON.stringify(s2));

  // 3. The user closes the tab and opens the page again.
  await sleep(500);
  P.close(); await fetch(`http://127.0.0.1:${PORT}/json/close/${page.id}`);
  await sleep(500);
  await J(`/json/new?${PAGE}`, { method: "PUT" });
  ({ page, P } = await attach()); run = await P.iso();
  const afterReopen = await waitFor(async () => { const s = JSON.parse(await run(STATE) || "[]"); return s[0] && s[0].running ? s : null; }, 7000);
  ok("after closing the tab and reopening the page it auto-starts again", !!afterReopen,
     await run(STATE));

  // 3b. A trap flag left in storage by a version before the fix (no trapV):
  // it was set by the user's own reloads, is no evidence, and must not keep
  // auto-start dead (Magnus, 2026-09-24: "auto-start still doesn't trigger").
  // Staged from OUTSIDE the page: the page's own copy saves what it holds on
  // unload, so anything written from inside it would be overwritten.
  const legacyFp = await run(`JSON.stringify(window.__MT.fingerprint(document.getElementById("cookie")))`);
  const extId = await run("chrome.runtime.id");   // ours, not one of Chrome's built-in helpers
  await run("window.__MT.removeAll(), 1");
  await P.send("Page.navigate", { url: PAGE.replace("page.html", "page2.html") }); await sleep(800);

  const pop = await J(`/json/new?chrome-extension://${extId}/popup.html`, { method: "PUT" });
  const PP = conn(pop.webSocketDebuggerUrl); await PP.ready; await sleep(500);
  await PP.send("Runtime.evaluate", { awaitPromise: true, expression: `chrome.storage.local.set({ ${JSON.stringify("mt:file://" + new URL(PAGE).pathname)}: [{ id: 1, mode: "element", x: 60, y: 60,
      fp: ${legacyFp}, intervalMs: 100, jitterMs: 0, stopAfterMin: 0, autoStart: true, trapped: true }] })` });
  PP.close(); await fetch(`http://127.0.0.1:${PORT}/json/close/${pop.id}`);
  P.freshLoad(); await P.send("Page.navigate", { url: PAGE }); run = await P.iso();
  const legacy = await waitFor(async () => { const s = JSON.parse(await run(STATE) || "[]"); return s[0] && s[0].running ? s : null; }, 7000);
  ok("a stale trap flag from before the fix no longer blocks auto-start", !!legacy, await run(STATE));

  // 3c. A page that builds its target late. The auto-start must wait for the
  // page, not quit on it: a 50ms clicker used to spend its 20 misses in one
  // second and stop "target element lost" before the game had drawn.
  P.freshLoad(); await P.send("Page.navigate", { url: PAGE.replace("page.html", "slow.html") });
  run = await P.iso();
  await waitFor(async () => await run("!!document.getElementById('late')"), 9000);
  await run(`(() => { window.__MT.removeAll(); const el = document.getElementById("late");
    const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 60, y: 60,
      intervalMs: 50, jitterMs: 0, stopAfterMin: 0, autoStart: true });
    window.__MT.start(c); return 1; })()`);
  await sleep(400);
  P.freshLoad(); await P.send("Page.reload"); run = await P.iso();
  const late = await waitFor(async () => { const s = JSON.parse(await run(STATE) || "[]");
    return s[0] && s[0].running && (await run("[...window.__MT.clickers.values()][0].count")) > 3 ? s : null; }, 15000);
  ok("THE REPORTED BUG: a target built 6s after load is waited for, then clicked", !!late, await run(STATE));
  await run("window.__MT.removeAll(), 1"); await sleep(400);
  P.freshLoad(); await P.send("Page.navigate", { url: PAGE }); run = await P.iso();

  // 4. The trap it exists for: a clicker whose click navigates the page away.
  await run(`(() => { window.__MT.removeAll(); const el = document.getElementById("away");
    const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 310, y: 50,
      intervalMs: 300, jitterMs: 0, stopAfterMin: 0, autoStart: true });
    window.__MT.start(c); return c.id; })()`);
  await waitFor(async () => (await J("/json/list")).some(t => t.type === "page" && /page2\.html$/.test(t.url)), 5000);
  await P.send("Page.navigate", { url: PAGE });
  P.freshLoad(); await sleep(300); run = await P.iso();
  await sleep(3800);   // past the auto-start grace, so a start would have happened
  const s4 = JSON.parse(await run(STATE) || "[]");
  ok("a clicker whose click navigated away is still refused on return",
     s4[0] && s4[0].running === false && s4[0].trapped === true, JSON.stringify(s4));
  ok("and it says why", s4[0] && /auto-start refused/.test(s4[0].status), s4[0] && s4[0].status);

  // 5. The same trap, for a one-time click that first waits for its watch.
  await run(`(() => { window.__MT.removeAll(); const el = document.getElementById("away"), sign = document.getElementById("cookie"); sign.textContent = "wait";
    const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 310, y: 50, navGuard: true,
      sensor: { fp: window.__MT.fingerprint(sign), cond: "contains", value: "cookie" },
      intervalMs: 300, jitterMs: 0, stopAfterMin: 0, autoStart: true });
    window.__MT.start(c); return c.id; })()`);
  await sleep(3500);
  P.freshLoad(); await P.send("Page.reload"); run = await P.iso();   // the page says "cookie" again after a load
  const w5 = await waitFor(async () => { const s = JSON.parse(await run(STATE) || "[]"); return s[0] && s[0].running ? s : null; }, 7000);
  ok("leaving the page while it waits does not count as its click", w5 && !w5[0].trapped, await run(STATE));
  const left5 = await waitFor(async () => (await J("/json/list")).some(t => t.type === "page" && /page2\.html$/.test(t.url)), 9000);
  await sleep(300); await P.send("Page.navigate", { url: PAGE });
  P.freshLoad(); await sleep(300); run = await P.iso();
  await sleep(3800);
  const s5 = JSON.parse(await run(STATE) || "[]");
  ok("one that clicked and left the page is refused on return", left5 && s5[0] && !s5[0].running && s5[0].trapped && /auto-start refused/.test(s5[0].status), JSON.stringify([left5, s5]));
  P.close();
} catch (e) { out.push("FAIL  harness crashed: " + e.stack); }
chrome.kill();
const fails = out.filter(l => l.startsWith("FAIL")).length;
console.log((fails ? `${out.length - fails} passed, ${fails} FAILED` : `ALL PASS (${out.length})`) + "\n" + out.join("\n"));
process.exit(fails ? 1 : 0);
