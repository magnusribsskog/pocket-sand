// Pocket Sand — already-open tabs right after install (no pre-injected content scripts yet).
//
// When a user installs Pocket Sand (or grants site access on click), tabs that are already
// open have none of manifest.json's content_scripts injected yet. Every tool that can run on
// demand should work cleanly there — and never silently aim at (40, 40), pretend Unlock is on
// while doing nothing, mislabel Piercer as "Unavailable on this page", or falsely claim
// "Pocket Sand was reloaded" on a fresh install.
//
//   node test/open-tab-install-loadtest.mjs   (CHROME=/path/to/chromium to override)
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { chromePath } from "./find-chrome.mjs";

const SRC_EXT = join(dirname(fileURLToPath(import.meta.url)), "..", "extension");
const S = mkdtempSync(join(tmpdir(), "ps-open-tab-"));
const EXT = join(S, "ext");
cpSync(SRC_EXT, EXT, { recursive: true });
const mfPath = join(EXT, "manifest.json");
const mf = JSON.parse(readFileSync(mfPath, "utf8"));
// Simulate tabs opened BEFORE Pocket Sand was installed: zero manifest content scripts pre-injected.
mf.content_scripts = [];
writeFileSync(mfPath, JSON.stringify(mf, null, 2));

const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xFFFFFFFF; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const pngChunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(120, 0); ihdr.writeUInt32BE(90, 4); ihdr[8] = 8; ihdr[9] = 2;
const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(Buffer.alloc((120 * 3 + 1) * 90))), pngChunk("IEND", Buffer.alloc(0))]);

const srv = await new Promise(resolve => {
  const s = createServer((req, res) => {
    if (req.url === "/pic.png") { res.writeHead(200, { "content-type": "image/png" }); return res.end(PNG); }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (req.url === "/page" || req.url === "/grab") {
      return res.end(`<!DOCTYPE html><html lang="en"><body style="margin:0">
        <button id="corner-trap" style="position:fixed;left:10px;top:10px;width:90px;height:60px">Delete Account</button>
        <button id="want" style="position:fixed;left:360px;top:240px;width:140px;height:44px">Click Me</button>
        <div style="position:fixed;left:360px;top:120px;width:140px;height:44px">
          <button id="under" style="width:140px;height:44px">Under Overlay</button>
          <div id="cover" style="position:absolute;inset:0;z-index:10"></div>
        </div>
        <p id="locked" style="position:fixed;left:20px;top:140px;user-select:none">Blocked text</p>
        <img id="pic" src="/pic.png" width="120" height="90" style="position:fixed;left:20px;top:220px">
        <script>
          window.underClicks = 0; window.ctxBlocked = 0;
          document.getElementById("under").addEventListener("click", () => window.underClicks++);
          document.addEventListener("contextmenu", e => { e.preventDefault(); window.ctxBlocked++; });
        </script></body></html>`);
    }
    res.end("<!DOCTYPE html><body>ok</body>");
  });
  s.listen(0, "127.0.0.1", () => resolve(s));
});
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;

const PORT = 9300 + Math.floor(Math.random() * 90);
const chrome = spawn(chromePath(), ["--headless=new", "--no-sandbox", `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${S}/prof`, `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`,
  "--window-size=1200,800", "about:blank"], { stdio: "ignore" });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const J = async (p, o) => (await fetch(`http://127.0.0.1:${PORT}` + p, o)).json();
let id = 0;
function conn(ws) {
  const w = new WebSocket(ws), pend = new Map();
  w.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const ready = new Promise(r => w.onopen = r);
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); w.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result;
    if (!r || r.exceptionDetails) throw new Error(expression + " -> " + JSON.stringify(r));
    return r.result.value;
  };
  return { ready, send, ev, close: () => w.close() };
}
const until = async (f, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end;) { try { const v = await f(); if (v) return v; } catch {} await sleep(100); } return null; };
const out = [];
const ok = (name, cond, detail = "") => out.push(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);

