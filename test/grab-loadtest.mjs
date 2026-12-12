// Pocket Sand — load test for Unlock and Grab (Pocket Sand 0.7.0), on the REAL
// unpacked extension in headless Chromium, against two local origins: the
// page's, and an image server that allows CORS for only one candidate.
//
//   node test/grab-loadtest.mjs          (CHROME=/path/to/chromium to override)
//
// The page does what hostile pages do: cancels right-click and copy, turns
// off selection, and lays a transparent cover over a photo. Checked: Unlock
// on, through a reload, and off again; Grab finds the photo under the cover,
// a CSS background and a canvas. Grab ignores synthetic button clicks, honors
// the browser's CORS boundary and saves readable images and canvases.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { chromePath } from "./find-chrome.mjs";

const B = chromePath();
const EXT = join(dirname(fileURLToPath(import.meta.url)), "..", "pocket-sand");
const S = mkdtempSync(join(tmpdir(), "mt-grab-"));
const downloads = join(S, "downloads");
mkdirSync(downloads);

// A PNG by hand, so the downloaded bytes can be compared with its source.
function png(w, h, px) {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xFFFFFFFF; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b] = px(x, y); const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const PHOTO = png(200, 120, (x) => x < 100 ? [255, 0, 0] : [0, 0, 255]);
const BG = png(40, 40, () => [0, 160, 0]);

const listen = (handler) => new Promise(r => { const s = createServer(handler); s.listen(0, "127.0.0.1", () => r(s)); });
let imageRequests = 0;
function linkPage(res) {
  res.writeHead(200, { "content-type": "text/html" });
  res.end(`<a style="position:fixed;inset:0">link</a><script>
    document.querySelector("a").href = new URLSearchParams(location.search).get("href");
    document.oncontextmenu = e => e.preventDefault();
  </script>`);
}
const imgSrv = await listen((req, res) => {
  if (req.url.startsWith("/link?")) return linkPage(res);
  imageRequests++;
  const path = new URL(req.url, "http://localhost").pathname;
  if (path === "/cors-photo.png") {
    res.writeHead(200, { "content-type": "image/png", "access-control-allow-origin": "*", "cache-control": "no-store" });
    return res.end(PHOTO);
  }
  if (path === "/photo.png") { res.writeHead(200, { "content-type": "image/png" }); return res.end(PHOTO); }
  if (path === "/bg.png") { res.writeHead(200, { "content-type": "image/png" }); return res.end(BG); }
  res.writeHead(404); res.end();
});
const IMG = `http://127.0.0.1:${imgSrv.address().port}`;
const PAGE_HTML = `<!DOCTYPE html><html><body style="margin:0;user-select:none;-webkit-user-select:none">
<img id="photo" src="${IMG}/photo.png" width="200" height="120" style="position:absolute;left:20px;top:20px">
<div id="cover" style="position:absolute;left:20px;top:20px;width:200px;height:120px;z-index:5"></div>
<div id="bg" style="position:absolute;left:300px;top:20px;width:80px;height:80px;background:url(${IMG}/bg.png)"></div>
<canvas id="cv" width="60" height="40" style="position:absolute;left:20px;top:200px"></canvas>
<p id="txt" style="position:absolute;left:20px;top:300px">Select me if you can.</p>
<div id="viewer" style="position:absolute;left:420px;top:20px;width:160px;height:100px;overflow:hidden">
  <img id="ghost" crossorigin="anonymous" src="${IMG}/cors-photo.png" style="pointer-events:none;width:200px;height:120px"></div>
<div id="pebg" style="position:absolute;left:420px;top:150px;width:80px;height:80px;pointer-events:none;background:url(${IMG}/bg.png?pe)"></div>
<script>
  window.copyBlocked = 0;
  document.addEventListener("contextmenu", e => e.preventDefault());
  document.addEventListener("copy", e => { e.preventDefault(); window.copyBlocked++; });
  const g = document.getElementById("cv").getContext("2d"); g.fillStyle = "#ff00ff"; g.fillRect(0, 0, 60, 40);
</script></body></html>`;
const pageSrv = await listen((req, res) => {
  if (req.url.startsWith("/link?")) return linkPage(res);
  res.writeHead(200, { "content-type": "text/html" }); res.end(PAGE_HTML); });
const SITE = `http://127.0.0.1:${pageSrv.address().port}`;

