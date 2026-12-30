// Pocket Sand — GrammarFixer in headless Chromium: the real extension, a local web server, the popup's own switch.
//   node test/grammar-loadtest.mjs        (CHROME=/path/to/chromium to override; see find-chrome.mjs)
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { chromePath } from "./find-chrome.mjs";
const EXT = join(dirname(fileURLToPath(import.meta.url)), "..", "extension");
const S = mkdtempSync(join(tmpdir(), "grammar-load-"));
const out = [], ok = (n, c, d = "") => { const l = `${c ? "PASS" : "FAIL"}  ${n}${c ? "" : "  — " + d}`; out.push(l); console.log(l); };

// The engine is shared with Purple Tuxedo of Shame and is changed at its source, never here.
// After bringing in a newer one, put its SHA-256 here.
const ENGINE = "ee49c7a30000c2ec76453e7f6f030cb5c034b6188a2632e7201c6a96a33b4f6b";
const sum = createHash("sha256").update(readFileSync(join(EXT, "grammar/engine.js"), "utf8").replace(/\r\n/g, "\n")).digest("hex");
ok("the engine is the shared one, unchanged", sum === ENGINE, sum);

const HTML = `<!DOCTYPE html><html lang="en"><body><main>
<p id="a">yeah i dont think this is right, and im sure he doesnt either</p>
<p id="link">I told her about it and <a id="in" href="/x">her</a> mother said no, i dont think so</p>
<p id="im">Im never forgiving Republicans. Im 36. Never. Forgiving them. Ever.</p>
<p id="frim">Le livre dont tout le monde parle est ici. Im sure.</p>
<p id="pl">Nie wiem czy moge im jeszcze raz zaufac po tym wszystkim co zrobili.</p>
<pre id="pre">dont capitalize i</pre><button id="btn">i dont know</button>
<textarea id="ta">i dont want edits</textarea><div id="ed" contenteditable>i dont want edits</div>
<p id="de">Ich glaube nicht, dass wir heute noch im Haus bleiben wollen, weil das Wetter so schön ist und die Kinder draußen spielen möchten.</p>
<p id="later">i dont like waiting for this</p><div id="host"></div><p id="rewritten">i dont know what they said</p>
<p id="inlabel">i dont mind, so choose <label>dont ask</label> and i dont care</p>
<p><a href="/x"><x-card id="card"></x-card></a></p><p><x-btn id="slotted">i dont press things</x-btn></p>
<p><x-box id="boxed">i dont mind living in a box</x-box></p>
</main><iframe src="OTHER"></iframe>
<script>for (const [id, html] of [["card", "<p>i dont want this link changed</p>"], ["slotted", "<button><slot></slot></button>"], ["boxed", "<div><slot></slot></div>"]])
document.getElementById(id).attachShadow({ mode: "open" }).innerHTML = html;</script></body></html>`;
// One page that says it is German with too little text to tell, one French page mislabelled lang="en",
// one with an image + text to check Grab coexistence, one that shows the chosen site in a frame, and one to put in a frame.
const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xFFFFFFFF; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const pngChunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(120, 0); ihdr.writeUInt32BE(90, 4); ihdr[8] = 8; ihdr[9] = 2;
const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(Buffer.alloc((120 * 3 + 1) * 90))), pngChunk("IEND", Buffer.alloc(0))]);
const PAGES = {
  "/de": `<!DOCTYPE html><html lang="de"><body><p id="short">i dont</p></body></html>`,
  "/fr": `<!DOCTYPE html><html lang="en"><body><main>
    <p id="body">Bonjour tout le monde, nous parlons aujourd'hui de la littérature française et des bibliothèques municipales dans notre belle ville de Lyon. Les lecteurs viennent chaque matin emprunter des romans classiques, des essais historiques et des recueils de poésie contemporaine pour passer une semaine tranquille au bord du fleuve. Les libraires préparent aussi une grande exposition sur les éditions anciennes et les gravures du dix-huitième siècle.</p>
    <p id="short-fr">le livre dont on parle</p>
  </main></body></html>`,
  "/gg": `<!DOCTYPE html><html lang="en"><body style="margin:0">
    <img id="pic" src="/pic.png" width="120" height="90" style="position:absolute;left:20px;top:20px">
    <p id="txt" style="margin-top:140px">yeah i dont think this is right</p>
  </body></html>`,
  "/embeds": `<!DOCTYPE html><html lang="en"><body><iframe src="CHOSEN"></iframe></body></html>`,
  "/plain": `<!DOCTYPE html><html lang="en"><body><p id="a">i dont think a frame is the site you chose</p></body></html>`,
};
const server = createServer((q, r) => {
  if (q.url === "/pic.png") { r.writeHead(200, { "content-type": "image/png" }); return r.end(PNG); }
  r.setHeader("content-type", "text/html; charset=utf-8");
  r.end((PAGES[q.url] || HTML).replace("OTHER", `${URL2}plain`).replace("CHOSEN", `${URL1}plain`));
});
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
  const loaded = (url) => inTab(url, "() => !!window.__MTGF");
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
  const IM = "I'm never forgiving Republicans. I'm 36. Never. Forgiving them. Ever.";
  ok("both missing apostrophes in a short comment are put in", await until(async () => await text(P, "im") === IM) === true, await text(P, "im"));
  const FRIM = "Le livre dont tout le monde parle est ici. I'm sure.";
  ok("a French dont beside an English im sure keeps its spelling", await until(async () => await text(P, "frim") === FRIM) === true, await text(P, "frim"));
  ok("Polish im, where Chrome is sure, is left alone", /moge im jeszcze/.test(await text(P, "pl")), await text(P, "pl"));
  ok("the switch shows it is on", await until(() => popup.ev(`${sw}.getAttribute("aria-checked") === "true"`)) === true);
  ok("only this site is registered", await registered() === `grammar:fix:http://127.0.0.1:${web},grammar:hook:http://127.0.0.1:${web}`, await registered());

  const link = await until(async () => { const t = await text(P, "link"); return /don't/.test(t) && t; });
  ok("a link in mid-sentence is context: no stray capital, and not changed", link === "I told her about it and her mother said no, I don't think so", String(link));
  ok("code, buttons and everything you can type in are untouched", await P.ev(`[pre.textContent, btn.textContent, ta.value, ed.textContent].join("|")`)
    === "dont capitalize i|i dont know|i dont want edits|i dont want edits", await P.ev(`[pre.textContent, btn.textContent, ta.value, ed.textContent].join("|")`));
  ok("a German paragraph is untouched", /noch im Haus bleiben/.test(await text(P, "de")), await text(P, "de"));
  const inlabel = await until(async () => { const t = await text(P, "inlabel"); return /don't/.test(t) && t; });
  ok("a label inside a sentence is not changed, the sentence around it is", inlabel === "I don't mind, so choose dont ask and I don't care", String(inlabel));
  ok("text put into a plain box by a slot is fixed", await until(async () => await text(P, "boxed") === "I don't mind living in a box") === true, await text(P, "boxed"));
  ok("a link is a link, also when its words are in a shadow root", await P.ev("card.shadowRoot.textContent") === "i dont want this link changed", await P.ev("card.shadowRoot.textContent"));
  ok("and a button is a button when its words come in by a slot", await text(P, "slotted") === "i dont press things", await text(P, "slotted"));
  // Every frame of a tab: where it is from, whether the engine is there, whether the page's attachShadow is ours.
  const framesOf = (url) => W.ev(`(async () => { const [t] = await chrome.tabs.query({ url: "${url}" }), target = { tabId: t.id, allFrames: true };
    const a = await chrome.scripting.executeScript({ target, func: () => [location.origin, typeof GrammarFixer !== "undefined", document.getElementById("a")?.textContent] });
    const b = await chrome.scripting.executeScript({ target, world: "MAIN", func: () => !!Element.prototype.attachShadow.__grammarFixerWrapped });
    return a.map(x => [...x.result, b.find(y => y.frameId === x.frameId)?.result]); })()`);
  const other = (await framesOf(URL1)).find(f => f[0] + "/" === URL2);
  ok("a frame from another site in an open tab gets none of it", !!other && other[1] === false && other[3] === false && /i dont/.test(other[2]), JSON.stringify(other));
  await P.ev(`(() => { const p = document.createElement("p"); p.id = "new"; p.textContent = "i dont think we have met"; document.querySelector("main").append(p); })()`);
  ok("text added later is fixed", await until(async () => await text(P, "new") === "I don't think we have met") === true, await text(P, "new"));

  // Another site, same server.
  const Q = await open(URL2);
  await until(() => inTab(URL2, "() => !!window.__MT")); await sleep(500);
  ok("another site gets none of it", await loaded(URL2) === false && await text(Q, "a") === RAW, await text(Q, "a"));

  const E = await open(`${URL2}embeds`);
  const guest = await until(async () => (await framesOf(`${URL2}embeds`)).find(f => f[0] + "/" === URL1)); await sleep(700);
  const later1 = guest && (await framesOf(`${URL2}embeds`)).find(f => f[0] + "/" === URL1);
  ok("the chosen site in a frame on another site: nothing changed, and the page's attachShadow is its own", !!later1 && later1[3] === false && /i dont/.test(later1[2]), JSON.stringify(later1));
  await E.send("Page.close");
  const D = await open(`${URL1}de`);
  await until(() => inTab(`${URL1}de`, "() => !!window.__MTGF?.on")); await sleep(700);
  ok("too short to tell, on a page that says it is German: left alone", await text(D, "short") === "i dont", await text(D, "short"));
  await D.send("Page.close");

  // French page mislabelled <html lang="en">: reliable page detection must protect short French lines.
  const FR = await open(`${URL1}fr`);
  await until(() => inTab(`${URL1}fr`, "() => !!(window.__MTGF?.on || window.__MTG?.on)")); await sleep(900);
  const shortFr = await text(FR, "short-fr");
  ok("short French paragraph on <html lang='en'> French page is left alone", shortFr === "le livre dont on parle", shortFr);
  await FR.send("Page.close");

  // Coexistence with Grab ("Image under the pointer"): Grab still opens while GrammarFixer is ON.
  const G1 = await open(`${URL1}gg`);
  await until(() => inTab(`${URL1}gg`, "() => !!(window.__MTGF?.on || window.__MTG?.on)"));
  const g1Id = await W.ev(`chrome.tabs.query({ url: "${URL1}gg*" }).then(t => t[0]?.id)`);
  for (const type of ["mousePressed", "mouseReleased"])
    await G1.send("Input.dispatchMouseEvent", { type, x: 60, y: 60, button: "right", clickCount: 1 });
  await sleep(150);
  const g1Res = await W.ev(`grabAt(${g1Id}, 0)`);
  await sleep(200);
  const g1Card = await G1.ev(`!!document.getElementById("pocket-sand-grab-root")`);
  ok("Image under the pointer still works on a site with GrammarFixer enabled", g1Res === 1 && g1Card === true,
     `grabAt=${g1Res}, cardUp=${g1Card}`);
  await G1.send("Page.close");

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
  ok("it loads, but stands aside where Purple Tuxedo is fixing", await until(() => inTab(URL1, "() => !!window.__MTGF && window.__MTGF.on && window.__MTGF.standingAside")) === true);
  await sleep(700);
  ok("and changes nothing there", await text(P, "a") === RAW, await text(P, "a"));

  // The settings page lists the site and can forget it.
  const O = await open(`chrome-extension://${W.ext}/options.html`);
  ok("settings list the site", await until(() => O.ev(`document.querySelector("#grammar .cwhat")?.textContent === "http://127.0.0.1:${web}"`)) === true);
  await O.ev(`document.querySelector("#grammar button").click()`);
  ok("forgetting it there switches it off", await until(async () => await registered() === "" && await inTab(URL1, "() => window.__MTGF.on") === false) === true);

  // Coexistence in the reverse direction: using Grab first does not block GrammarFixer on the open tab.
  const G2 = await open(`${URL1}gg`);
  await until(() => inTab(`${URL1}gg`, "() => !!window.__MT"));
  const g2Id = await W.ev(`chrome.tabs.query({ url: "${URL1}gg*" }).then(t => t[0]?.id)`);
  for (const type of ["mousePressed", "mouseReleased"])
    await G2.send("Input.dispatchMouseEvent", { type, x: 60, y: 60, button: "right", clickCount: 1 });
  await sleep(150);
  await W.ev(`grabAt(${g2Id}, 0)`);
  await sleep(200);
  await popup.ev(`${sw}.click()`);
  const g2Fixed = await until(async () => { const t = await text(G2, "txt"); return /don't/.test(t) && t; }, 4000);
  ok("GrammarFixer activates on an open tab after Image under the pointer was used",
     g2Fixed === "Yeah I don't think this is right", String(g2Fixed || await text(G2, "txt")));
  await G2.send("Page.close");
} catch (e) { ok("the run finished", false, e.stack); }
clearTimeout(watchdog); chrome.kill(); server.close();
const fails = out.filter(l => l.startsWith("FAIL")).length;
console.log(`${out.length - fails} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
