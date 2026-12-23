// Pocket Sand — subframe mute cleanup, with the REAL extension.
//
// An iframe with a running clicker mutes the tab under its own frameId.
// If that iframe is removed from the DOM or navigated away, the top tab
// never fires tabs.onUpdated(status: "loading"), so the subframe must
// release its mute hold on pagehide instead of leaving the tab permanently
// muted.
//
//   node test/subframe-mute-loadtest.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { chromePath } from "./find-chrome.mjs";

const B = chromePath();
const EXT = join(dirname(fileURLToPath(import.meta.url)), "..", "extension");
const S = mkdtempSync(join(tmpdir(), "mt-submute-"));

const srv = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  if (req.url === "/frame") {
    res.end(`<!doctype html><button id="subbtn" style="width:100px;height:40px">Sub</button>`);
  } else if (req.url === "/frame2") {
    res.end(`<!doctype html><p id="other">Other frame</p>`);
  } else {
    res.end(`<!doctype html><h1>Top</h1><iframe id="f" src="/frame" style="width:300px;height:150px"></iframe>`);
  }
});
await new Promise(r => srv.listen(0, "127.0.0.1", r));
const baseUrl = `http://127.0.0.1:${srv.address().port}`;

const PORT = 9800 + Math.floor(Math.random() * 90);
const chrome = spawn(B, ["--headless=new", "--no-sandbox", `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${S}/prof`, `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`,
  "--window-size=1200,800", `${baseUrl}/`], { stdio: "ignore" });
const cleanup = () => {
  try { chrome.kill("SIGKILL"); } catch {}
  try { srv.close(); } catch {}
  try { rmSync(S, { recursive: true, force: true }); } catch {}
};
process.on("exit", cleanup);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const J = async (p, init) => (await fetch(`http://127.0.0.1:${PORT}` + p, init)).json();
let id = 0;
function conn(ws) {
  const w = new WebSocket(ws), pend = new Map(), events = [];
  w.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else events.push(m);
  };
  const ready = new Promise(r => w.onopen = r);
  return {
    ready, events, close: () => w.close(),
    send: (method, params = {}) => new Promise(r => {
      const i = ++id; pend.set(i, r); w.send(JSON.stringify({ id: i, method, params }));
    })
  };
}
async function waitFor(f, ms = 8000) {
  const t = Date.now();
  while (Date.now() - t < ms) { const v = await f(); if (v) return v; await sleep(150); }
  return null;
}

const out = [];
const ok = (n, c, d = "") => out.push(`${c ? "PASS" : "FAIL"}  ${n}${c ? "" : "  — " + d}`);

