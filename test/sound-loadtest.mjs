// Pocket Sand — tab sound, with the REAL extension (2026-09-24, 0.5.21).
//
// Magnus: suppress the click sounds when the tab is not the one you are
// looking at, and give sound an on/off switch. An extension can only mute a
// whole tab, so that is what is tested, against Chrome's own mutedInfo.
//
//   node test/sound-loadtest.mjs          (CHROME=/path/to/chromium to override; see find-chrome.mjs)
//
// Out of view is simulated inside AutoClicker's isolated world (its own view
// of document.visibilityState), which is exactly what its listener reads.
// Not covered here: a tab muted by the USER staying muted — only the browser
// UI can mute as the user, and every API mute is recorded as an extension's.
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromePath } from "./find-chrome.mjs";
const B = chromePath();
const EXT = join(dirname(fileURLToPath(import.meta.url)), "..", "extension");
const S = mkdtempSync(join(tmpdir(), "mt-sound-"));
const PAGE = `file://${S}/page.html`;
writeFileSync(join(S, "page.html"), `<!DOCTYPE html><html><body style="margin:0">
<div id="cookie" style="position:absolute;left:40px;top:40px;width:120px;height:120px;cursor:pointer;background:#c96">cookie</div></body></html>`);
const PORT = 9900 + Math.floor(Math.random() * 90);
const chrome = spawn(B, ["--headless=new", "--no-sandbox", `--remote-debugging-port=${PORT}`, `--user-data-dir=${S}/prof`,
  `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`, "--window-size=1200,800", PAGE], { stdio: "ignore" });
process.on("exit", () => { try { chrome.kill("SIGKILL"); } catch {} });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const J = async (p, init) => (await fetch(`http://127.0.0.1:${PORT}` + p, init)).json();
let id = 0;
function conn(ws) { const w = new WebSocket(ws), pend = new Map(), events = []; w.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else events.push(m); }; const ready = new Promise(r => w.onopen = r); return { ready, events, send: (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); w.send(JSON.stringify({ id: i, method, params })); }) }; }
async function waitFor(f, ms = 5000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await f(); if (v) return v; await sleep(150); } return null; }
const out = []; const ok = (n, c, d = "") => out.push(`${c ? "PASS" : "FAIL"}  ${n}${c ? "" : "  — " + d}`);
try {
  const page = await waitFor(async () => { try { return (await J("/json/list")).find(t => t.type === "page" && /page\.html$/.test(t.url)); } catch { return null; } }, 30000);   // Chromium can take ~10 s to expose DevTools under WSL (D-Bus timeouts)
  const P = conn(page.webSocketDebuggerUrl); await P.ready; await P.send("Runtime.enable");
  // wait for the content script's isolated world rather than scanning once after a fixed sleep
  const findCtx = async () => {
    for (const c of P.events.filter(e => e.method === "Runtime.executionContextCreated").map(e => e.params.context).filter(c => c.auxData && c.auxData.type === "isolated")) {
      const r = await P.send("Runtime.evaluate", { expression: "!!window.__MT", contextId: c.id, returnByValue: true });
      if (r.result.result && r.result.result.value === true) return c;
    }
    return null;
  };
  // The page can load before the extension has registered its content scripts; then reload once.
  let ctx = await waitFor(findCtx, 8000);
  if (!ctx) { await P.send("Page.reload"); ctx = await waitFor(findCtx, 15000); }
  const iso = async e => (await P.send("Runtime.evaluate", { expression: e, contextId: ctx.id, returnByValue: true, awaitPromise: true })).result.result.value;
  const extId = await iso("chrome.runtime.id");
  const pop = await J(`/json/new?chrome-extension://${extId}/popup.html`, { method: "PUT" });
  const X = conn(pop.webSocketDebuggerUrl); await X.ready; await X.send("Runtime.enable"); await sleep(600);
  const ext = async e => (await X.send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result.result.value;
  const muted = () => ext(`chrome.tabs.query({}).then(ts => { const t = ts.find(x => /page\\.html/.test(x.url || "")) || ts.find(x => x.id === ${page.id ? 0 : 0}); return JSON.stringify(t ? t.mutedInfo : null); })`);
  const isMuted = async () => { const m = JSON.parse(await muted() || "null"); return m && m.muted; };
  const setVis = v => iso(`Object.defineProperty(document, "visibilityState", { get: () => "${v}", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); 1`);

  // popup.js fills the button after reading storage: wait for the text rather than trusting a fixed sleep
  const soundText = await waitFor(async () => (await ext("document.getElementById('sound').textContent")) || null, 5000);
  ok("the popup draws the sound switch, on by default", /sound on/i.test(soundText || ""), soundText);
  await iso(`(() => { const el = document.getElementById("cookie"); const c = window.__MT.makeClicker({ mode: "element",
      fp: window.__MT.fingerprint(el), x: 60, y: 60, intervalMs: 200, jitterMs: 0, stopAfterMin: 0 }); window.__MT.start(c); return 1; })()`);
  // Opening the popup as a tab made it the active one, so the page really
  // is out of view now (and is rightly muted). Declare it in view.
  await setVis("visible"); await sleep(500);
  ok("running, in view, sound on: the tab plays", await isMuted() === false, await muted());
  await setVis("hidden");
  ok("THE REQUEST: out of view, the tab is muted", await waitFor(isMuted, 3000) === true, await muted());
  ok("and it is recorded as muted by this extension", JSON.parse(await muted()).reason === "extension", await muted());
  await setVis("visible");
  ok("back in view, it plays again", await waitFor(async () => (await isMuted()) === false, 3000) === true, await muted());
  await ext(`chrome.storage.local.set({ "mtcfg:sound": "off" })`);
  ok("sound switched off: muted while clicking, even in view", await waitFor(isMuted, 3000) === true, await muted());
  await X.send("Page.reload");
  ok("and the popup says so", await waitFor(async () =>
    /sound off/i.test(await ext("document.getElementById('sound')?.textContent").catch(() => ""))));
  await iso("window.__MT.stopAll(), 1");
  ok("clicking stops: the tab plays again", await waitFor(async () => (await isMuted()) === false, 3000) === true, await muted());
  await ext(`chrome.storage.local.set({ "mtcfg:sound": "on" })`);
} catch (e) { out.push("FAIL  harness crashed: " + e.stack); }
const fails = out.filter(l => l.startsWith("FAIL")).length;
console.log((fails ? `${out.length - fails} passed, ${fails} FAILED` : `ALL PASS (${out.length})`) + "\n" + out.join("\n"));
process.exit(fails ? 1 : 0);
