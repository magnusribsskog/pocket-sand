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
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { chromePath } from "./find-chrome.mjs";
const B = chromePath();
const EXT = join(dirname(fileURLToPath(import.meta.url)), "..", "extension");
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
  ok("manifest is Pocket Sand — Browser utilities 0.9.2", man.result.value === "Pocket Sand — Browser utilities 0.9.2", JSON.stringify(man));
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

  // ── Piercer vs Pocket Sand UI, Shadow-DOM widgets, Esc in input, and bfcache ──
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xFFFFFFFF; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(120, 0); ihdr.writeUInt32BE(90, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((120 * 3 + 1) * 90);
  const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  const srv = await new Promise(resolve => {
    const s = createServer((req, res) => {
      if (req.url === "/pic.png") { res.writeHead(200, { "content-type": "image/png" }); return res.end(PNG); }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "max-age=60" });
      if (req.url === "/peel") {
        return res.end(`<!DOCTYPE html><html lang="en"><body style="margin:0;padding:40px">
          <div id="stage" style="width:500px;height:360px;background:#eef;padding:20px;position:relative">
            <img id="pic" src="/pic.png" width="120" height="90" style="position:absolute;left:40px;top:40px">
            <button id="target" style="position:absolute;left:100px;top:120px;width:140px;height:50px">Target</button>
            <button id="under-spoof" style="position:absolute;left:100px;top:240px;width:140px;height:44px">Under Spoof</button>
            <div id="wc" style="position:fixed;left:320px;top:80px"></div>
          </div>
          <script>
            const sr = document.getElementById("wc").attachShadow({ mode: "open" });
            sr.innerHTML = '<button id="wc-btn" style="width:120px;height:40px;background:#222;color:#fff">Shadow Action</button>';
            window.wcClicks = 0; window.underSpoofClicks = 0;
            sr.getElementById("wc-btn").addEventListener("click", () => window.wcClicks++);
            document.getElementById("under-spoof").addEventListener("click", () => window.underSpoofClicks++);
          </script></body></html>`);
      }
      if (req.url === "/piercer-a") {
        return res.end(`<!DOCTYPE html><html lang="en"><body>
          <input id="q" type="text" value="search">
          <a id="go-b" href="/piercer-b">Go B</a>
          <script>window.bf = false; window.addEventListener("pageshow", e => { if (e.persisted) window.bf = true; });</script>
        </body></html>`);
      }
      if (req.url === "/piercer-b") return res.end(`<!DOCTYPE html><html lang="en"><body><h1>B</h1></body></html>`);
      res.end("<!DOCTYPE html><body>ok</body>");
    });
    s.listen(0, "127.0.0.1", () => resolve(s));
  });
  const ORIGIN = `http://127.0.0.1:${srv.address().port}`;
  try {
    const until = async (f, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end;) { try { const v = await f(); if (v) return v; } catch {} await sleep(100); } return null; };
    const openHttp = async (url) => {
      const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURI(url)}`, { method: "PUT" })).json();
      const C = conn(t.webSocketDebuggerUrl); await C.ready; await C.send("Page.enable");
      return { t, C, ev: (e) => ev(C, e).then(r => r?.result?.value), close: async () => { C.close(); await fetch(`http://127.0.0.1:${PORT}/json/close/${t.id}`); } };
    };
    const tabIdOf = (prefix) => ev(W, `chrome.tabs.query({}).then(ts => ts.find(t => (t.url || "").startsWith(${JSON.stringify(prefix)}))?.id)`).then(r => r?.result?.value);
    const inTabIso = (tid, fnSrc) => ev(W, `chrome.scripting.executeScript({ target: { tabId: ${tid} }, func: ${fnSrc} }).then(r => r[0]?.result)`).then(r => r?.result?.value);

    const PEEL = await openHttp(ORIGIN + "/peel");
    const peelTid = await until(() => tabIdOf(ORIGIN + "/peel"));
    await until(() => inTabIso(peelTid, "() => !!window.__MT && !!window.__MTP && window.__MT._storeState().state === 'ready'"));
    const pos = await inTabIso(peelTid, `() => {
      const el = document.getElementById("target"), r = el.getBoundingClientRect();
      const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: r.left + 40, y: r.top + 30, intervalMs: 500 });
      c.el = el; window.__MT.start(c);
      const ir = c.iconEl.getBoundingClientRect();
      return { x: ir.left + ir.width / 2, y: ir.top + ir.height / 2 };
    }`);
    await ev(W, `setMode(${peelTid}, true)`); await sleep(250);
    await PEEL.C.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pos.x, y: pos.y });
    await sleep(200);
    const peeledAc = await inTabIso(peelTid, `() => document.getElementById("pocket-sand-root")?.hasAttribute("data-mtp-peel")`);
    for (const type of ["mousePressed", "mouseReleased"])
      await PEEL.C.send("Input.dispatchMouseEvent", { type, x: pos.x, y: pos.y, button: "left", clickCount: 1 });
    await sleep(150);
    const stillRunning = await inTabIso(peelTid, "() => [...window.__MT.clickers.values()][0].running");
    ok("Piercer does not peel AutoClicker icon so user can click to pause it", !peeledAc && !stillRunning,
       `peeledAc=${peeledAc}, stillRunning=${stillRunning}`);
    await inTabIso(peelTid, "() => { window.__MT.stopAll(); window.__MT.removeAll(); }");

    for (const type of ["mousePressed", "mouseReleased"])
      await PEEL.C.send("Input.dispatchMouseEvent", { type, x: 100, y: 100, button: "right", clickCount: 1 });
    await sleep(150);
    await ev(W, `grabAt(${peelTid}, 0)`); await sleep(250);
    const gpos = await inTabIso(peelTid, `() => {
      const b = document.getElementById("pocket-sand-grab-root")?.shadowRoot?.querySelector("button");
      const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }`);
    await PEEL.C.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: gpos.x, y: gpos.y });
    await sleep(200);
    const peeledGrab = await inTabIso(peelTid, `() => document.getElementById("pocket-sand-grab-root")?.hasAttribute("data-mtp-peel")`);
    ok("Piercer does not peel Grab's card", !peeledGrab, `peeledGrab=${peeledGrab}`);

    const wcPos = await PEEL.ev(`(() => { const r = document.getElementById("wc").shadowRoot.getElementById("wc-btn").getBoundingClientRect(); return { x: r.left + 20, y: r.top + 20 }; })()`);
    await PEEL.C.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: wcPos.x, y: wcPos.y });
    await sleep(200);
    const peeledWc = await PEEL.ev(`document.getElementById("wc").hasAttribute("data-mtp-peel")`);
    for (const type of ["mousePressed", "mouseReleased"])
      await PEEL.C.send("Input.dispatchMouseEvent", { type, x: wcPos.x, y: wcPos.y, button: "left", clickCount: 1 });
    await sleep(150);
    const wcClicks = await PEEL.ev("window.wcClicks");
    ok("Piercer does not peel a visible Shadow-DOM button host", !peeledWc && wcClicks === 1,
       `peeledWc=${peeledWc}, wcClicks=${wcClicks}`);

    // A page overlay spoofing id="pocket-sand-root" (and even setting window.__PS_HOSTS in the page world) MUST still be pierced.
    const spoofPos = await PEEL.ev(`(() => {
      const btn = document.getElementById("under-spoof"), r = btn.getBoundingClientRect();
      const ov = document.createElement("div");
      ov.id = "pocket-sand-root";
      ov.dataset.spoof = "1";
      ov.style.cssText = "position:fixed;left:" + r.left + "px;top:" + r.top + "px;width:" + r.width + "px;height:" + r.height + "px;z-index:2147483646;";
      document.body.appendChild(ov);
      window.__PS_HOSTS = new WeakSet([ov]);
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await PEEL.C.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: spoofPos.x, y: spoofPos.y });
    await sleep(200);
    const peeledSpoof = await PEEL.ev(`document.querySelector('[data-spoof="1"]').hasAttribute("data-mtp-peel")`);
    for (const type of ["mousePressed", "mouseReleased"])
      await PEEL.C.send("Input.dispatchMouseEvent", { type, x: spoofPos.x, y: spoofPos.y, button: "left", clickCount: 1 });
    await sleep(150);
    const spoofClicks = await PEEL.ev("window.underSpoofClicks");
    ok("Piercer still pierces a page overlay named pocket-sand-root", peeledSpoof && spoofClicks === 1,
       `peeledSpoof=${peeledSpoof}, spoofClicks=${spoofClicks}`);
    await ev(W, `setMode(${peelTid}, false)`);
    await PEEL.close();

    // Esc while input focused, and sticky Piercer across Back (bfcache).
    const PA = await openHttp(ORIGIN + "/piercer-a");
    const paTid = await until(() => tabIdOf(ORIGIN + "/piercer-a"));
    await until(() => inTabIso(paTid, "() => !!window.__MTP"));
    await ev(W, `setMode(${paTid}, true)`); await sleep(250);
    await PA.ev(`document.getElementById("q").focus()`);
    await PA.C.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await PA.C.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(200);
    const activeAfterEsc = await inTabIso(paTid, "() => window.__MTP.active");
    const modeAfterEsc = (await ev(W, `modeOf(${paTid})`)).result.value;
    ok("pressing Esc stops Piercer even when an <input> has focus", activeAfterEsc === false && modeAfterEsc === false,
       `activeAfterEsc=${activeAfterEsc}, modeAfterEsc=${modeAfterEsc}`);

    // Whether the page comes back from the back/forward cache is Chromium's choice, and on a machine short
    // of memory it chooses not to. So: three tries to get it, Piercer on in every one of them, and a line
    // that says so if the cache was never used. That is no fault of Piercer's, and not a red cross.
    await ev(W, `setMode(${paTid}, true)`); await sleep(250);
    let bf = false, activeOnBack = true, tries = 0;
    while (!bf && activeOnBack && tries++ < 3) {
      await PA.ev(`document.getElementById("go-b").click()`);
      const there = await until(() => PA.ev(`location.pathname === "/piercer-b" && document.readyState === "complete"`));
      await sleep(300);
      await PA.ev(`history.back()`);
      const back = await until(() => PA.ev(`location.pathname === "/piercer-a" && document.readyState === "complete"`));
      if (!there || !back) { ok("the test page goes to B and back", false, `there=${there}, back=${back}`); break; }
      activeOnBack = await until(() => inTabIso(paTid, "() => !!window.__MTP && window.__MTP.active")) === true;
      bf = await PA.ev("window.bf") === true;
    }
    ok("sticky Piercer stays active across Back/Forward navigation", activeOnBack, `bf=${bf}, try ${tries}`);
    if (!bf) console.log("NOTE  Chromium did not use its back/forward cache in three tries; that way back was not tested.");

    // If turned off on B, Back to A stays off too.
    await PA.ev(`document.getElementById("go-b").click()`);
    await until(() => PA.ev(`location.pathname === "/piercer-b" && document.readyState === "complete"`));
    await ev(W, `setMode(${paTid}, false)`); await sleep(200);
    await PA.ev(`history.back()`);
    await until(() => PA.ev(`location.pathname === "/piercer-a"`));
    await sleep(300);
    const activeWhenOff = await inTabIso(paTid, "() => window.__MTP.active");
    ok("sticky Piercer stays off on Back (bfcache) when turned off before going Back", activeWhenOff === false,
       `activeWhenOff=${activeWhenOff}`);
    await PA.close();
  } finally {
    srv.close();
  }

  W.close(); P.close(); PP.close(); QP.close();
} catch (e) { out.push("FAIL  harness crashed: " + e.stack); }
chrome.kill();
const fails = out.filter(l => l.startsWith("FAIL")).length;
process.exitCode = fails ? 1 : 0;
console.log((fails ? `${out.length - fails} passed, ${fails} FAILED` : `ALL PASS (${out.length})`) + "\n" + out.join("\n"));