try {
  await waitFor(async () => {
    try { return (await J("/json/list")).find(t => t.type === "service_worker"); } catch { return null; }
  }, 30000);
  const page = await waitFor(async () => (await J("/json/list")).find(t => t.type === "page" && t.url.startsWith(baseUrl)), 10000);
  const P = conn(page.webSocketDebuggerUrl);
  await P.ready;
  await P.send("Page.enable");
  await P.send("Runtime.enable");

  const findSubIso = async () => {
    const cs = P.events.filter(e => e.method === "Runtime.executionContextCreated").map(e => e.params.context)
      .filter(c => c.auxData && c.auxData.type === "isolated");
    for (const c of cs) {
      const r = await P.send("Runtime.evaluate", {
        expression: "!!window.__MT && !!document.getElementById('subbtn')",
        contextId: c.id, returnByValue: true
      });
      if (r.result && r.result.result && r.result.result.value === true) return c;
    }
    return null;
  };
  let subCtx = await waitFor(findSubIso, 4000);
  if (!subCtx) {
    P.events.length = 0;
    await P.send("Page.reload");
    subCtx = await waitFor(findSubIso, 15000);
  }
  if (!subCtx) throw new Error("subframe isolated world with __MT never attached");

  const extId = (await P.send("Runtime.evaluate", {
    contextId: subCtx.id, expression: "chrome.runtime.id", returnByValue: true
  })).result.result.value;
  const pop = await J(`/json/new?chrome-extension://${extId}/popup.html`, { method: "PUT" });
  const X = conn(pop.webSocketDebuggerUrl);
  await X.ready;
  await X.send("Runtime.enable");
  await sleep(400);
  const ext = async e => {
    const r = await X.send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true });
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  const tabMuted = async () => ext(
    `chrome.tabs.query({}).then(ts => { const t = ts.find(x => (x.url || "").startsWith(${JSON.stringify(baseUrl)})); return t ? !!t.mutedInfo.muted : null; })`
  );

  await ext(`chrome.storage.local.set({ "mtcfg:sound": "off" })`);
  await sleep(300);

  // 1. Subframe navigates to another page while clicking -> tab must unmute.
  await P.send("Runtime.evaluate", {
    contextId: subCtx.id, returnByValue: true,
    expression: `(() => {
      const el = document.getElementById("subbtn");
      const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 50, y: 20, intervalMs: 100, stopAfterMin: 0 });
      window.__MT.start(c);
      return 1;
    })()`
  });
  ok("subframe clicking with sound off mutes the tab",
    await waitFor(async () => (await tabMuted()) === true, 4000) === true, String(await tabMuted()));

  await P.send("Runtime.evaluate", { expression: `document.getElementById("f").src = "/frame2"; 1`, returnByValue: true });
  ok("navigating the subframe away releases the tab mute",
    await waitFor(async () => (await tabMuted()) === false, 4000) === true, String(await tabMuted()));

  // 2. Navigate back to /frame, start clicking again, then remove the iframe element -> tab must unmute.
  P.events.length = 0;
  await P.send("Runtime.evaluate", { expression: `document.getElementById("f").src = "/frame"; 1`, returnByValue: true });
  subCtx = await waitFor(findSubIso, 8000);
  if (!subCtx) throw new Error("reloaded subframe isolated world never attached");

  await P.send("Runtime.evaluate", {
    contextId: subCtx.id, returnByValue: true,
    expression: `(() => {
      const el = document.getElementById("subbtn");
      const c = window.__MT.makeClicker({ mode: "element", fp: window.__MT.fingerprint(el), x: 50, y: 20, intervalMs: 100, stopAfterMin: 0 });
      window.__MT.start(c);
      return 1;
    })()`
  });
  ok("second subframe clicker mutes the tab again",
    await waitFor(async () => (await tabMuted()) === true, 4000) === true, String(await tabMuted()));

  await P.send("Runtime.evaluate", { expression: `document.getElementById("f").remove(); 1`, returnByValue: true });
  ok("removing the subframe from the DOM releases the tab mute",
    await waitFor(async () => (await tabMuted()) === false, 4000) === true, String(await tabMuted()));

  // 3. The worker sleeps. Chrome stops it after half a minute without work; here it is stopped at once.
  // The popup's page stands in for "something else wakes it".
  const run = (ctx, expression) => P.send("Runtime.evaluate", { contextId: ctx ? ctx.id : undefined, expression, returnByValue: true, awaitPromise: true })
    .then(r => { if (!r.result || r.result.exceptionDetails) throw new Error(expression.slice(0, 80) + JSON.stringify(r)); return r.result.result.value; });
  const click = (ctx, sel) => run(ctx, `(() => { const el = document.querySelector("${sel}"), M = window.__MT;
    window.__testClicker = M.makeClicker({ mode: "element", fp: M.fingerprint(el), x: 50, y: 20, intervalMs: 100, stopAfterMin: 0 }); M.start(window.__testClicker); return 1; })()`);
  const worker = async () => (await J("/json/list")).find(t => t.type === "service_worker" && t.url.includes(extId));
  const wake = () => ext(`chrome.runtime.sendMessage({ type: "test-wake" }).catch(() => {}).then(() => 1)`);
  const putToSleep = async () => { const w = await worker(); if (!w) throw new Error("no worker to stop"); await fetch(`http://127.0.0.1:${PORT}/json/close/${w.id}`); };
  const newFrame = async () => {
    P.events.length = 0;
    await run(null, `(() => { document.getElementById("f")?.remove(); const f = document.createElement("iframe"); f.id = "f"; f.src = "/frame"; document.body.append(f); return 1; })()`);
    const c = await waitFor(findSubIso, 8000); if (!c) throw new Error("the new frame's isolated world never came"); return c;
  };
  // A frame that can no longer say anything: neither its goodbye nor a new lifeline gets out.
  const silence = (ctx) => run(ctx, `chrome.runtime.connect = () => { throw new Error("silenced"); }; chrome.runtime.sendMessage = () => Promise.resolve(); 1`);
  const holds = () => ext(`chrome.storage.session.get(null).then(all => Object.entries(all).filter(([k]) => k.startsWith("mute:")).flatMap(([, v]) => v).length)`);

  subCtx = await newFrame(); await click(subCtx, "#subbtn");
  await waitFor(async () => (await tabMuted()) === true, 4000);
  await putToSleep(); await sleep(1500);
  ok("the worker sleeps and wakes, the frame clicks on: still muted", (await tabMuted()) === true && (await holds()) === 1, `${await tabMuted()} ${await holds()}`);

  await ext(`(async () => { const all = await chrome.storage.session.get(null); await chrome.storage.session.remove(Object.keys(all).filter(k => k.startsWith("mute:")));
    for (const t of await chrome.tabs.query({ muted: true })) await chrome.tabs.update(t.id, { muted: false }); return 1; })()`);
  ok("(set up: the hold is lost)", (await tabMuted()) === false && (await holds()) === 0, `${await tabMuted()} ${await holds()}`);
  await putToSleep();
  ok("a frame that is still clicking says so again when it reconnects",
    await waitFor(async () => (await tabMuted()) === true, 4000) === true, `${await tabMuted()} ${await holds()}`);

  // What counts as gone. The worker's own function, asked about real documents and then about refusals.
  const inWorker = async (expression) => {
    await wake(); const W = conn((await worker()).webSocketDebuggerUrl); await W.ready;
    const r = await W.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); W.close();
    if (!r.result || r.result.exceptionDetails) throw new Error(expression.slice(0, 80) + JSON.stringify(r)); return r.result.result.value;
  };
  const [tabId, frameDoc] = await ext(`(async () => { const t = (await chrome.tabs.query({})).find(t => (t.url || "").startsWith(${JSON.stringify(baseUrl)}));
    const r = await chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, func: () => location.pathname });
    return [t.id, r.find(x => x.result === "/frame").documentId]; })()`);
  ok("a living document is not gone", (await inWorker(`documentGone(${tabId}, "${frameDoc}")`)) === false);
  const refused = await inWorker(`(async () => {
    const real = chrome.scripting.executeScript, out = {};
    const says = { permission: 'Cannot access contents of url "https://example.test/". Extension manifest must request permission to access this host.',
      transient: "Tabs cannot be edited right now (user may be dragging a tab).", "another document": "No document with id 0123 in tab with id ${tabId}",
      "a longer tab number": "No document with id ${frameDoc} in tab with id ${tabId}3", "more after it": "No document with id ${frameDoc} in tab with id ${tabId} yet", empty: "" };
    try { for (const [name, text] of Object.entries(says)) { chrome.scripting.executeScript = () => Promise.reject(new Error(text)); out[name] = await documentGone(${tabId}, "${frameDoc}"); }
      chrome.scripting.executeScript = () => new Promise(() => {}); out.silence = await documentGone(${tabId}, "${frameDoc}"); }
    finally { chrome.scripting.executeScript = real; } return out; })()`);
  ok("no permission, a passing error, somebody else's absence or no answer: not gone", Object.keys(refused).length === 7 && Object.values(refused).every(v => v === false), JSON.stringify(refused));

  await silence(subCtx); await putToSleep();
  await run(null, `document.getElementById("f").remove(); 1`); await wake();
  const sentence = await ext(`chrome.scripting.executeScript({ target: { tabId: ${tabId}, documentIds: ["${frameDoc}"] }, func: () => 1 }).then(() => "it answered", e => e.message)`);
  ok("Chrome still says it in these words when a document is missing", sentence === `No document with id ${frameDoc} in tab with id ${tabId}`, sentence);
  ok("and the worker takes that as gone", (await inWorker(`documentGone(${tabId}, "${frameDoc}")`)) === true);
  ok("a frame removed while the worker sleeps, no other holder: released when it wakes",
    await waitFor(async () => (await tabMuted()) === false, 4000) === true, `${await tabMuted()} ${await holds()}`);

  subCtx = await newFrame(); await click(subCtx, "#subbtn");
  P.events.length = 0; await P.send("Runtime.disable"); await P.send("Runtime.enable");
  const topCtx = await waitFor(async () => {
    for (const c of P.events.filter(e => e.method === "Runtime.executionContextCreated").map(e => e.params.context).filter(c => c.auxData && c.auxData.type === "isolated"))
      if (await run(c, "!!window.__MT && !!document.querySelector('h1')").catch(() => false)) return c;
  }, 8000);
  if (!topCtx) throw new Error("the page's own isolated world never came");
  await click(topCtx, "h1");
  ok("(set up: the page and the frame both hold the mute)", await waitFor(async () => (await holds()) === 2, 4000) === true, String(await holds()));
  await silence(subCtx); await putToSleep();
  await run(null, `document.getElementById("f").remove(); 1`); await wake();
  ok("a frame removed while the worker sleeps, the page still clicking: only the frame's hold goes",
    await waitFor(async () => (await holds()) === 1, 4000) === true && (await tabMuted()) === true, `${await tabMuted()} ${await holds()}`);
  await run(topCtx, "window.__MT.stop(window.__testClicker); 1");
  ok("and when the page stops too, the tab is released",
    await waitFor(async () => (await tabMuted()) === false, 4000) === true, `${await tabMuted()} ${await holds()}`);

  await ext(`chrome.storage.local.set({ "mtcfg:sound": "on" })`);
  P.close();
  X.close();
} catch (e) {
  out.push("FAIL  harness crashed: " + e.stack);
}
const fails = out.filter(l => l.startsWith("FAIL")).length;
console.log((fails ? `${out.length - fails} passed, ${fails} FAILED` : `ALL PASS (${out.length})`) + "\n" + out.join("\n"));
cleanup();
process.exit(fails ? 1 : 0);