const PORT = 9300 + Math.floor(Math.random() * 90);
const chrome = spawn(B, ["--headless=new", "--no-sandbox", `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${S}/prof`, `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`,
  "--window-size=1000,700", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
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
const val = r => r && r.result && r.result.result ? r.result.result.value : undefined;

try {
  // The worker: ask each background.js for its manifest name (Chrome for Testing ships its own).
  let sw = null;
  for (let i = 0; i < 120 && !sw; i++) {
    try { for (const t of (await J("/json/list")).filter(t => t.type === "service_worker" && /\/background\.js$/.test(t.url))) {
      const c = conn(t.webSocketDebuggerUrl); await c.ready;
      const n = val(await c.send("Runtime.evaluate", { expression: "chrome.runtime.getManifest().name", returnByValue: true }));
      c.close(); if (n === "Pocket Sand — Browser utilities") { sw = t; break; } } } catch {}
    if (!sw) await sleep(250);
  }
  ok("service worker started", !!sw);
  const W = conn(sw.webSocketDebuggerUrl); await W.ready;
  const ev = async (expr) => val(await W.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }));
  ok("Grab's worker opens the card without a privileged fetch handler", (await ev("[typeof grabAt, typeof grabFetch].join()")) === "function,undefined");
  const unlockSites = (list) => ev(`chrome.storage.local.set({ "unlock:sites": ${JSON.stringify(list)} })`);

  // Open the page now that the extension is up, so content scripts are registered.
  const tab = await J(`/json/new?${SITE}/`, { method: "PUT" });
  const P = conn(tab.webSocketDebuggerUrl); await P.ready;
  await P.send("Runtime.enable"); await P.send("Page.enable");
  const downloadSetup = await P.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  if (downloadSetup.error) throw new Error(downloadSetup.error.message);
  const isoNow = async () => {
    for (let i = 0; i < 120; i++) {
      const ctx = P.events.filter(e => e.method === "Runtime.executionContextCreated").map(e => e.params.context)
        .filter(c => c.auxData && c.auxData.type === "isolated" && c.auxData.isDefault === false).pop();
      if (ctx) { const r = val(await P.send("Runtime.evaluate", { expression: "!!(window.__MTU && window.__MT)", contextId: ctx.id, returnByValue: true }));
                 if (r) return ctx; }
      await sleep(125);
    }
    return null;
  };
  let iso = await isoNow();
  ok("Unlock's content script runs on the page", !!iso);
  const inIso = async (expr) => val(await P.send("Runtime.evaluate", { expression: expr, contextId: iso.id, awaitPromise: true, returnByValue: true }));
  const inPage = async (expr) => val(await P.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }));
  const tabId = await ev(`chrome.tabs.query({}).then(t => t.find(x => (x.url || x.pendingUrl || "").startsWith("${SITE}")).id)`);
  await ev(`chrome.tabs.update(${tabId}, { active: true })`);
  ok("frames name the site as the page's origin", (await inIso("window.__MTU.site")) === SITE, await inIso("window.__MTU.site"));

  const rightClick = (x, y) => inPage(`(() => { const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: ${x}, clientY: ${y} });
      document.elementFromPoint(${x}, ${y}).dispatchEvent(e); return e.defaultPrevented; })()`);
  const copy = () => inPage(`(() => { const e = new Event("copy", { bubbles: true, cancelable: true }); document.getElementById("txt").dispatchEvent(e); return window.copyBlocked; })()`);

  ok("locked: the page cancels right-click", (await rightClick(70, 60)) === true);
  ok("locked: the page's copy handler runs", (await copy()) === 1);
  // CDP cannot select a native menu. Right-click a real link, verify focus,
  // then invoke the worker handler with the clicked frame's ID. Each paste
  // must return a different value so a stale clipboard cannot pass.
  for (const [label, origin] of [["cross-origin", IMG], ["same-origin", SITE], ["top", null]]) {
    const expected = "https://example.org/" + label + "?a=%2f&a=+";
    const href = expected + "&utm_source=test";
    const src = origin && origin + "/link?href=" + encodeURIComponent(href);
    await inPage(`(async () => {
      const el = document.createElement(${src ? '"iframe"' : '"a"'});
      el.id = "link-test";
      el.style.cssText = "position:fixed;inset:0;width:200px;height:100px;border:none;z-index:9999";
      const loaded = new Promise(resolve => el.onload = () => resolve(true));
      if (${!!src}) el.src = ${JSON.stringify(src)};
      else { el.href = ${JSON.stringify(href)}; el.textContent = "link"; }
      document.body.append(el);
      return ${!!src} ? loaded : true;
    })()`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await P.send("Input.dispatchMouseEvent", {type, x:20, y:20, button:"right", clickCount:1});
    }
    const frames = await ev(`chrome.scripting.executeScript({
      target:{tabId:${tabId}, allFrames:true},
      func:() => [location.href, document.hasFocus(), document.activeElement.tagName]
    })`);
    const frame = frames.find(f => src ? f.result[0] === src : f.frameId === 0);
    ok(label + " link document has focus", frame?.result[1] && (!src || await inPage("document.activeElement.id === 'link-test'")), JSON.stringify(frames));
    const info = {menuItemId:"mt-cleanlink", linkUrl:href, frameId:frame.frameId};
    const copied = await ev(`copyCleanLink(${JSON.stringify(info)}, {id:${tabId}})`);
    ok(label + " Clean link writes the clipboard", copied === true);
    await inPage("document.getElementById('link-test').remove(); document.body.appendChild(document.createElement('textarea')).focus()");
    await P.send("Input.dispatchKeyEvent", {type:"rawKeyDown", key:"v", code:"KeyV", windowsVirtualKeyCode:86, modifiers:2, commands:["Paste"]});
    await P.send("Input.dispatchKeyEvent", {type:"keyUp", key:"v", code:"KeyV", windowsVirtualKeyCode:86});
    const pasted = await inPage("document.querySelector('textarea').value");
    ok(label + " Clean link preserves the exact surviving fields", pasted === expected, pasted);
    await inPage("document.querySelector('textarea').remove()");
  }

  await unlockSites([SITE]); await sleep(300);
  ok("switching it on shows the notice", (await inPage("!!document.getElementById('pocket-sand-unlock-note')")) === true);
  ok("unlocked: right-click is no longer cancelled", (await rightClick(70, 60)) === false);
  ok("unlocked: the page's copy handler never sees the copy", (await copy()) === 1);
  ok("unlocked: text is selectable again", (await inPage(`getComputedStyle(document.getElementById("txt")).userSelect`)) === "text");
  ok("AutoClicker still hears right-clicks while unlocked", (await inIso("typeof window.__MT_CTX_FEED")) === "function");

  const seen = P.events.length; await P.send("Page.reload"); await sleep(300);
  P.events.splice(0, seen); iso = await isoNow();
  let stuck = false;
  for (let i = 0; i < 40 && !stuck; i++) { stuck = await inIso("window.__MTU.on"); if (!stuck) await sleep(100); }
  ok("Unlock stays on for this site through a reload", stuck === true);
  ok("a remembered site loads quietly: no notice on every page", (await inPage("!!document.getElementById('pocket-sand-unlock-note')")) === false);
  ok("the site is remembered in storage.local", JSON.stringify(await ev(`chrome.storage.local.get("unlock:sites").then(v => v["unlock:sites"])`)) === JSON.stringify([SITE]));
  ok("and still works after it", (await rightClick(70, 60)) === false);

  // Use browser input for Grab, so both the menu point and the button click are trusted.
  const pointerClick = async (x, y, button) => {
    await P.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount: 1 });
    await P.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount: 1 });
  };
  const grabPoint = (x, y) => pointerClick(x, y, "right");
  const saveSelector = "document.getElementById('pocket-sand-grab-root').shadowRoot.querySelector('button.b')";
  const save = async () => {
    const [x, y] = await inPage(`(() => { const r = ${saveSelector}.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    await pointerClick(x, y, "left");
  };
  const waitFor = async (check) => {
    for (let i = 0; i < 40; i++) {
      const value = await check();
      if (value) return value;
      await sleep(125);
    }
    return null;
  };
  const file = (name) => join(downloads, name);

  // Grab: right-click over the covered photo, then the menu item's own path.
  await grabPoint(70, 60);
  const n = await ev(`grabAt(${tabId}, 0)`);
  const found = await inIso("JSON.stringify(window.__MTG.lastFound)");
  ok("Grab finds the photo under the transparent cover", n >= 1 && /photo\.png/.test(found) && /"under":1/.test(found), found);
  ok("the card is on the page", (await inPage("!!document.getElementById('pocket-sand-grab-root')")) === true);
  const count = imageRequests;
  await inPage(`${saveSelector}.click()`);
  ok("a synthetic click does not save or request an image",
    !(await inPage(`${saveSelector}.closest(".row").querySelector(".msg").textContent`)) && imageRequests === count);
  const openSelector = "document.getElementById('pocket-sand-grab-root').shadowRoot.querySelector('a.b')";
  ok("Open is a normal browser link", (await inPage(`${openSelector}.target`)) === "_blank");
  ok("the card offers no tab capture", !(await inPage("document.getElementById('pocket-sand-grab-root').shadowRoot.textContent.includes('Save as shown')")));
  await save();
  const blocked = await waitFor(() => inPage(`${saveSelector}.closest(".row").querySelector(".msg.bad")?.textContent`));
  ok("a web image without CORS cannot be read across origins", !!blocked && !existsSync(file("photo.png")), blocked);
  await inIso("window.__MTG.close()");

  await grabPoint(340, 60); await ev(`grabAt(${tabId}, 0)`);
  const bgf = await inIso("JSON.stringify(window.__MTG.lastFound)");
  ok("Grab finds a CSS background image", /"kind":"background image"/.test(bgf) && /bg\.png/.test(bgf), bgf);
  await inIso("window.__MTG.close()");
  await grabPoint(40, 215); await ev(`grabAt(${tabId}, 0)`);
  await save();
  const canvas = file("image-127.0.0.1.png");
  ok("Grab saves a canvas as PNG", await waitFor(() => existsSync(canvas) && readFileSync(canvas).subarray(0, 8).equals(PHOTO.subarray(0, 8))));
  await inIso("window.__MTG.close()");

  // Images with pointer-events: none are absent from elementsFromPoint.
  await grabPoint(480, 60); await ev(`grabAt(${tabId}, 0)`);
  const ghost = await inIso("window.__MTG.lastFound[0]");
  ok("Grab finds the CORS-enabled image that ignores the mouse",
    ghost?.url === `${IMG}/cors-photo.png` && ghost.hidden && ghost.w === 200, JSON.stringify(ghost));
  await save();
  const corsDownload = file("cors-photo.png");
  const saved = await waitFor(() => existsSync(corsDownload) && readFileSync(corsDownload).equals(PHOTO));
  const saveStatus = await inPage(`${saveSelector}.closest(".row").querySelector(".msg").textContent`);
  ok("a CORS-enabled file downloads byte for byte", saved,
    `card: ${saveStatus || "(empty)"}; downloads: ${readdirSync(downloads).join(", ") || "(none)"}`);
  await inIso("window.__MTG.close()");
  await grabPoint(450, 180); await ev(`grabAt(${tabId}, 0)`);
  const pb = await inIso("JSON.stringify(window.__MTG.lastFound)");
  ok("and a background image that ignores the mouse", /bg\.png\?pe/.test(pb), pb);
  await inIso("window.__MTG.close()");
  await grabPoint(700, 400); await ev(`grabAt(${tabId}, 0)`);
  ok("and still finds nothing on bare page", (await inIso("window.__MTG.lastFound.length")) === 0);
  await inIso("window.__MTG.close()");

  // Per site, every tab: a second tab of the same site opens unlocked.
  const tab2 = await J(`/json/new?${SITE}/second`, { method: "PUT" });
  const P2 = conn(tab2.webSocketDebuggerUrl); await P2.ready; await P2.send("Runtime.enable");
  let on2 = false;
  for (let i = 0; i < 80 && !on2; i++) {
    for (const c of P2.events.filter(e => e.method === "Runtime.executionContextCreated").map(e => e.params.context)
                     .filter(c => c.auxData && c.auxData.type === "isolated")) {
      if (val(await P2.send("Runtime.evaluate", { expression: "!!(window.__MTU && window.__MTU.on)", contextId: c.id, returnByValue: true }))) on2 = true;
    }
    if (!on2) await sleep(125);
  }
  ok("a second tab of the same site opens unlocked", on2);
  P2.close(); await J(`/json/close/${tab2.id}`).catch(() => {});

  // Forgetting it on the options page locks the open page at once.
  const ext = sw.url.split("/")[2];
  const op = await J(`/json/new?chrome-extension://${ext}/options.html`, { method: "PUT" });
  const O = conn(op.webSocketDebuggerUrl); await O.ready; await O.send("Runtime.enable");
  let listed = "";
  for (let i = 0; i < 40 && !listed.includes(SITE); i++) { listed = val(await O.send("Runtime.evaluate", { expression: "document.getElementById('unlocked').textContent", returnByValue: true })) || ""; if (!listed.includes(SITE)) await sleep(125); }
  ok("the options page lists the unlocked site", listed.includes(SITE), listed);
  await O.send("Runtime.evaluate", { expression: "document.querySelector('#unlocked button').click()" }); await sleep(400);
  O.close();
  ok("forgotten there: the open page cancels right-click again", (await rightClick(70, 60)) === true);
  ok("and its selection rule is back", (await inPage(`getComputedStyle(document.getElementById("txt")).userSelect`)) === "none");
  W.close(); P.close();
} catch (e) { out.push("FAIL  harness crashed: " + e.stack); }
chrome.kill(); imgSrv.close(); pageSrv.close();
const fails = out.filter(l => l.startsWith("FAIL")).length;
process.exitCode = fails ? 1 : 0;
console.log((fails ? `${out.length - fails} passed, ${fails} FAILED` : `ALL PASS (${out.length})`) + "\n" + out.join("\n"));
