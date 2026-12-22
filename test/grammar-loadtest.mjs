// Pocket Sand — GrammarFixer in headless Chromium: the real extension, a local web server, the popup's own switch.
//   node test/grammar-loadtest.mjs        (CHROME=/path/to/chromium to override; see find-chrome.mjs)
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromePath } from "./find-chrome.mjs";
const EXT = join(dirname(fileURLToPath(import.meta.url)), "..", "extension");
const S = mkdtempSync(join(tmpdir(), "grammar-load-"));
const out = [], ok = (n, c, d = "") => { const l = `${c ? "PASS" : "FAIL"}  ${n}${c ? "" : "  — " + d}`; out.push(l); console.log(l); };

// The engine is shared with Purple Tuxedo of Shame and is changed at its source, never here.
// After bringing in a newer one, put its SHA-256 here.
const ENGINE = "8a6ab5102035895bb750d2b56050057e57524be5e3cfc86ca8982c9d15b7b265";
const sum = createHash("sha256").update(readFileSync(join(EXT, "grammar/engine.js"), "utf8").replace(/\r\n/g, "\n")).digest("hex");
ok("the engine is the shared one, unchanged", sum === ENGINE, sum);

const HTML = `<!DOCTYPE html><html lang="en"><body><main>
<p id="a">yeah i dont think this is right, and im sure he doesnt either</p>
<p id="link">I told her about it and <a id="in" href="/x">her</a> mother said no, i dont think so</p>
<pre id="pre">dont capitalize i</pre><button id="btn">i dont know</button>
<textarea id="ta">i dont want edits</textarea><div id="ed" contenteditable>i dont want edits</div>
<p id="de">Ich glaube nicht, dass wir heute noch im Haus bleiben wollen, weil das Wetter so schön ist und die Kinder draußen spielen möchten.</p>
<p id="later">i dont like waiting for this</p><div id="host"></div><p id="rewritten">i dont know what they said</p>
</main></body></html>`;
const server = createServer((q, r) => { r.setHeader("content-type", "text/html; charset=utf-8"); r.end(HTML); });
await new Promise(r => server.listen(0, "0.0.0.0", r));
const web = server.address().port, URL1 = `http://127.0.0.1:${web}/`, URL2 = `http://localhost:${web}/`;

const PORT = 9300 + Math.floor(Math.random() * 90);
const chrome = spawn(chromePath(), ["--headless=new", "--no-sandbox", `--remote-debugging-port=${PORT}`, `--user-data-dir=${S}/prof`,
  `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`, "--window-size=1200,800", "about:blank"], { stdio: "ignore" });
