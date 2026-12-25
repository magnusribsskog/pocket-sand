// Pocket Sand — real-Chromium concurrent sync, lifecycle & fault-injection loadtest.
//
// Runs the unpacked MV3 extension in headless Chromium against a local HTTP server
// and tests:
//   1. Sophie's Case 1: two tabs load lifetime=10 (legacy no-uid AND uid records),
//      both click and flush with onChanged delivery held until both writes commit -> 12.
//   2. Sophie's Case 2: Tab A deletes X while Tab B still holds [X, Y]; Tab B flushes
//      a click on Y (and X) before notification arrives -> X stays deleted, Y=11.
//   3. Delete X vs concurrent heal/trust update on X and Y (delivery held) -> X stays
//      deleted, Y's heal persists.
//   4. Delete X vs concurrent nav-trap on pagehide with the service worker ASLEEP
//      (delivery held) -> SW wakes on mtn:* write, X stays deleted, Y is trapped.
//   5. Multi-surface concurrency: Tab 1 (top frame + same-URL iframe), Tab 2, Popup,
//      and Settings open together; Settings removes X while frames click Y -> X stays
//      deleted, every click on Y is counted once.
//   6. ID reuse: old #1 clicks (unfolded), deleted, fresh tab creates new #1 -> 0 clicks.
//   7. Last write on the way out with SW ASLEEP: reload, tab close, and Browser.close
//      -> reopen browser (unclosed mtn:* folded on startup).
//   8. Failed writes (clean rejection AND ambiguous failure where write landed before
//      throwing) on both click flush and MT_MUTATE -> neither lost nor counted twice.
//   9. Interrupted fold (crash between atomic set and GC remove, plus torn mtn retry)
//      -> never double-counts.
//
//   CHROME=/path/to/chromium node test/concurrent-sync-loadtest.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromePath } from "./find-chrome.mjs";

const B = chromePath();
const EXT = join(dirname(fileURLToPath(import.meta.url)), "..", "extension");
const S = mkdtempSync(join(tmpdir(), "mt-csync-"));
const PROF = join(S, "prof");

const srv = await new Promise(resolve => {
  const s = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (req.url === "/page" || req.url === "/trap" || req.url === "/heal" || req.url === "/frame-child") {
      return res.end(`<!DOCTYPE html><html lang="en"><body>
        <button id="btn-x">Click X</button>
        <button id="btn-y">Click Y</button>
        <a id="away" href="/elsewhere" style="display:inline-block;padding:16px">Go Away</a>
        <script>
          window.cx = 0; window.cy = 0;
          document.getElementById("btn-x").onclick = () => window.cx++;
          document.getElementById("btn-y").onclick = () => window.cy++;
        </script></body></html>`);
    }
    if (req.url === "/host") {
      return res.end(`<!DOCTYPE html><html lang="en"><body>
        <button id="btn-x">Click X</button>
        <button id="btn-y">Click Y</button>
        <iframe id="child" src="/frame-child" style="width:400px;height:200px"></iframe>
        <script>
          window.cx = 0; window.cy = 0;
          document.getElementById("btn-x").onclick = () => window.cx++;
          document.getElementById("btn-y").onclick = () => window.cy++;
        </script></body></html>`);
    }
    res.end(`<!DOCTYPE html><html><body><h1>${req.url}</h1></body></html>`);
  });
  s.listen(0, "127.0.0.1", () => resolve(s));
});
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;

const sleep = ms => new Promise(r => setTimeout(r, ms));
let cid = 0;
function conn(ws) {
  const w = new WebSocket(ws), pend = new Map(), events = [];
  let closed = false, readyRes, readyRej;
  const ready = new Promise((r, j) => { readyRes = r; readyRej = j; });
  const failAll = (why) => {
    if (closed) return;
    closed = true;
    readyRej(new Error(why));
    for (const { rej } of pend.values()) rej(new Error(why));
    pend.clear();
  };
  w.onopen = () => readyRes();
  w.onclose = () => failAll("ws closed");
  w.onerror = () => failAll("ws error");
  w.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id).res(m); pend.delete(m.id); }
    else events.push(m);
  };
  return {
    ready, events,
    send: (method, params = {}) => closed ? Promise.reject(new Error("ws closed")) : new Promise((res, rej) => {
      const i = ++cid; pend.set(i, { res, rej });
      w.send(JSON.stringify({ id: i, method, params }));
    }),
    close: () => { try { w.close(); } catch {} }
  };
}
async function waitFor(f, ms = 10000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    try { const v = await f(); if (v) return v; } catch {}
    await sleep(100);
  }
  return null;
}

const out = [];
const ok = (n, c, d = "") => out.push(`${c ? "PASS" : "FAIL"}  ${n}${c ? "" : "  — " + d}`);

