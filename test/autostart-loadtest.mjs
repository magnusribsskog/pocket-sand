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
import { createServer } from "node:http";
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
async function waitFor(f, ms = 8000) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await f(); if (v) return v; } catch {} await sleep(150); } return null; }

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

  // 5. A one-time click that waits for its watch: leaving is not its doing.
  await run(`(() => { window.__MT.removeAll(); const el = document.getElementById("away"), sign = document.getElementById("cookie"); sign.textContent = "wait";
    const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 310, y: 50, navGuard: true,
      sensor: { fp: window.__MT.fingerprint(sign), cond: "contains", value: "cookie" },
      intervalMs: 300, jitterMs: 0, stopAfterMin: 0, autoStart: true });
    window.__MT.start(c); return c.id; })()`);
  await sleep(3500);
  P.freshLoad(); await P.send("Page.reload"); run = await P.iso();   // the page says "cookie" again after a load
  const w5 = await waitFor(async () => { const s = JSON.parse(await run(STATE) || "[]"); return s[0] && s[0].running ? s : null; }, 7000);
  ok("leaving the page while it waits does not count as its click", w5 && !w5[0].trapped, await run(STATE));
  P.close();

  // ── 6, 7 & 8: HTTP server for real bfcache (e.persisted === true), storage sync, and click tally ──
  const srv = await new Promise(resolve => {
    const s = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "max-age=60" });
      if (req.url === "/bf-a") {
        return res.end(`<!DOCTYPE html><html lang="en"><body>
          <button id="cookie">Cookie</button>
          <a id="away" href="/bf-b">Go B</a>
          <script>
            window.clicks = 0; window.bf = false;
            document.getElementById("cookie").addEventListener("click", () => window.clicks++);
            window.addEventListener("pageshow", e => { if (e.persisted) window.bf = true; });
          </script></body></html>`);
      }
      if (req.url === "/bf-b") return res.end(`<!DOCTYPE html><html lang="en"><body><h1>BF B</h1></body></html>`);
      if (req.url === "/trap-a") {
        return res.end(`<!DOCTYPE html><html lang="en"><body>
          <a id="away" href="/trap-b" style="display:inline-block;padding:20px;background:#def">Go B</a>
          <script>window.bf = false; window.addEventListener("pageshow", e => { if (e.persisted) window.bf = true; });</script>
        </body></html>`);
      }
      if (req.url === "/trap-b") return res.end(`<!DOCTYPE html><html lang="en"><body><h1>Trap B</h1></body></html>`);
      if (req.url === "/ac" || req.url === "/spa-a" || req.url === "/spa-b") {
        return res.end(`<!DOCTYPE html><html lang="en"><body>
          <button id="btn1">Click One</button><button id="btn2">Click Two</button>
          <script>
            window.clicks1 = 0; window.clicks2 = 0;
            document.getElementById("btn1").addEventListener("click", () => window.clicks1++);
            document.getElementById("btn2").addEventListener("click", () => window.clicks2++);
          </script></body></html>`);
      }
      res.end(`<!DOCTYPE html><html><body>ok</body></html>`);
    });
    s.listen(0, "127.0.0.1", () => resolve(s));
  });
  const ORIGIN = `http://127.0.0.1:${srv.address().port}`;
  try {
    let W = null;
    await waitFor(async () => {
      for (const t of (await J("/json/list")).filter(t => t.type === "service_worker" && /\/background\.js$/.test(t.url))) {
        const c = conn(t.webSocketDebuggerUrl); await c.ready;
        const r = (await c.send("Runtime.evaluate", { expression: "chrome.runtime.getManifest().short_name", returnByValue: true })).result;
        if (r?.result?.value === "Pocket Sand") { W = c; return true; }
        c.close();
      }
      return false;
    }, 10000);
    const wev = async (expr) => {
      const r = (await W.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result;
      if (!r || r.exceptionDetails) throw new Error(expr + " -> " + JSON.stringify(r));
      return r.result.value;
    };
    const openTab = async (url) => {
      const t = await J(`/json/new?${encodeURI(url)}`, { method: "PUT" });
      const C = conn(t.webSocketDebuggerUrl); await C.ready; await C.send("Page.enable");
      const ev = async (expr) => {
        const r = (await C.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result;
        if (!r || r.exceptionDetails) throw new Error(expr + " -> " + JSON.stringify(r));
        return r.result.value;
      };
      return { target: t, C, ev, close: async () => { C.close(); await fetch(`http://127.0.0.1:${PORT}/json/close/${t.id}`); } };
    };
    const tabIdOf = (prefix) => wev(`chrome.tabs.query({}).then(ts => ts.find(t => (t.url || "").startsWith(${JSON.stringify(prefix)}))?.id)`);
    const tabIdsOf = (prefix) => wev(`chrome.tabs.query({}).then(ts => ts.filter(t => (t.url || "").startsWith(${JSON.stringify(prefix)})).map(t => t.id))`);
    const inIso = (tid, fnSrc) => wev(`chrome.scripting.executeScript({ target: { tabId: ${tid} }, func: ${fnSrc} }).then(r => r[0]?.result, () => null)`);

    // 6a. Magnus's Restart-on-load clicker on Back (bfcache): stops on leave, restarts after 3s grace on return.
    await wev(`chrome.storage.local.clear()`);
    const BF = await openTab(ORIGIN + "/bf-a");
    const bfTid = await waitFor(() => tabIdOf(ORIGIN + "/bf-a"));
    await waitFor(() => inIso(bfTid, "() => !!window.__MT && window.__MT._storeState().state === 'ready'"));
    await inIso(bfTid, `() => {
      const el = document.getElementById("cookie");
      const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 60, y: 60,
        intervalMs: 120, jitterMs: 0, stopAfterMin: 0, autoStart: true });
      c.el = el; window.__MT.save(); window.__MT.start(c);
    }`);
    await sleep(400);
    await BF.C.send("Page.navigate", { url: ORIGIN + "/bf-b" });
    await waitFor(() => BF.ev(`location.pathname === "/bf-b" && document.readyState === "complete"`));
    await sleep(250);
    await BF.ev(`history.back()`);
    await waitFor(() => BF.ev(`location.pathname === "/bf-a"`));
    await sleep(250);
    const bfRestored = await BF.ev(`window.bf`);
    const bfGrace = await inIso(bfTid, `() => { const c = [...window.__MT.clickers.values()][0]; return c ? { running: c.running, status: c.status, grace: !!c.graceTimer } : null; }`);
    ok("bfcache return: Restart-on-load clicker starts in grace window instead of running live from bfcache",
       bfRestored === true && bfGrace && bfGrace.running === false && bfGrace.grace === true && /auto-starting in/.test(bfGrace.status),
       `bf=${bfRestored}, state=${JSON.stringify(bfGrace)}`);
    const bfRestarted = await waitFor(async () => {
      const s = await inIso(bfTid, `() => { const c = [...window.__MT.clickers.values()][0]; return c && c.running && c.count > 0 ? c.count : 0; }`);
      return s > 0 ? s : null;
    }, 6000);
    ok("bfcache return: Restart-on-load clicker resumes clicking after the 3s grace", !!bfRestarted,
       JSON.stringify(await inIso(bfTid, `() => [...window.__MT.clickers.values()].map(c => ({ r: c.running, s: c.status, n: c.count }))`)));

    // 6b. Auto-start blocked is respected when returning via Back (bfcache).
    await BF.C.send("Page.navigate", { url: ORIGIN + "/bf-b" });
    await waitFor(() => BF.ev(`location.pathname === "/bf-b" && document.readyState === "complete"`));
    await wev(`chrome.storage.local.set({ "mtcfg:armed": false })`);
    await BF.ev(`history.back()`);
    await waitFor(() => BF.ev(`location.pathname === "/bf-a"`));
    await sleep(3600);
    const bfHeld = await inIso(bfTid, `() => { const c = [...window.__MT.clickers.values()][0]; return c ? { running: c.running, grace: !!c.graceTimer, status: c.status } : null; }`);
    ok("bfcache return: Auto-start blocked keeps Restart-on-load clicker stopped",
       bfHeld && bfHeld.running === false && bfHeld.grace === false && /auto-start held/.test(bfHeld.status),
       JSON.stringify(bfHeld));

    // 6c. Popup/storage forget while page is in bfcache removes the clicker on Back.
    await wev(`chrome.storage.local.set({ "mtcfg:armed": true })`);
    await BF.C.send("Page.navigate", { url: ORIGIN + "/bf-b" });
    await waitFor(() => BF.ev(`location.pathname === "/bf-b" && document.readyState === "complete"`));
    await wev(`chrome.storage.local.remove(${JSON.stringify("mt:" + ORIGIN + "/bf-a")})`);
    await BF.ev(`history.back()`);
    await waitFor(() => BF.ev(`location.pathname === "/bf-a"`));
    await sleep(500);
    const bfAfterForget = await inIso(bfTid, `() => window.__MT.clickers.size`);
    ok("bfcache return: clicker forgotten while away is gone on Back", bfAfterForget === 0, `size=${bfAfterForget}`);
    await BF.close();

    // 6d. Trapped link-clicker stays stopped on Back (bfcache), both armed and disarmed.
    await wev(`chrome.storage.local.clear()`);
    const TR = await openTab(ORIGIN + "/trap-a");
    const trTid = await waitFor(() => tabIdOf(ORIGIN + "/trap-a"));
    await waitFor(() => inIso(trTid, "() => !!window.__MT && window.__MT._storeState().state === 'ready'"));
    await inIso(trTid, `() => {
      const a = document.getElementById("away");
      const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(a), x: 80, y: 80,
        intervalMs: 200, autoStart: true, navGuard: false });
      c.el = a; window.__MT.save(); window.__MT.start(c);
    }`);
    await waitFor(() => TR.ev(`location.pathname === "/trap-b"`), 8000);
    await sleep(300);
    const trapKey = "mt:" + ORIGIN + "/trap-a";
    const trapped1 = await wev(`chrome.storage.local.get(${JSON.stringify(trapKey)}).then(g => g[${JSON.stringify(trapKey)}]?.[0]?.trapped)`);
    await TR.ev(`history.back()`);
    await sleep(3600);
    const trapPathArmed = await TR.ev(`location.pathname`);
    const trapStateArmed = await inIso(trTid, `() => { const c = [...window.__MT.clickers.values()][0]; return c ? { running: c.running, trapped: c.trapped, status: c.status } : null; }`);
    ok("bfcache trap (armed): trapped link-clicker stays stopped on Back and refuses auto-start",
       trapped1 === true && trapPathArmed === "/trap-a" && trapStateArmed && trapStateArmed.running === false && /auto-start refused/.test(trapStateArmed.status),
       `trapped=${trapped1}, path=${trapPathArmed}, state=${JSON.stringify(trapStateArmed)}`);

    await inIso(trTid, `() => { const c = [...window.__MT.clickers.values()][0]; window.__MT.start(c); }`);
    await waitFor(() => TR.ev(`location.pathname === "/trap-b"`), 8000);
    await sleep(300);
    await wev(`chrome.storage.local.set({ "mtcfg:armed": false })`);
    await TR.ev(`history.back()`);
    await sleep(1200);
    const trapPathDisarmed = await TR.ev(`location.pathname`);
    ok("bfcache trap (disarmed): trapped link-clicker stays stopped on Back when Auto-start blocked",
       trapPathDisarmed === "/trap-a", `path=${trapPathDisarmed}`);
    await wev(`chrome.storage.local.set({ "mtcfg:armed": true })`);
    await TR.close();

    // 7a. Popup 'forget' stops live clicker and stays forgotten across reload.
    await wev(`chrome.storage.local.clear()`);
    const acKey = "mt:" + ORIGIN + "/ac";
    const AC = await openTab(ORIGIN + "/ac");
    const acTid = await waitFor(() => tabIdOf(ORIGIN + "/ac"));
    await waitFor(() => inIso(acTid, "() => !!window.__MT && window.__MT._storeState().state === 'ready'"));
    await inIso(acTid, `() => {
      const el = document.getElementById("btn1");
      const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 60, y: 60,
        intervalMs: 120, autoStart: true });
      c.el = el; window.__MT.save(); window.__MT.start(c);
    }`);
    await sleep(450);
    const POP = await openTab(`chrome-extension://${extId}/popup.html`);
    await waitFor(() => POP.ev(`document.querySelectorAll("#pages .prow button").length === 1`));
    await POP.ev(`document.querySelector("#pages .prow button").click()`);
    await sleep(300);
    await POP.close();
    const liveAfterForget = await inIso(acTid, `() => window.__MT.clickers.size`);
    const storeAfterForget = await wev(`chrome.storage.local.get(${JSON.stringify(acKey)}).then(g => g[${JSON.stringify(acKey)}] ?? null)`);
    await AC.C.send("Page.reload");
    await sleep(700);
    await waitFor(() => inIso(acTid, "() => !!window.__MT && window.__MT._storeState().state === 'ready'"));
    const afterForgetReload = await wev(`chrome.storage.local.get(${JSON.stringify(acKey)}).then(g => (g[${JSON.stringify(acKey)}] || []).length)`);
    ok("popup 'forget' removes live clicker and stays forgotten across reload",
       liveAfterForget === 0 && storeAfterForget === null && afterForgetReload === 0,
       `live=${liveAfterForget}, store=${storeAfterForget}, afterReload=${afterForgetReload}`);

    // 7b. Settings 'Import from box' survives reloading the open page with a running clicker,
    // and keeps the running clicker's click tally too.
    await inIso(acTid, `() => {
      const el = document.getElementById("btn1");
      const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 60, y: 60,
        intervalMs: 100, autoStart: false });
      c.el = el; window.__MT.save(); window.__MT.start(c);
    }`);
    await sleep(900);
    const OPT = await openTab(`chrome-extension://${extId}/options.html`);
    await waitFor(() => OPT.ev(`document.readyState === "complete" && document.querySelectorAll("#pages .crow").length === 1`));
    const bundle = { pocketsand: "autoclicker", formatVersion: 1, pages: {
      [acKey]: [{ id: 9, mode: "element", x: 100, y: 100, fp: { tag: "BUTTON", id: "btn2", text: "Click Two" }, intervalMs: 500, stopAfterMin: 10 }]
    } };
    await OPT.ev(`document.getElementById("io").value = ${JSON.stringify(JSON.stringify(bundle))}; document.getElementById("im").click();`);
    await waitFor(() => OPT.ev(`/Imported 1/.test(document.getElementById("msg").textContent)`));
    await sleep(350);
    const liveAfterImport = await inIso(acTid, `() => [...window.__MT.clickers.values()].map(c => ({ id: c.id, running: c.running, imported: c.imported, total: (c.lifetime || 0) + c.count }))`);
    const beforeImportReloadTotal = liveAfterImport[0]?.total || 0;
    await AC.C.send("Page.reload");
    await sleep(700);
    await waitFor(() => inIso(acTid, "() => !!window.__MT && window.__MT._storeState().state === 'ready'"));
    const storedAfterImportReload = await wev(`chrome.storage.local.get(${JSON.stringify(acKey)}).then(g => g[${JSON.stringify(acKey)}] || [])`);
    ok("Settings import appears stopped on open tab and survives reload with existing clicker's tally",
       Array.isArray(liveAfterImport) && liveAfterImport.length === 2 && liveAfterImport[0].running === true &&
       liveAfterImport[1].running === false && liveAfterImport[1].imported === true &&
       storedAfterImportReload.length === 2 && storedAfterImportReload[0].lifetime >= beforeImportReloadTotal && beforeImportReloadTotal >= 8,
       `live=${JSON.stringify(liveAfterImport)}, afterReload=${JSON.stringify(storedAfterImportReload.map(c => ({ id: c.id, lifetime: c.lifetime })))}`);

    // 7c. Settings 'remove' (one of two) keeps the other's tally, and 'remove page' stays removed across reload.
    await inIso(acTid, `() => { const c = window.__MT.clickers.get(1); window.__MT.start(c); }`);
    await sleep(700);
    await OPT.C.send("Page.reload");
    await waitFor(() => OPT.ev(`document.querySelectorAll("#pages .crow button.danger").length === 2`));
    // Remove clicker #2 (second row) while clicker #1 is running and accumulating clicks.
    await OPT.ev(`document.querySelectorAll("#pages .crow button.danger")[1].click()`);
    await sleep(350);
    const liveAfterRemoveOne = await inIso(acTid, `() => [...window.__MT.clickers.values()].map(c => ({ id: c.id, total: (c.lifetime || 0) + c.count }))`);
    await AC.C.send("Page.reload");
    await sleep(700);
    await waitFor(() => inIso(acTid, "() => !!window.__MT && window.__MT._storeState().state === 'ready'"));
    const storedAfterRemoveOne = await wev(`chrome.storage.local.get(${JSON.stringify(acKey)}).then(g => g[${JSON.stringify(acKey)}] || [])`);
    await OPT.C.send("Page.reload");
    await waitFor(() => OPT.ev(`document.querySelectorAll("#pages .phead button.danger").length === 1`));
    await OPT.ev(`document.querySelector("#pages .phead button.danger").click()`);
    await sleep(300);
    await OPT.close();
    await AC.C.send("Page.reload");
    await sleep(700);
    await waitFor(() => inIso(acTid, "() => !!window.__MT && window.__MT._storeState().state === 'ready'"));
    const afterRemovePageReload = await wev(`chrome.storage.local.get(${JSON.stringify(acKey)}).then(g => (g[${JSON.stringify(acKey)}] || []).length)`);
    ok("Settings 'remove' keeps surviving clicker's tally and 'remove page' stays removed across reload",
       liveAfterRemoveOne.length === 1 && storedAfterRemoveOne.length === 1 &&
       storedAfterRemoveOne[0].lifetime >= liveAfterRemoveOne[0].total && afterRemovePageReload === 0,
       `afterRemoveOne=${JSON.stringify(liveAfterRemoveOne)}, stored=${JSON.stringify(storedAfterRemoveOne.map(c => ({ id: c.id, lifetime: c.lifetime })))}, afterRemovePageReload=${afterRemovePageReload}`);

    // 8a. Click tally preserved on reload (clicker without auto-start, 100 ms, ~2s).
    await inIso(acTid, `() => {
      const el = document.getElementById("btn1");
      const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 60, y: 60,
        intervalMs: 100, jitterMs: 0, stopAfterMin: 0, autoStart: false });
      c.el = el; window.__MT.save(); window.__MT.start(c);
    }`);
    await sleep(2000);
    const beforeReloadTally = await inIso(acTid, `() => { const c = [...window.__MT.clickers.values()][0]; return (c.lifetime || 0) + c.count; }`);
    await AC.C.send("Page.reload");
    await sleep(700);
    await waitFor(() => inIso(acTid, "() => !!window.__MT && window.__MT._storeState().state === 'ready'"));
    const afterReloadTally = await inIso(acTid, `() => { const c = [...window.__MT.clickers.values()][0]; return c ? (c.lifetime || 0) + c.count : -1; }`);
    ok("click tally is kept across reload (non-autostart clicker, past initial save debounce)",
       beforeReloadTally >= 15 && afterReloadTally >= beforeReloadTally,
       `before=${beforeReloadTally}, after=${afterReloadTally}`);

    // 8b. Click tally preserved when closing the tab.
    await inIso(acTid, `() => { const c = [...window.__MT.clickers.values()][0]; window.__MT.start(c); }`);
    await sleep(1200);
    const beforeCloseTally = await inIso(acTid, `() => { const c = [...window.__MT.clickers.values()][0]; return (c.lifetime || 0) + c.count; }`);
    await AC.close();
    await sleep(500);
    const afterCloseTally = await wev(`chrome.storage.local.get(${JSON.stringify(acKey)}).then(g => g[${JSON.stringify(acKey)}]?.[0]?.lifetime ?? -1)`);
    ok("click tally is kept on closing the tab",
       beforeCloseTally > afterReloadTally + 5 && afterCloseTally >= beforeCloseTally,
       `beforeClose=${beforeCloseTally}, afterClose=${afterCloseTally}`);

    // 8c. Click tally preserved on SPA route change (history.pushState away and back).
    await wev(`chrome.storage.local.clear()`);
    const spaKeyA = "mt:" + ORIGIN + "/spa-a";
    const SPA = await openTab(ORIGIN + "/spa-a");
    const spaTid = await waitFor(() => tabIdOf(ORIGIN + "/spa-a"));
    await waitFor(() => inIso(spaTid, "() => !!window.__MT && window.__MT._storeState().state === 'ready'"));
    await inIso(spaTid, `() => {
      const el = document.getElementById("btn1");
      const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 60, y: 60,
        intervalMs: 100, jitterMs: 0, stopAfterMin: 0, autoStart: false });
      c.el = el; window.__MT.save(); window.__MT.start(c);
    }`);
    await sleep(1200);
    const beforeSpaTally = await inIso(spaTid, `() => { const c = [...window.__MT.clickers.values()][0]; return (c.lifetime || 0) + c.count; }`);
    await SPA.ev(`history.pushState({}, "", "/spa-b")`);
    await sleep(400);
    const storedAfterSpa = await wev(`chrome.storage.local.get(${JSON.stringify(spaKeyA)}).then(g => g[${JSON.stringify(spaKeyA)}]?.[0]?.lifetime ?? -1)`);
    await SPA.ev(`history.pushState({}, "", "/spa-a")`);
    await sleep(400);
    await waitFor(() => inIso(spaTid, "() => !!window.__MT && window.__MT._storeState().state === 'ready' && window.__MT.clickers.size === 1"));
    const restoredSpaTally = await inIso(spaTid, `() => { const c = [...window.__MT.clickers.values()][0]; return c ? (c.lifetime || 0) + c.count : -1; }`);
    ok("click tally is kept on SPA route change (away and back)",
       beforeSpaTally >= 8 && storedAfterSpa >= beforeSpaTally && restoredSpaTally >= beforeSpaTally,
       `before=${beforeSpaTally}, stored=${storedAfterSpa}, restored=${restoredSpaTally}`);
    await SPA.close();

    // 8d. Two tabs of the same URL: changing interval in Tab 2 stops running clicker in Tab 1
    // with an explicit status and preserves Tab 1's unsaved click tally across reload.
    await wev(`chrome.storage.local.clear()`);
    const T1 = await openTab(ORIGIN + "/ac");
    const t1Tid = await waitFor(() => tabIdOf(ORIGIN + "/ac"));
    await waitFor(() => inIso(t1Tid, "() => !!window.__MT && window.__MT._storeState().state === 'ready'"));
    await inIso(t1Tid, `() => {
      const el = document.getElementById("btn1");
      const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 60, y: 60,
        intervalMs: 100, jitterMs: 0, stopAfterMin: 0, autoStart: false });
      c.el = el; window.__MT.save(); window.__MT.start(c);
    }`);
    await sleep(1000);
    const T2 = await openTab(ORIGIN + "/ac");
    const t2Tid = await waitFor(async () => (await tabIdsOf(ORIGIN + "/ac")).find(id => id !== t1Tid));
    await waitFor(() => inIso(t2Tid, "() => !!window.__MT && window.__MT._storeState().state === 'ready' && window.__MT.clickers.size === 1"));
    const t1BeforeEdit = await inIso(t1Tid, `() => { const c = [...window.__MT.clickers.values()][0]; return (c.lifetime || 0) + c.count; }`);
    await inIso(t2Tid, `() => { const c = [...window.__MT.clickers.values()][0]; c.intervalMs = 400; window.__MT.save(); }`);
    await sleep(500);
    const t1AfterEdit = await inIso(t1Tid, `() => { const c = [...window.__MT.clickers.values()][0]; return c ? { running: c.running, intervalMs: c.intervalMs, status: c.status, total: (c.lifetime || 0) + c.count } : null; }`);
    await T1.close();
    await sleep(400);
    const t1StoredAfterClose = await wev(`chrome.storage.local.get(${JSON.stringify(acKey)}).then(g => g[${JSON.stringify(acKey)}]?.[0] || null)`);
    await T2.close();
    ok("cross-tab edit stops running clicker with status, adopts new interval, and keeps unsaved tally",
       t1AfterEdit && t1AfterEdit.running === false && t1AfterEdit.intervalMs === 400 &&
       /another tab/.test(t1AfterEdit.status) && t1AfterEdit.total >= t1BeforeEdit &&
       t1StoredAfterClose && t1StoredAfterClose.intervalMs === 400 && t1StoredAfterClose.lifetime >= t1BeforeEdit,
       `before=${t1BeforeEdit}, t1AfterEdit=${JSON.stringify(t1AfterEdit)}, stored=${JSON.stringify(t1StoredAfterClose)}`);
    W.close();
  } finally {
    srv.close();
  }
} catch (e) { out.push("FAIL  harness crashed: " + e.stack); }
chrome.kill();
const fails = out.filter(l => l.startsWith("FAIL")).length;
console.log((fails ? `${out.length - fails} passed, ${fails} FAILED` : `ALL PASS (${out.length})`) + "\n" + out.join("\n"));
process.exit(fails ? 1 : 0);
