// Pocket Sand — load test: the REAL unpacked extension in headless Chromium,
// driven over the DevTools protocol (Node 24's built-in WebSocket, no deps).
// Every other harness stubs chrome.*; this one proves the merged extension
// actually loads: the worker starts, both workers share one scope, both
// content scripts run, the popup's route turns Piercer on, and it pierces a
// real overlay. Written 2026-09-23 with the merge (0.6.0). Since 0.7.0 it also checks that
// Piercer stays on through a reload of its tab, and Keep Awake's switch, alarm and nudge.
//
//   node test/extension-loadtest.mjs          (CHROME=/path/to/chromium to override; see find-chrome.mjs)
//
// Needs a Chromium that allows --load-extension (Chrome for Testing / the
// Playwright build does; branded Chrome 137+ does not).
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromePath } from "./find-chrome.mjs";
const B = chromePath();
const EXT = join(dirname(fileURLToPath(import.meta.url)), "..", "pocket-sand");
const S = mkdtempSync(join(tmpdir(), "mt-load-"));
writeFileSync(join(S, "page.html"), `<!DOCTYPE html><html><body style="margin:0">
<button id="b" style="position:absolute;left:40px;top:40px;width:120px;height:36px">Buy</button>
<div style="position:absolute;left:0;top:0;width:400px;height:200px;z-index:10"></div>
<script>window.moves = 0; document.addEventListener("mousemove", () => window.moves++);</script></body></html>`);
const PORT = 9200 + Math.floor(Math.random() * 90);   // random: a slow-dying Chromium from the last run may still hold a fixed port
const chrome = spawn(B, ["--headless=new", "--no-sandbox", `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${S}/prof`, `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`,
  "--window-size=1200,800", `file://${S}/page.html`], { stdio: ["ignore", "ignore", "pipe"] });