try {
  let W = null, extId = null;
  await until(async () => {
    for (const t of (await J("/json/list")).filter(t => t.type === "service_worker" && /\/background\.js$/.test(t.url))) {
      const c = conn(t.webSocketDebuggerUrl); await c.ready;
      if (await c.ev("chrome.runtime.getManifest().short_name") === "Pocket Sand") { W = c; extId = t.url.split("/")[2]; return true; }
      c.close();
    }
  }, 30000);
  if (!W) throw new Error("extension service worker did not start");

  const openTab = async (url) => {
    const t = await J(`/json/new?${encodeURI(url)}`, { method: "PUT" });
    const C = conn(t.webSocketDebuggerUrl); await C.ready; await C.send("Page.enable");
    return { t, C, ev: C.ev, close: async () => { C.close(); await fetch(`http://127.0.0.1:${PORT}/json/close/${t.id}`); } };
  };
  const openPopupForTabId = async (targetTabId) => {
    const t = await J(`/json/new?about:blank`, { method: "PUT" });
    const C = conn(t.webSocketDebuggerUrl); await C.ready; await C.send("Page.enable");
    await C.send("Page.addScriptToEvaluateOnNewDocument", { source:
      `if (globalThis.chrome?.tabs) { const q = chrome.tabs.query.bind(chrome.tabs); chrome.tabs.query = (a) => a.active ? chrome.tabs.get(${targetTabId}).then(t => [t]) : q(a); }` });
    await C.send("Page.navigate", { url: `chrome-extension://${extId}/popup.html` });
    await until(() => C.ev("document.readyState === 'complete'"));
    await sleep(300);
    return { t, C, ev: C.ev, close: async () => { C.close(); await fetch(`http://127.0.0.1:${PORT}/json/close/${t.id}`); } };
  };
  const tabIdOf = (prefix) => W.ev(`chrome.tabs.query({}).then(ts => ts.find(t => (t.url || "").startsWith(${JSON.stringify(prefix)}))?.id)`);
  const inIso = (tid, fnSrc) => W.ev(`chrome.scripting.executeScript({ target: { tabId: ${tid} }, func: ${fnSrc} }).then(r => r[0]?.result, () => null)`);

  // ── 1. Open /page with NO pre-injected content scripts ──
  const P = await openTab(ORIGIN + "/page");
  const tid = await until(() => tabIdOf(ORIGIN + "/page"));
  await until(() => P.ev("document.readyState === 'complete'"));

  // 1a. Popup on pre-existing scriptable tab: AutoClicker ready (not "offline"), Piercer enabled (not "Unavailable").
  const POP = await openPopupForTabId(tid);
  const popState = await POP.ev(`({
    offlineHidden: getComputedStyle(document.getElementById("offline")).display === "none",
    pierceDisabled: document.getElementById("pierce").disabled,
    pierceHint: document.getElementById("pierce").previousElementSibling.querySelector("small").textContent,
  })`);
  ok("popup shows AutoClicker available on a pre-existing scriptable tab",
     popState.offlineHidden === true, JSON.stringify(popState));
  ok("popup enables Piercer on a pre-existing scriptable tab (not 'Unavailable on this page')",
     popState.pierceDisabled === false && !/Unavailable/.test(popState.pierceHint), JSON.stringify(popState));

  // 1b. Clicking Piercer switch injects piercer/content.js and pierces the invisible overlay immediately.
  await POP.ev(`document.getElementById("pierce").click()`);
  const pierceOn = await until(() => inIso(tid, "() => !!(window.__MTP && window.__MTP.active)"));
  const popPierceChecked = await until(() => POP.ev(`document.getElementById("pierce").getAttribute("aria-checked") === "true"`));
  const ubox = await P.ev(`(() => { const r = document.getElementById("under").getBoundingClientRect(); return { x: r.left + 20, y: r.top + 20 }; })()`);
  await P.C.send("Page.bringToFront");
  await P.C.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: ubox.x, y: ubox.y });
  await sleep(200);
  for (const type of ["mousePressed", "mouseReleased"])
    await P.C.send("Input.dispatchMouseEvent", { type, x: ubox.x, y: ubox.y, button: "left", clickCount: 1 });
  await sleep(150);
  const underClicks = await P.ev("window.underClicks");
  ok("turning Piercer ON on a pre-existing tab works immediately without reload",
     pierceOn === true && popPierceChecked === true && underClicks === 1,
     `pierceOn=${pierceOn}, checked=${popPierceChecked}, underClicks=${underClicks}`);
  await POP.ev(`document.getElementById("pierce").click()`);
  await sleep(200);

  // 1c. AutoClicker 'Place Clicker-Icon' on a pre-existing tab (even after Piercer is loaded!) MUST NOT silently aim at (40, 40) (#corner-trap).
  await W.ev(`deliver(${tid}, 0, "MT_PLACE")`);
  await sleep(300);
  const placeState = await inIso(tid, `() => ({
    count: window.__MT ? window.__MT.clickers.size : -1,
    picking: document.documentElement.classList.contains("mt-picking"),
    firstFp: window.__MT && window.__MT.clickers.size ? [...window.__MT.clickers.values()][0].fp?.id : null,
  })`);
  ok("Place Clicker-Icon on a pre-existing tab enters pick mode instead of silently targeting (40, 40)",
     placeState && placeState.count === 0 && placeState.picking === true && placeState.firstFp === null,
     JSON.stringify(placeState));
  await inIso(tid, `() => window.__MT && window.__MT.exitPickMode()`);

  // 1d. Turning Unlock ON in the popup injects unlock/content.js into the open tab and unlocks immediately.
  const selBefore = await P.ev(`getComputedStyle(document.getElementById("locked")).userSelect`);
  await P.C.send("Page.bringToFront");
  for (const type of ["mousePressed", "mouseReleased"])
    await P.C.send("Input.dispatchMouseEvent", { type, x: 60, y: 150, button: "right", clickCount: 1 });
  await sleep(150);
  const blockedBefore = await P.ev("window.ctxBlocked");
  await POP.ev(`document.getElementById("unlock").click()`);
  const unlockActive = await until(() => inIso(tid, "() => !!(window.__MTU && window.__MTU.on && document.getElementById('pocket-sand-unlock-css'))"));
  const selAfter = await P.ev(`getComputedStyle(document.getElementById("locked")).userSelect`);
  await P.C.send("Page.bringToFront");
  for (const type of ["mousePressed", "mouseReleased"])
    await P.C.send("Input.dispatchMouseEvent", { type, x: 60, y: 150, button: "right", clickCount: 1 });
  await sleep(150);
  const blockedAfter = await P.ev("window.ctxBlocked");
  ok("turning Unlock ON on a pre-existing tab injects and unlocks immediately without reload",
     unlockActive === true && selBefore === "none" && selAfter === "text" &&
     blockedBefore >= 1 && blockedAfter === blockedBefore,
     `unlockActive=${unlockActive}, sel=${selBefore}->${selAfter}, ctxBlocked=${blockedBefore}->${blockedAfter}`);
  await POP.close();
  await P.close();

  // ── 2. Image under the pointer (Grab) on a fresh pre-existing tab ──
  const G = await openTab(ORIGIN + "/grab");
  const gtid = await until(() => tabIdOf(ORIGIN + "/grab"));
  await until(() => G.ev("document.readyState === 'complete'"));
  await W.ev(`grabAt(${gtid}, 0)`);
  await sleep(250);
  const toast1 = await G.ev(`document.getElementById("mt-toast")?.textContent || null`);
  const armedUnlock = await inIso(gtid, "() => !!window.__MTU_LOADED");
  // Right-click the image again (NO reload!) and invoke grabAt: card should open now.
  await G.C.send("Page.bringToFront");
  for (const type of ["mousePressed", "mouseReleased"])
    await G.C.send("Input.dispatchMouseEvent", { type, x: 60, y: 260, button: "right", clickCount: 1 });
  await sleep(150);
  const res2 = await W.ev(`grabAt(${gtid}, 0)`);
  await sleep(200);
  const card2 = await G.ev(`!!document.getElementById("pocket-sand-grab-root")`);
  ok("Grab on a pre-existing tab avoids false 'was reloaded' toast and works on the next right-click without reload",
     toast1 && !/reloaded/i.test(toast1) && armedUnlock === true && res2 === 1 && card2 === true,
     `toast1=${JSON.stringify(toast1)}, armedUnlock=${armedUnlock}, res2=${res2}, card2=${card2}`);
  await G.close();

  // ── 3. Truly unscriptable chrome:// tab still shows Unavailable / offline ──
  const beforeTabs = new Set(await W.ev(`chrome.tabs.query({}).then(ts => ts.map(t => t.id))`));
  const CV = await openTab("chrome://version/");
  const cvTid = await until(async () => {
    const ids = await W.ev(`chrome.tabs.query({}).then(ts => ts.map(t => t.id))`);
    return ids.find(id => !beforeTabs.has(id));
  });
  await sleep(300);
  const POPC = await openPopupForTabId(cvTid);
  const cvState = await POPC.ev(`({
    offlineShown: getComputedStyle(document.getElementById("offline")).display !== "none",
    pierceDisabled: document.getElementById("pierce").disabled,
    pierceHint: document.getElementById("pierce").previousElementSibling.querySelector("small").textContent,
  })`);
  ok("popup still marks chrome:// pages as unavailable for AutoClicker and Piercer",
     cvState.offlineShown === true && cvState.pierceDisabled === true && /Unavailable/.test(cvState.pierceHint),
     JSON.stringify(cvState));
  await POPC.close();
  await CV.close();

  W.close();
} catch (e) { out.push("FAIL  harness crashed: " + e.stack); }
chrome.kill();
srv.close();
const fails = out.filter(l => l.startsWith("FAIL")).length;
console.log((fails ? `${out.length - fails} passed, ${fails} FAILED` : `ALL PASS (${out.length})`) + "\n" + out.join("\n"));
process.exit(fails ? 1 : 0);