const watchdog = setTimeout(() => { console.log("FAIL  the run took over 3 minutes"); chrome.kill("SIGKILL"); process.exit(1); }, 180000);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const J = async (p, o) => (await fetch(`http://127.0.0.1:${PORT}` + p, o)).json();
let id = 0;
async function conn(ws) {
  const w = new WebSocket(ws), pend = new Map();
  w.onmessage = e => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  await new Promise(r => w.onopen = r);
  const send = (method, params = {}) => new Promise(r => { pend.set(++id, r); w.send(JSON.stringify({ id, method, params })); });
  return { send, ev: async (expression) => { const r = (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result;
    if (!r || r.exceptionDetails) throw new Error(expression + " → " + JSON.stringify(r)); return r.result.value; } };
}
const until = async (f, ms = 8000) => { let v; for (const end = Date.now() + ms; ;) { try { v = await f(); } catch { v = undefined; } if (v || Date.now() > end) return v; await sleep(100); } };
const open = async (url) => conn((await J(`/json/new?${encodeURI(url)}`, { method: "PUT" })).webSocketDebuggerUrl);
const text = (P, i) => P.ev(`document.getElementById("${i}").textContent`);
const FIXED = "Yeah I don't think this is right, and I'm sure he doesn't either";
const RAW = "yeah i dont think this is right, and im sure he doesnt either";

try {
  let W = null;
  await until(async () => {
    for (const t of (await J("/json/list")).filter(t => t.type === "service_worker" && /\/background\.js$/.test(t.url))) {
      const c = await conn(t.webSocketDebuggerUrl);
      if (await c.ev("chrome.runtime.getManifest().short_name") === "Pocket Sand") { W = c; W.ext = t.url.split("/")[2]; return true; }
    } }, 30000);
  ok("the extension's worker is running", !!W);
  const inTab = (url, f) => W.ev(`chrome.tabs.query({ url: "${url}*" }).then(t => chrome.scripting.executeScript({ target: { tabId: t[0].id }, func: ${f} })).then(r => r[0].result)`);
  const loaded = (url) => inTab(url, "() => !!window.__MTG");
  const registered = () => W.ev(`chrome.scripting.getRegisteredContentScripts().then(l => l.map(s => s.id).filter(i => i.startsWith("grammar:")).sort().join())`);

  // Off is really off: not one file of it on the page.
  const P = await open(URL1);
  await until(async () => (await P.ev("document.readyState")) === "complete" && await inTab(URL1, "() => !!window.__MT"));
  await sleep(500);
  ok("off at first: the page keeps its words", await text(P, "a") === RAW, await text(P, "a"));
  ok("off at first: no GrammarFixer code in the page", await loaded(URL1) === false);
  ok("off at first: nothing registered", await registered() === "", await registered());

  // The popup's switch. As a page of its own it would ask about itself, so tell it which tab it is for.
  const popup = await open("about:blank");
  await popup.send("Page.enable");
  await popup.send("Page.addScriptToEvaluateOnNewDocument", { source:
    `if (globalThis.chrome?.tabs) { const q = chrome.tabs.query.bind(chrome.tabs); chrome.tabs.query = (a) => a.active ? q({ url: "${URL1}*" }) : q(a); }` });
  await popup.send("Page.navigate", { url: `chrome-extension://${W.ext}/popup.html` });
  const sw = `document.getElementById("grammar")`;
  ok("the popup's switch is there, and off", await until(() => popup.ev(`${sw} && !${sw}.disabled && ${sw}.getAttribute("aria-checked") === "false"`)) === true);
  await popup.ev(`${sw}.click()`);
  ok("switching on fixes the open page, without a reload", await until(async () => await text(P, "a") === FIXED) === true, await text(P, "a"));
  ok("the switch shows it is on", await until(() => popup.ev(`${sw}.getAttribute("aria-checked") === "true"`)) === true);
  ok("only this site is registered", await registered() === `grammar:fix:http://127.0.0.1:${web},grammar:hook:http://127.0.0.1:${web}`, await registered());

  const link = await until(async () => { const t = await text(P, "link"); return /don't/.test(t) && t; });
  ok("a link in mid-sentence is context: no stray capital, and not changed", link === "I told her about it and her mother said no, I don't think so", String(link));
  ok("code, buttons and everything you can type in are untouched", await P.ev(`[pre.textContent, btn.textContent, ta.value, ed.textContent].join("|")`)
    === "dont capitalize i|i dont know|i dont want edits|i dont want edits", await P.ev(`[pre.textContent, btn.textContent, ta.value, ed.textContent].join("|")`));
  ok("a German paragraph is untouched", /noch im Haus bleiben/.test(await text(P, "de")), await text(P, "de"));
  await P.ev(`(() => { const p = document.createElement("p"); p.id = "new"; p.textContent = "i dont think we have met"; document.querySelector("main").append(p); })()`);
  ok("text added later is fixed", await until(async () => await text(P, "new") === "I don't think we have met") === true, await text(P, "new"));

  // Another site, same server.
  const Q = await open(URL2);
  await until(() => inTab(URL2, "() => !!window.__MT")); await sleep(500);
  ok("another site gets none of it", await loaded(URL2) === false && await text(Q, "a") === RAW, await text(Q, "a"));

  // After a reload the registration carries it, and the page-world hook hears shadow roots made late.
  await P.send("Page.reload");
  ok("still on after a reload", await until(async () => await text(P, "a") === FIXED) === true, await text(P, "a"));
  await P.ev(`(() => { const r = host.attachShadow({ mode: "open" }); r.innerHTML = "<p>i dont live in the open</p>"; })()`);
  ok("text in a shadow root made later is fixed", await until(() => P.ev(`host.shadowRoot.textContent === "I don't live in the open"`)) === true, await P.ev("host.shadowRoot.textContent"));

  // Off again: our words go, the page's own later words stay.
  await until(async () => /don't/.test(await text(P, "rewritten")));
  await P.ev(`later.textContent = "The page wrote this itself."`); await sleep(300);
  await popup.ev(`${sw}.click()`);
  ok("switching off puts the page's own words back", await until(async () => await text(P, "a") === RAW && await text(P, "rewritten") === "i dont know what they said") === true, await text(P, "a"));
  ok("also in the shadow root", await P.ev("host.shadowRoot.textContent") === "i dont live in the open", await P.ev("host.shadowRoot.textContent"));
  ok("and leaves what the page wrote since", await text(P, "later") === "The page wrote this itself.", await text(P, "later"));
  ok("nothing registered any more", await until(async () => await registered() === "") === true, await registered());
  await P.send("Page.reload"); await sleep(300);
  await until(() => inTab(URL1, "() => !!window.__MT")); await sleep(500);
  ok("and no code in the page after a reload", await loaded(URL1) === false);

  // Purple Tuxedo at work on the page: stand aside.
  await P.ev(`(() => { const d = document.createElement("div"); d.setAttribute("data-grammar-fixer-ui", ""); document.documentElement.append(d); })()`);
  await popup.ev(`${sw}.click()`);
  ok("it loads, but stands aside where Purple Tuxedo is fixing", await until(() => inTab(URL1, "() => !!window.__MTG && window.__MTG.on && window.__MTG.standingAside")) === true);
  await sleep(700);
  ok("and changes nothing there", await text(P, "a") === RAW, await text(P, "a"));

  // The settings page lists the site and can forget it.
  const O = await open(`chrome-extension://${W.ext}/options.html`);
  ok("settings list the site", await until(() => O.ev(`document.querySelector("#grammar .cwhat")?.textContent === "http://127.0.0.1:${web}"`)) === true);
  await O.ev(`document.querySelector("#grammar button").click()`);
  ok("forgetting it there switches it off", await until(async () => await registered() === "" && await inTab(URL1, "() => window.__MTG.on") === false) === true);
} catch (e) { ok("the run finished", false, e.stack); }
clearTimeout(watchdog); chrome.kill(); server.close();
const fails = out.filter(l => l.startsWith("FAIL")).length;
console.log(`${out.length - fails} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