let errlog = ""; chrome.stderr.on("data", d => errlog += d);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const J = async p => (await fetch(`http://127.0.0.1:${PORT}` + p)).json();
let id = 0;
function conn(ws) {
  const w = new WebSocket(ws), pend = new Map(), events = [];
  w.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else events.push(m); };
  const ready = new Promise(r => w.onopen = r);
  return { ready, events, send: (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); w.send(JSON.stringify({ id: i, method, params })); }), close: () => w.close() };
}
const out = []; const ok = (n, c, d = "") => out.push(`${c ? "PASS" : "FAIL"}  ${n}${c ? "" : "  — " + d}`);
try {
  let targets = [];
  // 30 s, not 10: on a loaded machine the worker can take longer to appear.
  // Chrome can ship its own extensions with a background.js worker (Chrome for Testing 158 has
  // "Gemini in Chrome"), so the first one is not necessarily ours: ask each for its manifest name.
  const nameOf = async w => { try { const c = conn(w.webSocketDebuggerUrl); await c.ready;
    for (let k = 0; k < 40; k++) { const r = (await c.send("Runtime.evaluate", { expression: "typeof chrome === 'object' && chrome.runtime && chrome.runtime.getManifest ? chrome.runtime.getManifest().name : ''", returnByValue: true })).result; if (r.result && r.result.value) return r.result.value; await sleep(125); }
  } catch {} return ""; };
  let sw = null;
  for (let i = 0; i < 120 && !sw; i++) { try { targets = await J("/json/list");
    for (const w of targets.filter(t => t.type === "service_worker" && /\/background\.js$/.test(t.url))) if (await nameOf(w) === "Pocket Sand — Browser utilities") { sw = w; break; } } catch {} if (!sw) await sleep(250); }
  ok("service worker started", !!sw, JSON.stringify(targets.map(t => [t.type, t.url])));
  const extId = sw && sw.url.split("/")[2];
  const W = conn(sw.webSocketDebuggerUrl); await W.ready;
  const ev = async (c, expr) => (await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result;
  // Poll, don't guess: the worker's chrome.* binds a moment after the target appears.
  for (let i = 0; i < 40; i++) { if ((await ev(W, "typeof chrome.runtime")).result.value === "object") break; await sleep(125); }
  const man = await ev(W, "chrome.runtime.getManifest().name + ' ' + chrome.runtime.getManifest().version");
  ok("manifest is Pocket Sand — Browser utilities 0.9.0", man.result.value === "Pocket Sand — Browser utilities 0.9.0", JSON.stringify(man));
  const cmds = await ev(W, "chrome.commands.getAll().then(c => c.map(x => x.name).sort().join(','))");
  ok("AutoClicker's two commands registered, and no Piercer chord", cmds.result.value === "_execute_action,mt-start-all,mt-stop-all" || cmds.result.value === "mt-start-all,mt-stop-all", cmds.result.value);
  const fns = await ev(W, "[typeof deliver, typeof setMode, typeof modeOf, typeof tabCounts, typeof setAwake, typeof nudgeTick].join(',')");
  ok("all three tools' workers loaded into one global scope", fns.result.value === "function,function,function,object,function,function", fns.result.value);

  const page = (await J("/json/list")).find(t => t.type === "page" && /page\.html/.test(t.url));
  const P = conn(page.webSocketDebuggerUrl); await P.ready;
  await P.send("Runtime.enable");
  // Poll for the content scripts' isolated world, and for both tools inside it.
  const isoOf = () => P.events.filter(e => e.method === "Runtime.executionContextCreated").map(e => e.params.context)
      .find(c => c.origin && c.origin.startsWith("chrome-extension://") || (c.auxData && c.auxData.type === "isolated"));
  // The page is opened on Chrome's command line, so it can finish loading before the extension has
  // registered its content scripts; then they never arrive. If no extension world shows, reload once.
  const bothIn = async () => { const c = isoOf(); if (!c) return false;
    const r = (await P.send("Runtime.evaluate", { expression: "!!(window.__MT && window.__MTP)", contextId: c.id, returnByValue: true })).result;
    return !!(r.result && r.result.value); };
  let found = false;
  for (let i = 0; i < 40 && !found; i++) { found = await bothIn(); if (!found) await sleep(125); }
  if (!found) { await P.send("Page.reload"); for (let i = 0; i < 120 && !found; i++) { found = await bothIn(); if (!found) await sleep(125); } }
  const ctxs = P.events.filter(e => e.method === "Runtime.executionContextCreated").map(e => e.params.context);
  const iso = ctxs.find(c => c.origin && c.origin.startsWith("chrome-extension://") || (c.auxData && c.auxData.type === "isolated"));
  ok("content scripts running in an isolated world", !!iso, JSON.stringify(ctxs.map(c => [c.name, c.auxData && c.auxData.type])));
  const inIso = async expr => (await P.send("Runtime.evaluate", { expression: expr, contextId: iso.id, returnByValue: true })).result;
  const both = await inIso("[!!window.__MT, !!window.__MTP, window.__MT && window.__MT.version].join(',')");
  ok("AutoClicker and Piercer both loaded on the page", both.result.value === "true,true,0.5.26", both.result.value);
  const before = await inIso("window.__MTP.active");
  ok("Piercer starts off", before.result.value === false, JSON.stringify(before));

  // The popup's route: MTP_SETTAB through the worker, broadcast to the tab.
  const tabId = (await ev(W, "chrome.tabs.query({}).then(t => t.find(x => /page\\.html/.test(x.url)).id)")).result.value;
  await ev(W, `setMode(${tabId}, true)`); await sleep(300);
  const after = await inIso("window.__MTP.active");
  ok("worker switch turns Piercer on in the page", after.result.value === true, JSON.stringify(after));
  const d = await inIso("JSON.stringify((({armed, verdict}) => ({armed, verdict}))(window.__MTP.evaluate(60, 58)))");
  ok("and it pierces the real overlay to the Buy button", /"armed":true/.test(d.result.value) && /button#b/.test(d.result.value), d.result.value);
  // Sticky per tab (Piercer 0.8.0): a reload is a new document, and it must come back piercing.
  const isoAfterReload = async () => {
    const seen = P.events.length; await P.send("Page.reload");
    for (let i = 0; i < 120; i++) {
      const c = P.events.slice(seen).filter(e => e.method === "Runtime.executionContextCreated").map(e => e.params.context)
        .find(c => c.origin && c.origin.startsWith("chrome-extension://") || (c.auxData && c.auxData.type === "isolated"));
      if (c) { const r = (await P.send("Runtime.evaluate", { expression: "!!window.__MTP", contextId: c.id, returnByValue: true })).result;
               if (r.result && r.result.value) return c; }
      await sleep(125);
    }
    return null;
  };
  const onAfter = async (c) => { for (let i = 0; i < 40; i++) {
      const r = (await P.send("Runtime.evaluate", { expression: "window.__MTP.active", contextId: c.id, returnByValue: true })).result;
      if (r.result && r.result.value === true) return true; await sleep(100); } return false; };
  let iso2 = await isoAfterReload();
  ok("Piercer stays on through a reload of its tab", !!iso2 && await onAfter(iso2), "came back off");
  await ev(W, `setMode(${tabId}, false)`); await sleep(300);
  ok("and off again", (await P.send("Runtime.evaluate", { expression: "window.__MTP.active", contextId: iso2 && iso2.id, returnByValue: true })).result.result.value === false);
  iso2 = await isoAfterReload(); await sleep(600);
  ok("and stays off through the next reload", !!iso2 && (await P.send("Runtime.evaluate", { expression: "window.__MTP.active", contextId: iso2.id, returnByValue: true })).result.result.value === false);

  // Keep Awake: the screen request and the alarm follow storage; a nudge reaches the page's own listeners.
  await ev(W, `setNudge(${tabId}, true)`);
  const aw = await ev(W, `Promise.all([awakeState(), chrome.alarms.get("awake-nudge")]).then(([s, a]) => JSON.stringify({ on: s.on, tabs: s.tabs, alarm: !!a }))`);
  ok("nudging a tab turns Keep Awake on and arms the 30 s alarm", aw.result.value === JSON.stringify({ on: true, tabs: [tabId], alarm: true }), aw.result.value);
  const movesBefore = (await P.send("Runtime.evaluate", { expression: "window.moves", returnByValue: true })).result.result.value;
  await ev(W, "nudgeTick()"); await ev(W, "nudgeTick()");
  const movesAfter = (await P.send("Runtime.evaluate", { expression: "window.moves", returnByValue: true })).result.result.value;
  ok("a nudge reaches the page's own mousemove listener", movesAfter - movesBefore === 2, `${movesBefore} → ${movesAfter}`);
  await ev(W, "setAwake(false)");
  const aw2 = await ev(W, `Promise.all([awakeState(), chrome.alarms.get("awake-nudge")]).then(([s, a]) => JSON.stringify({ on: s.on, tabs: s.tabs, alarm: !!a }))`);
  ok("turning Keep Awake off ends the nudges and the alarm", aw2.result.value === JSON.stringify({ on: false, tabs: [], alarm: false }), aw2.result.value);
  const badge = await ev(W, `chrome.action.getBadgeText({tabId:${tabId}})`);
  ok("Piercer left the badge alone (it belongs to AutoClicker)", badge.result.value === "", JSON.stringify(badge.result));

  // The popup itself, as a page: loads without exceptions.
  const pop = await J(`/json/new?chrome-extension://${extId}/popup.html`).catch(() => null) ||
              await (await fetch(`http://127.0.0.1:${PORT}/json/new?chrome-extension://${extId}/popup.html`, { method: "PUT" })).json();
  const PP = conn(pop.webSocketDebuggerUrl); await PP.ready; await PP.send("Runtime.enable"); await sleep(1500);
  const exc = PP.events.filter(e => e.method === "Runtime.exceptionThrown");
  ok("popup opens without exceptions", exc.length === 0, JSON.stringify(exc.map(e => e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description)).slice(0, 300));
  // the popup fills its buttons after reading storage: poll for the switch instead of trusting the sleep
  let txt = null;
  for (let i = 0; i < 40; i++) { txt = (await PP.send("Runtime.evaluate", { expression: "document.getElementById('pierce') && document.getElementById('pierce').title", returnByValue: true })).result; if (txt.result && txt.result.value) break; await sleep(125); }
  ok("popup has the Piercer switch", !!(txt.result && txt.result.value), JSON.stringify(txt));
  const awk = (await PP.send("Runtime.evaluate", { expression: "document.getElementById('awake').getAttribute('aria-label') + ' | ' + document.getElementById('awake-note').textContent", returnByValue: true })).result;
  ok("popup has the Keep Awake switch and says what it cannot do", /Keep screen awake/.test(awk.result.value) && /can't move your real pointer/.test(awk.result.value), awk.result.value);
  const qrb = (await PP.send("Runtime.evaluate", { expression: "!!document.getElementById('qr')", returnByValue: true })).result;
  ok("popup has the QR button", qrb.result.value === true, JSON.stringify(qrb));

  // The QR page, as the popup opens it: loads clean and draws the code for the address it was given.
  const qp = await (await fetch(`http://127.0.0.1:${PORT}/json/new?chrome-extension://${extId}/qr/qr.html?text=https%3A%2F%2Fexample.org%2F`, { method: "PUT" })).json();
  const QP = conn(qp.webSocketDebuggerUrl); await QP.ready; await QP.send("Runtime.enable");
  let qs = null;
  for (let i = 0; i < 40; i++) { qs = (await QP.send("Runtime.evaluate", { expression: "document.getElementById('info').textContent + ' | ' + document.querySelectorAll('#preview svg path').length", returnByValue: true })).result; if (qs.result && /Version/.test(qs.result.value)) break; await sleep(125); }
  const qexc = QP.events.filter(e => e.method === "Runtime.exceptionThrown");
  ok("QR page opens without exceptions and draws the code", qexc.length === 0 && /^Version 2, 25×25 .* \| 1$/.test(qs.result.value), qs.result.value + JSON.stringify(qexc).slice(0, 200));
  W.close(); P.close(); PP.close(); QP.close();
} catch (e) { out.push("FAIL  harness crashed: " + e.stack); }
chrome.kill();
const fails = out.filter(l => l.startsWith("FAIL")).length;
process.exitCode = fails ? 1 : 0;
console.log((fails ? `${out.length - fails} passed, ${fails} FAILED` : `ALL PASS (${out.length})`) + "\n" + out.join("\n"));
