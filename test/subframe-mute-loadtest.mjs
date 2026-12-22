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