async function launchBrowser(port) {
  const proc = spawn(B, [
    "--headless=new", "--no-sandbox", `--remote-debugging-port=${port}`,
    `--user-data-dir=${PROF}`, `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`,
    "--window-size=1200,800", "about:blank"
  ], { stdio: ["ignore", "ignore", "ignore"] });
  const J = async (p, init) => (await fetch(`http://127.0.0.1:${port}` + p, init)).json();
  let extId = null;
  const findSW = async () => {
    const list = await J("/json/list");
    if (extId) return list.find(x => x.type === "service_worker" && x.url === `chrome-extension://${extId}/background.js`) || null;
    for (const t of list.filter(x => x.type === "service_worker" && /\/background\.js$/.test(x.url))) {
      const c = conn(t.webSocketDebuggerUrl);
      try {
        await c.ready;
        const r = (await c.send("Runtime.evaluate", { expression: "chrome.runtime.getManifest().short_name", returnByValue: true })).result;
        if (r?.result?.value === "Pocket Sand") return t;
      } catch {} finally { c.close(); }
    }
    return null;
  };
  const up = await waitFor(findSW, 30000);
  if (!up) {
    let list = []; try { list = await J("/json/list"); } catch (e) { list = String(e); }
    try { proc.kill(); } catch {}
    throw new Error("Pocket Sand service worker did not start: " + JSON.stringify(list));
  }
  extId = up.url.split("/")[2];

  const evalExtPage = async (expr) => {
    const p = await J(`/json/new?chrome-extension://${extId}/options.html`, { method: "PUT" });
    const P = conn(p.webSocketDebuggerUrl); await P.ready;
    await waitFor(async () => {
      const r = (await P.send("Runtime.evaluate", { expression: "typeof chrome !== 'undefined' && !!chrome.storage && !!chrome.storage.local", returnByValue: true })).result;
      return r?.result?.value === true;
    }, 6000);
    const r = (await P.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result;
    P.close(); await fetch(`http://127.0.0.1:${port}/json/close/${p.id}`);
    if (r?.exceptionDetails) throw new Error(expr + " -> " + JSON.stringify(r.exceptionDetails));
    return r?.result?.value;
  };

  const wev = async (expr) => {
    const sw = await waitFor(findSW, 8000);
    if (!sw) throw new Error("SW unavailable for wev");
    const W = conn(sw.webSocketDebuggerUrl); await W.ready;
    const r = (await W.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result;
    W.close();
    if (r?.exceptionDetails) throw new Error(expr + " -> " + JSON.stringify(r.exceptionDetails));
    return r?.result?.value;
  };

  const sleepSW = async () => {
    for (let i = 0; i < 5; i++) {
      const sw = await findSW();
      if (!sw) return true;
      await fetch(`http://127.0.0.1:${port}/json/close/${sw.id}`);
      if (await waitFor(async () => !(await findSW()), 2000)) return true;
    }
    return !(await findSW());
  };

  const openTab = async (url) => {
    const t = await J(`/json/new?${encodeURI(url)}`, { method: "PUT" });
    const C = conn(t.webSocketDebuggerUrl); await C.ready; await C.send("Page.enable"); await C.send("Runtime.enable");
    const ev = async (expr) => {
      const r = (await C.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result;
      if (r?.exceptionDetails) throw new Error(expr + " -> " + JSON.stringify(r.exceptionDetails));
      return r?.result?.value;
    };
    const findIso = (matchFrame = null) => waitFor(async () => {
      const cs = C.events.filter(e => e.method === "Runtime.executionContextCreated").map(e => e.params.context)
        .filter(c => c.auxData && c.auxData.type === "isolated" && c.auxData.isDefault === false);
      for (const c of cs.reverse()) {
        if (matchFrame && c.auxData.frameId !== matchFrame) continue;
        const r = await C.send("Runtime.evaluate", { expression: "!!window.__MT && window.__MT._storeState().state === 'ready'", contextId: c.id, returnByValue: true });
        if (r?.result?.result?.value === true) return c;
      }
      return null;
    }, 8000);
    const runIso = async (ctx, expr) => {
      const r = (await C.send("Runtime.evaluate", { expression: expr, contextId: ctx.id, awaitPromise: true, returnByValue: true })).result;
      if (r?.exceptionDetails) throw new Error(expr + " -> " + JSON.stringify(r.exceptionDetails));
      return r?.result?.value;
    };
    const close = async () => { C.close(); await fetch(`http://127.0.0.1:${port}/json/close/${t.id}`); };
    return { target: t, C, ev, findIso, runIso, close };
  };

  const closeBrowser = async () => {
    const ver = await J("/json/version");
    const BWS = conn(ver.webSocketDebuggerUrl); await BWS.ready;
    BWS.send("Browser.close").catch(() => {});
    await new Promise(r => proc.once("exit", r));
    BWS.close();
  };

  return { proc, port, J, extId, findSW, wev, evalExtPage, sleepSW, openTab, closeBrowser };
}

const fpOf = (id, text) => ({ tag: "BUTTON", id, css: "#" + id, text });
const rec = (id, btnId, text, extra = {}) => Object.assign({
  id, mode: "element", fp: fpOf(btnId, text), fp0: fpOf(btnId, text),
  x: 40, y: 40, intervalMs: 5000, jitterMs: 0, stopAfterMin: 0, autoStart: false, lifetime: 10
}, extra);

let curProc = null;
try {
  let port = 9450 + Math.floor(Math.random() * 60);
  let b = await launchBrowser(port); curProc = b.proc;

  // ── 1. Sophie's Case 1: two tabs load lifetime=10 (legacy record, NO uid), click & flush with delivery held ──
  const key1 = "mt:" + ORIGIN + "/page";
  await b.wev(`chrome.storage.local.clear()`);
  await b.wev(`chrome.storage.local.set({ ${JSON.stringify(key1)}: ${JSON.stringify([rec(1, "btn-x", "Click X", { lifetime: 10 })])} })`);
  const T1a = await b.openTab(ORIGIN + "/page"); const c1a = await T1a.findIso();
  const T1b = await b.openTab(ORIGIN + "/page"); const c1b = await T1b.findIso();
  await T1a.runIso(c1a, `window.__MT._holdSync(true)`);
  await T1b.runIso(c1b, `window.__MT._holdSync(true)`);
  await T1a.runIso(c1a, `(async () => { const c = window.__MT.clickers.get(1); window.__MT.start(c); window.__MT.stop(c, "one"); await window.__MT._flushClicks(); return true; })()`);
  await T1b.runIso(c1b, `(async () => { const c = window.__MT.clickers.get(1); window.__MT.start(c); window.__MT.stop(c, "one"); await window.__MT._flushClicks(); return true; })()`);
  const mtnCount1 = await b.wev(`chrome.storage.local.get(null).then(a => Object.keys(a).filter(k => k.startsWith("mtn:")).length)`);
  await T1a.runIso(c1a, `window.__MT._holdSync(false)`);
  await T1b.runIso(c1b, `window.__MT._holdSync(false)`);
  await sleep(150);
  const live1a = await T1a.runIso(c1a, `(() => { const c = window.__MT.clickers.get(1); return c.lifetime + c.count; })()`);
  const live1b = await T1b.runIso(c1b, `(() => { const c = window.__MT.clickers.get(1); return c.lifetime + c.count; })()`);
  await T1a.close(); await T1b.close();
  const folded1 = await waitFor(() => b.wev(`chrome.storage.local.get(null).then(a => !Object.keys(a).some(k => k.startsWith("mtn:")) ? a[${JSON.stringify(key1)}]?.[0]?.lifetime : null)`), 5000);
  const R1 = await b.openTab(ORIGIN + "/page"); const cr1 = await R1.findIso();
  const reload1 = await R1.runIso(cr1, `(() => { const c = window.__MT.clickers.get(1); return c.lifetime + c.count; })()`);
  await R1.close();
  ok("Sophie Case 1 (real Chrome, legacy record, delivery held until both writes commit): 10 + 1 + 1 = 12",
     mtnCount1 === 2 && live1a === 12 && live1b === 12 && folded1 === 12 && reload1 === 12,
     `mtn=${mtnCount1}, liveA=${live1a}, liveB=${live1b}, folded=${folded1}, reload=${reload1}`);

  // ── 2. Sophie's Case 2: A deletes X while B holds [X, Y]; B flushes clicks on Y (and X) with delivery held ──
  await b.wev(`chrome.storage.local.clear()`);
  await b.wev(`chrome.storage.local.set({ ${JSON.stringify(key1)}: ${JSON.stringify([
    rec(1, "btn-x", "Click X", { uid: "u_x2", lifetime: 10 }),
    rec(2, "btn-y", "Click Y", { uid: "u_y2", lifetime: 10 })
  ])} })`);
  const T2a = await b.openTab(ORIGIN + "/page"); const c2a = await T2a.findIso();
  const T2b = await b.openTab(ORIGIN + "/page"); const c2b = await T2b.findIso();
  await T2b.runIso(c2b, `window.__MT._holdSync(true)`);
  await T2a.runIso(c2a, `(async () => { window.__MT.removeClicker(window.__MT.clickers.get(1)); await window.__MT._flushAll(); return true; })()`);
  const bHadBoth2 = await T2b.runIso(c2b, `window.__MT.clickers.size === 2`);
  await T2b.runIso(c2b, `(async () => {
    const cx = window.__MT.clickers.get(1), cy = window.__MT.clickers.get(2);
    window.__MT.start(cx); window.__MT.stop(cx, "one");
    window.__MT.start(cy); window.__MT.stop(cy, "one");
    await window.__MT._flushClicks();
    return true;
  })()`);
  const storedBeforeRelease2 = await b.wev(`chrome.storage.local.get(${JSON.stringify(key1)}).then(g => (g[${JSON.stringify(key1)}] || []).map(r => r.id).join(","))`);
  await T2b.runIso(c2b, `window.__MT._holdSync(false)`);
  await sleep(150);
  const bLiveAfter2 = await T2b.runIso(c2b, `[...window.__MT.clickers.values()].map(c => ({ id: c.id, total: c.lifetime + c.count }))`);
  await T2a.close(); await T2b.close();
  const storedAfter2 = await waitFor(() => b.wev(`chrome.storage.local.get(null).then(a => !Object.keys(a).some(k => k.startsWith("mtn:")) ? a[${JSON.stringify(key1)}] : null)`), 5000);
  ok("Sophie Case 2 (real Chrome, delivery held): A deletes X while B clicks Y & X -> X stays deleted, Y=11",
     bHadBoth2 && storedBeforeRelease2 === "2" && bLiveAfter2?.length === 1 && bLiveAfter2[0].id === 2 &&
     bLiveAfter2[0].total === 11 && storedAfter2?.length === 1 && storedAfter2[0].id === 2 && storedAfter2[0].lifetime === 11,
     `hadBoth=${bHadBoth2}, beforeRel=[${storedBeforeRelease2}], bLive=${JSON.stringify(bLiveAfter2)}, after=${JSON.stringify(storedAfter2?.map(r => ({ id: r.id, life: r.lifetime })))}`);

  // ── 3. Delete X vs concurrent heal/trust on X & Y (delivery held) ──
  const keyHeal = "mt:" + ORIGIN + "/heal";
  await b.wev(`chrome.storage.local.clear()`);
  await b.wev(`chrome.storage.local.set({ ${JSON.stringify(keyHeal)}: ${JSON.stringify([
    rec(1, "btn-x", "Click X", { uid: "u_hx" }),
    rec(2, "btn-y", "Click Y", { uid: "u_hy" })
  ])} })`);
  const T3a = await b.openTab(ORIGIN + "/heal"); const c3a = await T3a.findIso();
  const T3b = await b.openTab(ORIGIN + "/heal"); const c3b = await T3b.findIso();
  await T3b.runIso(c3b, `window.__MT._holdSync(true)`);
  await T3a.runIso(c3a, `(async () => { window.__MT.removeClicker(window.__MT.clickers.get(1)); await window.__MT._flushAll(); return true; })()`);
  // Mutate both buttons in T3b so both X and Y heal when started
  await T3b.ev(`(() => {
    for (const id of ["btn-x", "btn-y"]) {
      const el = document.getElementById(id), n = el.cloneNode(true);
      n.id = id + "-rebuilt"; el.replaceWith(n);
    }
  })()`);
  await T3b.runIso(c3b, `(async () => {
    for (const c of window.__MT.clickers.values()) { window.__MT.start(c); window.__MT.stop(c, "healed"); }
    await window.__MT._flushAll();
    return true;
  })()`);
  await T3b.runIso(c3b, `window.__MT._holdSync(false)`);
  await T3a.close(); await T3b.close();
  const stored3 = await waitFor(() => b.wev(`chrome.storage.local.get(null).then(a => !Object.keys(a).some(k => k.startsWith("mtn:")) ? a[${JSON.stringify(keyHeal)}] : null)`), 5000);
  ok("Delete X vs concurrent heal/trust on X and Y (delivery held) -> X stays deleted, Y's heal persists",
     stored3?.length === 1 && stored3[0].id === 2 && stored3[0].heals >= 1 && /btn-y-rebuilt/.test(stored3[0].fp?.css || ""),
     JSON.stringify(stored3?.map(r => ({ id: r.id, heals: r.heals, css: r.fp?.css }))));

  // ── 4. Delete X vs concurrent trap on pagehide with SERVICE WORKER ASLEEP (delivery held) ──
  const keyTrap = "mt:" + ORIGIN + "/trap";
  const awayFp = { tag: "A", id: "away", css: "#away", text: "Go Away" };
  await b.wev(`chrome.storage.local.clear()`);
  await b.wev(`chrome.storage.local.set({ ${JSON.stringify(keyTrap)}: ${JSON.stringify([
    rec(1, "btn-x", "Click X", { uid: "u_tx", autoStart: true }),
    { id: 2, uid: "u_ty", mode: "element", fp: awayFp, fp0: awayFp, x: 40, y: 80, intervalMs: 2000, jitterMs: 0, stopAfterMin: 0, autoStart: true, navGuard: false, lifetime: 0 }
  ])} })`);
  const T4a = await b.openTab(ORIGIN + "/trap"); const c4a = await T4a.findIso();
  const T4b = await b.openTab(ORIGIN + "/trap"); const c4b = await T4b.findIso();
  await T4b.runIso(c4b, `window.__MT._holdSync(true)`);
  await T4a.runIso(c4a, `(async () => { window.__MT.removeClicker(window.__MT.clickers.get(1)); await window.__MT._flushAll(); return true; })()`);
  const swSlept4 = await b.sleepSW();
  // T4b still has [X, Y]; Y clicks #away and navigates -> pagehide writes mtn:* while SW is ASLEEP!
  await T4b.runIso(c4b, `(() => { const cy = window.__MT.clickers.get(2); window.__MT.start(cy); return true; })()`);
  await waitFor(() => T4b.ev(`location.pathname === "/elsewhere"`), 6000);
  await T4a.close(); await T4b.close();
  const stored4 = await waitFor(() => b.wev(`chrome.storage.local.get(null).then(a => !Object.keys(a).some(k => k.startsWith("mtn:")) ? a[${JSON.stringify(keyTrap)}] : null)`), 6000);
  ok("Delete X vs concurrent trap on pagehide with SW ASLEEP (delivery held) -> SW wakes, X stays deleted, Y trapped",
     swSlept4 && stored4?.length === 1 && stored4[0].id === 2 && stored4[0].trapped === true && stored4[0].lifetime === 1,
     `slept=${swSlept4}, stored=${JSON.stringify(stored4?.map(r => ({ id: r.id, trapped: r.trapped, life: r.lifetime })))}`);

  // ── 5. Multi-surface: Top frame + same-URL iframe + Tab 2 + Popup + Settings open together ──
  const keyFrame = "mt:" + ORIGIN + "/frame-child";
  await b.wev(`chrome.storage.local.clear()`);
  await b.wev(`chrome.storage.local.set({ ${JSON.stringify(keyFrame)}: ${JSON.stringify([
    rec(1, "btn-x", "Click X", { uid: "u_fx", lifetime: 5 }),
    rec(2, "btn-y", "Click Y", { uid: "u_fy", lifetime: 5 })
  ])} })`);
  const HOST = await b.openTab(ORIGIN + "/host");
  const childCtx = await waitFor(async () => {
    const cs = HOST.C.events.filter(e => e.method === "Runtime.executionContextCreated").map(e => e.params.context)
      .filter(c => c.auxData && c.auxData.type === "isolated" && c.auxData.isDefault === false);
    for (const c of cs.reverse()) {
      const r = await HOST.C.send("Runtime.evaluate", { expression: "location.pathname === '/frame-child' && !!window.__MT && window.__MT._storeState().state === 'ready'", contextId: c.id, returnByValue: true });
      if (r?.result?.result?.value === true) return c;
    }
    return null;
  }, 8000);
  const T5b = await b.openTab(ORIGIN + "/frame-child"); const c5b = await T5b.findIso();
  const POP5 = await b.openTab(`chrome-extension://${b.extId}/popup.html`);
  const OPT5 = await b.openTab(`chrome-extension://${b.extId}/options.html`);
  await waitFor(() => OPT5.ev(`document.querySelectorAll("#pages .crow button.danger").length === 2`), 6000);
  await HOST.runIso(childCtx, `window.__MT._holdSync(true)`);
  await T5b.runIso(c5b, `window.__MT._holdSync(true)`);
  // Settings removes X while both the iframe and Tab 2 hold [X, Y] and click Y twice each
  await OPT5.ev(`document.querySelectorAll("#pages .crow button.danger")[0].click()`);
  await waitFor(() => b.wev(`chrome.storage.local.get(${JSON.stringify(keyFrame)}).then(g => g[${JSON.stringify(keyFrame)}]?.length === 1)`), 5000);
  await HOST.runIso(childCtx, `(async () => { const c = window.__MT.clickers.get(2); for (let i=0;i<2;i++){window.__MT.start(c); window.__MT.stop(c,"o");} await window.__MT._flushClicks(); })()`);
  await T5b.runIso(c5b, `(async () => { const c = window.__MT.clickers.get(2); for (let i=0;i<3;i++){window.__MT.start(c); window.__MT.stop(c,"o");} await window.__MT._flushClicks(); })()`);
  await HOST.runIso(childCtx, `window.__MT._holdSync(false)`);
  await T5b.runIso(c5b, `window.__MT._holdSync(false)`);
  await HOST.close(); await T5b.close(); await POP5.close(); await OPT5.close();
  // Top-frame T5b closes via pagehide and folds immediately (+3 -> 8); Chrome skips
  // subframe pagehide on host tab close, so the iframe's unclosed mtn (+2) stays
  // live in storage until next browser start while readers already show 5+2+3=10.
  const stored5 = await waitFor(() => b.wev(`chrome.storage.local.get(null).then(a => {
    const hasClosed = Object.entries(a).some(([k, v]) => k.startsWith("mtn:") && (v === null || v?.closed));
    const list = a[${JSON.stringify(keyFrame)}];
    return !hasClosed && list?.length === 1 && list[0].lifetime >= 8 ? list : null;
  })`), 6000);
  const R5 = await b.openTab(ORIGIN + "/frame-child"); const cr5 = await R5.findIso();
  const live5 = await R5.runIso(cr5, `[...window.__MT.clickers.values()].map(c => ({ id: c.id, total: c.lifetime + c.count }))`);
  await R5.close();
  ok("Multi-surface (iframe + tab + popup + Settings): Settings deletes X while frames click Y -> X gone, reader sees Y=5+2+3=10",
     stored5?.length === 1 && stored5[0].id === 2 && live5?.length === 1 && live5[0].id === 2 && live5[0].total === 10,
     `stored=${JSON.stringify(stored5?.map(r => ({ id: r.id, life: r.lifetime })))}, live=${JSON.stringify(live5)}`);

  // ── 6. ID reuse: old #1 clicks (unfolded), deleted, fresh tab creates new #1 -> 0 clicks ──
  await b.wev(`chrome.storage.local.clear()`);
  await b.wev(`chrome.storage.local.set({ ${JSON.stringify(key1)}: ${JSON.stringify([rec(1, "btn-x", "Click X", { lifetime: 0 })])} })`);
  const T6a = await b.openTab(ORIGIN + "/page"); const c6a = await T6a.findIso();
  const T6b = await b.openTab(ORIGIN + "/page"); const c6b = await T6b.findIso();
  await T6a.runIso(c6a, `window.__MT._holdSync(true)`);
  await T6a.runIso(c6a, `(async () => { const c = window.__MT.clickers.get(1); for (let i=0;i<4;i++){window.__MT.start(c); window.__MT.stop(c,"o");} await window.__MT._flushClicks(); })()`);
  await T6b.runIso(c6b, `(async () => { window.__MT.removeClicker(window.__MT.clickers.get(1)); await window.__MT._flushAll(); })()`);
  const T6c = await b.openTab(ORIGIN + "/page"); const c6c = await T6c.findIso();
  const newId6 = await T6c.runIso(c6c, `(async () => { const el = document.getElementById("btn-y"); const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 40, y: 40, intervalMs: 5000, stopAfterMin: 0 }); await window.__MT._flushAll(); return c.id; })()`);
  await T6a.runIso(c6a, `window.__MT._holdSync(false)`);
  await T6a.close(); await T6b.close(); await T6c.close();
  const stored6 = await waitFor(() => b.wev(`chrome.storage.local.get(null).then(a => !Object.keys(a).some(k => k.startsWith("mtn:")) ? a[${JSON.stringify(key1)}] : null)`), 5000);
  ok("ID reuse (real Chrome): fresh clicker reusing id=1 does not inherit old #1's clicks",
     newId6 === 1 && stored6?.length === 1 && stored6[0].id === 1 && stored6[0].lifetime === 0,
     `newId=${newId6}, stored=${JSON.stringify(stored6?.map(r => ({ id: r.id, uid: r.uid, life: r.lifetime })))}`);

  // ── 7a & 7b. Last write on reload AND tab close with SERVICE WORKER ASLEEP ──
  await b.wev(`chrome.storage.local.clear()`);
  await b.wev(`chrome.storage.local.set({ ${JSON.stringify(key1)}: ${JSON.stringify([rec(1, "btn-x", "Click X", { uid: "u_slp", intervalMs: 60, lifetime: 20 })])} })`);
  const T7 = await b.openTab(ORIGIN + "/page"); let c7 = await T7.findIso();
  await T7.C.send("Page.bringToFront");
  // Click #1 flushes at once; clicks #2..N stay buffered inside the 30 s window.
  await T7.runIso(c7, `(() => { window.__MT.start(window.__MT.clickers.get(1)); return true; })()`);
  await waitFor(() => T7.runIso(c7, `window.__MT.clickers.get(1).count >= 3`), 3000);
  // Slow next tick to 60 s so clicker stays running with buffered unflushed clicks while SW sleeps.
  await T7.runIso(c7, `(() => { window.__MT.clickers.get(1).intervalMs = 60000; return true; })()`);
  await sleep(500); // let the 400 ms badge timer finish before sleeping SW
  const beforeReload7a = await T7.runIso(c7, `window.__MT.clickers.get(1).count`);
  const mtnBefore7a = await b.wev(`chrome.storage.local.get(null).then(a => Object.entries(a).find(([k]) => k.startsWith("mtn:"))?.[1]?.c?.u_slp ?? 0)`);
  const slept7a = await b.sleepSW();
  const stillAsleep7a = !(await b.findSW());
  T7.C.events.length = 0;
  await T7.C.send("Page.reload");
  c7 = await T7.findIso();
  const afterReload7a = await waitFor(() => b.wev(`chrome.storage.local.get(null).then(a => !Object.keys(a).some(k => k.startsWith("mtn:")) ? a[${JSON.stringify(key1)}]?.[0]?.lifetime : null)`), 6000);
  ok("Last write on reload arrives when SW was asleep (unflushed clicks inside 30 s window)",
     slept7a && stillAsleep7a && mtnBefore7a === 1 && beforeReload7a >= 3 && afterReload7a === 20 + beforeReload7a,
     `slept=${slept7a}, stillAsleep=${stillAsleep7a}, mtnBefore=${mtnBefore7a}, beforeCount=${beforeReload7a}, afterReload=${afterReload7a}`);

  // 7b. Close tab with SW asleep while clicks are buffered inside the 30 s window
  const base7b = afterReload7a;
  await T7.runIso(c7, `(() => { const c = window.__MT.clickers.get(1); c.intervalMs = 60; window.__MT.start(c); return true; })()`);
  await waitFor(() => T7.runIso(c7, `window.__MT.clickers.get(1).count >= 3`), 3000);
  await T7.runIso(c7, `(() => { window.__MT.clickers.get(1).intervalMs = 60000; return true; })()`);
  await sleep(500);
  const beforeClose7b = await T7.runIso(c7, `window.__MT.clickers.get(1).count`);
  const mtnBefore7b = await b.wev(`chrome.storage.local.get(null).then(a => Object.entries(a).find(([k]) => k.startsWith("mtn:"))?.[1]?.c?.u_slp ?? 0)`);
  const slept7b = await b.sleepSW();
  const stillAsleep7b = !(await b.findSW());
  await T7.close();
  const afterClose7b = await waitFor(() => b.wev(`chrome.storage.local.get(null).then(a => !Object.keys(a).some(k => k.startsWith("mtn:")) ? a[${JSON.stringify(key1)}]?.[0]?.lifetime : null)`), 6000);
  ok("Last write on tab close arrives when SW was asleep (unflushed clicks inside 30 s window)",
     slept7b && stillAsleep7b && mtnBefore7b === 1 && beforeClose7b >= 3 && afterClose7b === base7b + beforeClose7b,
     `slept=${slept7b}, stillAsleep=${stillAsleep7b}, mtnBefore=${mtnBefore7b}, base=${base7b}, beforeCount=${beforeClose7b}, afterClose=${afterClose7b}`);

  // Reset lifetime to a known number (25) for subsequent arithmetic tests
  await b.wev(`chrome.storage.local.set({ ${JSON.stringify(key1)}: ${JSON.stringify([rec(1, "btn-x", "Click X", { uid: "u_slp", lifetime: 25 })])} })`);

  // ── 8. Failed write (clean + ambiguous) on click flush AND MT_MUTATE in real Chrome ──
  const T8 = await b.openTab(ORIGIN + "/page"); const c8 = await T8.findIso();
  await T8.runIso(c8, `(async () => {
    const realSet = chrome.storage.local.set.bind(chrome.storage.local);
    let mode = "clean";
    chrome.storage.local.set = (obj) => {
      if (mode === "clean") return Promise.reject(new Error("quota exceeded"));
      if (mode === "ambig") return realSet(obj).then(() => Promise.reject(new Error("ambiguous after commit")));
      return realSet(obj);
    };
    const c = window.__MT.clickers.get(1);
    window.__MT.start(c); window.__MT.stop(c, "c1");
    await window.__MT._flushClicks();
    window.__err1 = window.__MT._storeState();
    mode = "ambig";
    window.__MT.start(c); window.__MT.stop(c, "c2");
    await window.__MT._flushClicks();
    mode = "ok";
    await window.__MT._retryStorage();
    chrome.storage.local.set = realSet;
    // Also test ambiguous sendMessage failure on create: SW commits, caller sees rejection, retries
    const realSend = chrome.runtime.sendMessage.bind(chrome.runtime);
    let ambigCreate = true;
    chrome.runtime.sendMessage = (msg) => {
      if (ambigCreate && msg && msg.type === "MT_MUTATE") {
        ambigCreate = false;
        return realSend(msg).then(() => Promise.reject(new Error("channel closed after commit")));
      }
      return realSend(msg);
    };
    const el = document.getElementById("btn-y");
    window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 40, y: 40, intervalMs: 5000, stopAfterMin: 0 });
    await new Promise(r => setTimeout(r, 80));
    window.__errCreate = window.__MT._storeState();
    chrome.runtime.sendMessage = realSend;
    await window.__MT._retryStorage();
    return true;
  })()`);
  const err1 = await T8.runIso(c8, `window.__err1`);
  const errCreate = await T8.runIso(c8, `window.__errCreate`);
  await T8.close();
  const stored8 = await waitFor(() => b.wev(`chrome.storage.local.get(null).then(a => !Object.keys(a).some(k => k.startsWith("mtn:")) ? a[${JSON.stringify(key1)}] : null)`), 6000);
  ok("Failed writes (clean + ambiguous click flush, ambiguous create) neither lost nor doubled (25+2=27, 2 clickers)",
     err1?.unsaved === true && errCreate?.unsaved === true && stored8?.length === 2 && stored8[0].lifetime === 27,
     `err1=${JSON.stringify(err1)}, errCreate=${JSON.stringify(errCreate)}, stored=${JSON.stringify(stored8?.map(r => ({ id: r.id, life: r.lifetime })))}`);

  // ── 9. Interrupted fold in real SW never double-counts ──
  const fakeMtnKey = "mtn:" + ORIGIN + "/page:interrupteddoc1";
  await b.wev(`(async () => {
    const realRem = chrome.storage.local.remove.bind(chrome.storage.local);
    let failOnce = true;
    chrome.storage.local.remove = (k) => failOnce ? (failOnce = false, Promise.reject(new Error("killed before GC"))) : realRem(k);
    await chrome.storage.local.set({ ${JSON.stringify(fakeMtnKey)}: { c: { u_slp: 5 }, closed: true } });
    await new Promise(r => setTimeout(r, 250));
    chrome.storage.local.remove = realRem;
    // Trigger fold again after simulated crash between atomic set and remove
    await sweepMtn(null, false);
    // Also simulate torn replay where the exact same docId reappears
    await chrome.storage.local.set({ ${JSON.stringify(fakeMtnKey)}: { c: { u_slp: 5 }, closed: true } });
    await new Promise(r => setTimeout(r, 250));
  })()`);
  const stored9 = await waitFor(() => b.wev(`chrome.storage.local.get(null).then(a => !Object.keys(a).some(k => k.startsWith("mtn:")) ? a[${JSON.stringify(key1)}] : null)`), 5000);
  ok("Interrupted fold & torn replay in real SW never double-counts (27 + 5 = 32)",
     stored9?.[0]?.lifetime === 32, JSON.stringify(stored9?.map(r => ({ id: r.id, life: r.lifetime }))));

  // ── 10. Attack A: unfolded closed mtn:* with ops:[create(u)] followed immediately by remove(u) -> u stays deleted ──
  const keyA = "mt:" + ORIGIN + "/attack-a";
  const mtnA = "mtn:" + ORIGIN + "/attack-a:closeddocA";
  await b.wev(`(async () => {
    await chrome.storage.local.remove(${JSON.stringify(keyA)});
    await chrome.storage.local.set({ ${JSON.stringify(mtnA)}: {
      ops: [{ op: "create", record: ${JSON.stringify(rec(1, "btn-x", "Click X", { uid: "u_attA", lifetime: 0 }))} }],
      c: { u_attA: 2 },
      closed: true
    } });
    await enqueueStore(() => mutatePage(${JSON.stringify(keyA)}, [{ op: "remove", cids: ["u_attA"] }]));
  })()`);
  const storedA = await waitFor(() => b.wev(`chrome.storage.local.get(null).then(a => !Object.keys(a).some(k => k.startsWith("mtn:")) ? (a[${JSON.stringify(keyA)}] ?? "EMPTY") : null)`), 5000);
  ok("Closed mtn:* ops:[create(u)] followed by remove(u) drains closed mtn first -> u stays deleted",
     storedA === "EMPTY", `storedA=${JSON.stringify(storedA)}`);

  // ── 11. Write-count ceiling in real Chromium: 100 ms clicker running for 10 s writes at most 3 times ──
  const keyW = "mt:" + ORIGIN + "/heal";
  await b.wev(`chrome.storage.local.set({ ${JSON.stringify(keyW)}: ${JSON.stringify([rec(1, "btn-x", "Click X", { uid: "u_wc1", intervalMs: 100, lifetime: 0 })])} })`);
  const TW = await b.openTab(ORIGIN + "/heal"); const cW = await TW.findIso();
  await b.wev(`(() => {
    globalThis.__wcSwEvents = 0;
    globalThis.__wcSwFn = (ch, area) => { if (area === "local") globalThis.__wcSwEvents++; };
    chrome.storage.onChanged.addListener(globalThis.__wcSwFn);
  })()`);
  await TW.runIso(cW, `(() => {
    window.__wcWrites = 0;
    const realSet = chrome.storage.local.set.bind(chrome.storage.local);
    chrome.storage.local.set = (obj) => { window.__wcWrites++; return realSet(obj); };
    window.__MT.start(window.__MT.clickers.get(1));
    return true;
  })()`);
  await sleep(150);
  const wAfterFirst = await TW.runIso(cW, `window.__wcWrites`);
  await sleep(10000);
  const wAt10s = await TW.runIso(cW, `window.__wcWrites`);
  const swAt10s = await b.wev(`globalThis.__wcSwEvents`);
  await TW.runIso(cW, `(() => { window.__MT.stop(window.__MT.clickers.get(1), "done"); return true; })()`);
  await sleep(100);
  const wAfterStop = await TW.runIso(cW, `window.__wcWrites`);
  const domClicks10s = await TW.ev(`window.cx`);
  await b.wev(`chrome.storage.onChanged.removeListener(globalThis.__wcSwFn)`);
  await TW.close();
  const foldedW = await waitFor(() => b.wev(`chrome.storage.local.get(null).then(a => !Object.keys(a).some(k => k.startsWith("mtn:")) ? a[${JSON.stringify(keyW)}]?.[0]?.lifetime : null)`), 6000);
  ok(`Write count (real Chrome): 100 ms clicker for 10 s (${domClicks10s} clicks, ${wAt10s} write in 10 s, ${wAfterStop} after stop, folded ${foldedW})`,
     wAfterFirst === 1 && wAt10s >= 1 && wAt10s <= 3 && swAt10s >= 1 && swAt10s <= 3 &&
     wAfterStop <= 3 && domClicks10s >= 80 && foldedW === domClicks10s,
     `w1=${wAfterFirst}, w10s=${wAt10s}, sw10s=${swAt10s}, wStop=${wAfterStop}, clicks=${domClicks10s}, folded=${foldedW}`);

  // ── 7c. Browser.close -> reopen browser: immediate create + click right before shutdown survives and folds on startup ──
  const T7c = await b.openTab(ORIGIN + "/page"); const c7c = await T7c.findIso();
  // Click existing #1 AND immediately create a brand-new #3 and click it once right before Browser.close!
  await T7c.runIso(c7c, `(() => {
    const c = window.__MT.clickers.get(1); window.__MT.start(c); window.__MT.stop(c, "before-bclose");
    const el = document.getElementById("btn-y");
    const c3 = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 80, y: 40, intervalMs: 5000, stopAfterMin: 0 });
    window.__MT.start(c3); window.__MT.stop(c3, "c3-before-bclose");
    return true;
  })()`);
  await sleep(150);
  await b.closeBrowser();
  curProc = null;
  await sleep(300);
  b = await launchBrowser(port + 1); curProc = b.proc;
  const afterReopen = await waitFor(() => b.wev(`chrome.storage.local.get(null).then(a => !Object.keys(a).some(k => k.startsWith("mtn:")) ? a[${JSON.stringify(key1)}] : null)`), 8000);
  ok("Browser.close -> reopen: immediate create + clicks before shutdown survive and fold on startup (32+1=33, #3=1)",
     afterReopen?.length === 3 && afterReopen[0]?.lifetime === 33 && afterReopen[2]?.lifetime === 1,
     JSON.stringify(afterReopen?.map(r => ({ id: r.id, life: r.lifetime }))));

  b.proc.kill(); curProc = null;
} catch (e) {
  out.push("FAIL  loadtest crashed: " + e.stack);
} finally {
  if (curProc) try { curProc.kill(); } catch {}
  srv.close();
  try { rmSync(S, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
const fails = out.filter(l => l.startsWith("FAIL")).length;
console.log((fails ? `${out.length - fails} passed, ${fails} FAILED` : `ALL PASS (${out.length})`) + "\n" + out.join("\n"));
process.exit(fails ? 1 : 0);
