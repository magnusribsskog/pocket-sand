// Pocket Sand Bug Jar: the card, the basket and the shipped file, in a real Chromium
// with the extension loaded.
//
//   node test/bug-jar-loadtest.mjs          (CHROME=/path/to/chromium to override; see find-chrome.mjs)
//
// Reports are armed from the panel and picked with one click, as a person
// does. The page is served over HTTP so it has a real address with a private
// ?token= and #session in it. It holds a typed form field, an editable area,
// text hidden four ways, and listeners for every key and input event a page
// can hear. The test reports on it through the card, ships the report from
// the panel, and reads the file that lands in Downloads.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromePath } from "./find-chrome.mjs";

const B = chromePath();
const EXT = join(dirname(fileURLToPath(import.meta.url)), "..", "extension");
const S = mkdtempSync(join(tmpdir(), "bug-jar-test-"));
const DL = join(S, "downloads");
const SECRET = "tok3n-SECRET", TYPED = "typed-SECRET", EDITED = "edited-SECRET", HIDDEN = "HIDDEN-MARK";
const NOTE = "First line\n* not a heading\n#+end_quote";

let FRAME = "";   // another origin, set once the server is listening
const PAGE = () => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>bench</title></head>
<body style="margin:0;font:16px sans-serif">
<main style="padding:40px">
  <p id="t" style="width:500px">Visible words <input id="f" value=""> <span contenteditable="true">${EDITED}</span>
    <span hidden>${HIDDEN}-a</span><span style="display:none">${HIDDEN}-b</span><span style="visibility:hidden">${HIDDEN}-c</span><span style="opacity:0">${HIDDEN}-d</span>
    more words</p>
  <button id="b" style="margin-top:20px">Buy</button>
</main>
<div style="position:absolute;left:700px;top:40px;width:400px">
  <button id="dis" disabled>Disabled one</button>
  <iframe id="fr" src="${FRAME}" style="display:block;margin-top:20px;width:300px;height:80px;border:1px solid #999"></iframe>
  <div style="position:relative;margin-top:20px;height:80px">
    <button id="under" style="position:absolute;left:20px;top:25px">Under</button>
    <div id="ov" style="position:absolute;left:0;top:0;width:300px;height:80px;background:rgba(0,0,0,0.55);color:#fff">Accept cookies</div>
  </div>
</div>
<script>
  // A page that listens for everything a person types, as some do.
  window.pageHeard = [];
  const hear = e => window.pageHeard.push(e.type + ":" + (e.key || e.data || ""));
  for (const type of ["keydown", "keyup", "keypress", "beforeinput", "input", "compositionend", "paste"]) {
    window.addEventListener(type, hear, true);
    document.addEventListener(type, hear);
  }
</script></body></html>`;

// Rows that look alike, with a person's name in each, and a neighbour that says the name aloud.
const ROWS = `<!DOCTYPE html><meta charset="utf-8"><body style="margin:0;font:16px sans-serif"><button class="x9 save" style="display:block;margin:20px">Save</button><table>${[1, 2, 3, 4].map(i =>
  `<tr${i === 2 ? ' style="display:none"' : ""}><td class="who">PERSON-${i}</td><td><button class="mt-4 message" aria-label="Write to PERSON-${i}">Write</button><script></script><button id="d${i}" data-testid="delete-row">Delete</button><span hidden class="hidden-one">x</span><button id="row-83920${i}" title="PERSON-${i}">More</button></td></tr>`).join("")}</table>
  <div class="TooCGb"><ul class="mvUURb"><li id="i1">One PERSON</li><li class="hdrX saveButton">Two</li><li class="ncoeY">Three</li></ul></div><form><label>Mail <input id="mail" name="email"></label><input id="code" name="PERSON 7"></form></body>`;

// A native modal that is small, moved and cuts off what sticks out, as many are.
const DIALOG = `<!DOCTYPE html><meta charset="utf-8"><body style="margin:0;font:16px sans-serif"><main id="under-it" style="height:900px">The page</main>
  <dialog id="d" style="width:300px;height:160px;overflow:hidden;transform:translate(10px,10px)"><p>Help</p><button id="inside">Send it</button></dialog><script>d.showModal()</script></body>`;

const server = createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  // A strict page: no frames of its own, no scripts from elsewhere.
  if (req.url.startsWith("/strict/")) res.setHeader("content-security-policy", "default-src 'self'; frame-src 'none'; script-src 'unsafe-inline'");
  if (req.url.startsWith("/coep-")) res.setHeader("cross-origin-embedder-policy", req.url.slice(6));
  res.end(req.url.startsWith("/dialog") ? DIALOG : req.url.startsWith("/rows") ? ROWS : req.url.startsWith("/frame") ? "<p>inside the frame</p>" : PAGE());
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
FRAME = `http://localhost:${server.address().port}/frame.html`;
const URL0 = `${ORIGIN}/shop/page.html?token=${SECRET}#session=${SECRET}`;

const PORT = 9300 + Math.floor(Math.random() * 90);
const chrome = spawn(B, ["--headless=new", "--disable-gpu", "--no-sandbox", `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${S}/prof`, `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`,
  "--window-size=1200,1000", URL0], { stdio: ["ignore", "ignore", "ignore"] });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const J = async (p, init) => (await fetch(`http://127.0.0.1:${PORT}` + p, init)).json();
let seq = 0;
function conn(ws) {
  const w = new WebSocket(ws), pend = new Map(), events = [];
  w.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else events.push(m); };
  const ready = new Promise(r => w.onopen = r);
  return { ready, events, send: (method, params = {}) => new Promise((r, no) => { const i = ++seq; pend.set(i, r); w.send(JSON.stringify({ id: i, method, params }));
    setTimeout(() => { if (pend.delete(i)) no(new Error(`${method} got no answer in 15 s`)); }, 15000); }), close: () => w.close() };
}
const out = [];
const ok = (n, c, d = "") => { const line = `${c ? "PASS" : "FAIL"}  ${n}${c ? "" : "  — " + d}`; out.push(line); console.log(line); };
// A step that never answers fails the run with its place named, instead of hanging it.
const watchdog = setTimeout(() => { console.log(`FAIL  stopped answering after: ${out.at(-1) || "(start)"}`); chrome.kill("SIGKILL"); process.exit(1); }, 180000);
async function waitFor(f, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await f().catch(() => null); if (v) return v; await sleep(150); } return null; }
const val = r => r && r.result && r.result.result ? r.result.result.value : undefined;
const errOf = r => r && r.result && r.result.exceptionDetails ? JSON.stringify(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text) : "";

let failed = false;
try {
  // Chromium gets 30 seconds to start; on a busy machine it can need them.
  const page = await waitFor(async () => (await J("/json/list")).find(t => t.type === "page" && t.url.startsWith(ORIGIN)));
  if (!page) throw new Error("Chromium did not open the test page within 30 seconds (a busy machine?)");
  const P = conn(page.webSocketDebuggerUrl); await P.ready;
  await P.send("Runtime.enable"); await P.send("Page.enable");
  await P.send("Emulation.setDeviceMetricsOverride", {width:1200, height:1000, deviceScaleFactor:1, mobile:false});

  async function isolated(ms) {
    return waitFor(async () => {
      for (const e of P.events.filter(e => e.method === "Runtime.executionContextCreated").reverse()) {
        const c = e.params.context;
        if (!(c.auxData && c.auxData.type === "isolated")) continue;
        if (val(await P.send("Runtime.evaluate", { expression: "typeof ReportKit === 'object'", contextId: c.id, returnByValue: true }))) return c;
      }
      return null;
    }, ms);
  }
  // The page is opened on Chrome's command line and can load before the extension has registered
  // its content scripts; then they never arrive. If none shows up, reload once.
  let iso = await isolated(8000);
  if (!iso) { await P.send("Page.reload"); iso = await isolated(); }
  if (!iso) throw new Error("the content scripts never ran on the test page");
  const inIso = async expr => val(await P.send("Runtime.evaluate", { expression: expr, contextId: iso.id, awaitPromise: true, returnByValue: true }));
  const inPage = async expr => val(await P.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }));
  const extId = await inIso("chrome.runtime.id");

  // The panel, open in a tab of its own for the whole run: it arms, counts and ships.
  const pop = await J(`/json/new?chrome-extension://${extId}/popup.html`, { method: "PUT" });
  const Q = conn(pop.webSocketDebuggerUrl); await Q.ready; await Q.send("Runtime.enable");
  const inPop = async expr => { const r = await Q.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (errOf(r)) throw new Error(errOf(r)); return val(r); };
  await waitFor(() => inPop('typeof Basket === "object"'), 8000);
  await inPop(`window.armTab = async id => !!(await chrome.tabs.sendMessage(id, {type:"report-arm"}, {frameId:0})).armed, true`);
  const popTabId = await inPop(`chrome.tabs.getCurrent().then(t => t.id)`);
  const pageTabId = (await inPop(`chrome.tabs.query({}).then(ts => ts.map(t => t.id))`)).find(id => id !== popTabId);
  await P.send("Page.bringToFront");

  // The card is an extension page in its own frame: find it as a target of its own.
  let C = null;
  async function card(previous) {
    const t = await waitFor(async () => (await J("/json/list")).find(t => /\/card\.html(\?[^#]*)?#[0-9a-f]{32}$/.test(t.url) && (!previous || t.id !== previous)), 8000);
    if (!t) return null;
    const c = conn(t.webSocketDebuggerUrl); await c.ready; await c.send("Runtime.enable");
    c.target = t;
    // Closing the card removes its frame, sometimes before Chromium confirms the call
    // that closed it: sent, not awaited, as with the Escape key-up.
    c.closeCard = () => { c.send("Runtime.evaluate", { expression: `document.getElementById("close").click()` }).catch(() => {}); };
    c.eval = async expr => { const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (errOf(r)) throw new Error(errOf(r)); return val(r); };
    await waitFor(async () => (await c.eval(`document.getElementById("add") && (!document.getElementById("add").disabled || document.body.innerText.includes("expired"))`)), 8000);
    return c;
  }
  // While armed, the shield is on the page; a card is a frame host. Both carry the mark.
  const cardShown = () => inIso(`[...document.querySelectorAll("[data-bug-jar-ui]")].some(h => chrome.dom.openOrClosedShadowRoot(h)?.querySelector("iframe"))`);
  const SHIELD = `[...document.querySelectorAll("[data-bug-jar-ui]")].map(h => chrome.dom.openOrClosedShadowRoot(h)).find(r => r && r.querySelector(".shield"))`;
  const inShield = js => inIso(`(() => { const r = ${SHIELD}; return r ? (${js})(r) : null; })()`);
  // Read through the content script, which outlives every card.
  const basket = () => inIso(`chrome.storage.local.get("reportBasket").then(s => s.reportBasket || [])`);

  async function click(sel, button = "left", page = P, evalIn = inPage) {
    const p = await evalIn(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.x + 8, r.y + r.height / 2]; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await page.send("Input.dispatchMouseEvent", { type, x: p[0], y: p[1], button, buttons: type === "mousePressed" ? (button === "right" ? 2 : 1) : 0, clickCount: 1 });
    }
  }
  // Arm the tab through the panel, as its button does, then click the element.
  async function pick(sel, button = "left", tabId = pageTabId, page = P, evalIn = inPage) {
    if (!(await inPop(`armTab(${tabId})`))) throw new Error("the panel could not arm the tab");
    // Over a frame from elsewhere, the browser sends a click where the last drawn
    // frame says: let the shield be drawn first, as a person's hand always does.
    await evalIn(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
    await sleep(150);
    await click(sel, button, page, evalIn);
  }
  async function key(k, code, vk) {
    await P.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, text: k === "Enter" ? "\r" : k.length === 1 ? k : undefined });
    // Sent, not awaited: when the key-down closed the card, the key-up goes to a
    // frame that is gone, and Chromium never confirms it. A keyboard does not wait either.
    const up = P.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk }).catch(() => {});
    if (k.length === 1) await up;
  }

  // Something typed into the form, as a person would.
  const f = await inPage(`(() => { const r = document.getElementById("f").getBoundingClientRect(); return [r.x + 5, r.y + r.height / 2]; })()`);
  await P.send("Input.dispatchMouseEvent", { type: "mousePressed", x: f[0], y: f[1], button: "left", clickCount: 1 });
  await P.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: f[0], y: f[1], button: "left", clickCount: 1 });
  await P.send("Input.insertText", { text: TYPED });
  ok("the page's form holds typed text", (await inPage(`document.getElementById("f").value`)) === TYPED);
  ok("the page hears ordinary typing (so its silence later means something)", (await inPage(`window.pageHeard.some(h => h.startsWith("input:"))`)) === true);

  // ---- Arming: the bug pointer, the notice, and a click that is ours alone.
  await inPage(`window.pageClicks = []; for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "auxclick", "contextmenu"])
      window.addEventListener(t, e => window.pageClicks.push(t), true); document.getElementById("b").style.cursor = "pointer"; true`);
  ok("the panel arms the tab", (await inPop(`armTab(${pageTabId})`)) === true);
  ok("armed, the shield's pointer is the bug", /^url\("data:image\/svg\+xml/.test(await inShield(`r => getComputedStyle(r.querySelector(".shield")).cursor`) || ""),
    await inShield(`r => getComputedStyle(r.querySelector(".shield")).cursor`));
  ok("and the page's own styles are not touched", (await inPage(`getComputedStyle(document.getElementById("b")).cursor`)) === "pointer");
  {
    const p = await inPage(`(() => { const r = document.getElementById("b").getBoundingClientRect(); return [r.x + 8, r.y + r.height / 2, r.left, r.top, r.width, r.height]; })()`);
    await P.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p[0], y: p[1] });
    const o = await waitFor(() => inShield(`r => { const s = r.querySelector(".outline").style; return s.display === "block" ? [parseFloat(s.left), parseFloat(s.top), parseFloat(s.width), parseFloat(s.height)] : null; }`), 3000);
    ok("the outline shows what a click would pick", !!o && o.every((v, i) => Math.abs(v - p[i + 2]) < 1), JSON.stringify([o, p.slice(2)]));
  }
  ok("and a notice says what to do", (await inIso(`[...document.querySelectorAll("[data-bug-jar-ui]")].some(h => (chrome.dom.openOrClosedShadowRoot(h)?.textContent || "").includes("Click what is wrong"))`)) === true);
  await key("Escape", "Escape", 27);
  ok("Escape disarms", (await inIso(`ReportKit.armed`)) === false);
  ok("and takes the shield away", (await inIso(`${SHIELD}`)) == null);
  await inIso(`ReportKit.arm({ timeout: 300 })`); await sleep(700);
  ok("arming ends by itself", (await inIso(`ReportKit.armed`)) === false);
  await inPop(`armTab(${pageTabId})`);
  await Q.send("Page.bringToFront"); await sleep(300);
  ok("leaving the tab disarms", (await inIso(`ReportKit.armed`)) === false);
  await P.send("Page.bringToFront"); await sleep(300);

  await inPage(`window.pageClicks.length = 0`);
  // A transparent shield must survive a real Piercer hover.
  await inPop(`chrome.tabs.sendMessage(${pageTabId}, {type:"MTP_SET",on:true}, {frameId:0}).catch(()=>{})`);
  ok("Piercer is on", !!await waitFor(()=>inPage('!!document.getElementById("pocket-sand-piercer-root")')));
  await inPop(`armTab(${pageTabId})`);
  const point = await inPage('document.querySelector("#b").getBoundingClientRect().toJSON()');
  await P.send("Input.dispatchMouseEvent", {type:"mouseMoved",x:point.x+8,y:point.y+8});
  await inPage('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
  ok("Piercer leaves the picker in front", await inPage(`document.elementFromPoint(${point.x+8},${point.y+8})?.matches("[data-bug-jar-ui]:not([data-mtp-peel])")`));
  await click("#b", "left");
  const picked = await card();
  ok("a left click with Piercer picks Buy without pressing it", !!picked &&
    (await picked.eval('document.getElementById("seen").textContent')).includes('button "Buy"') &&
    await inPage("window.pageClicks.length === 0"));
  picked.closeCard();
  await waitFor(async () => !(await cardShown()), 4000);
  picked.close();
  await pick("#b", "right");
  let R0 = await card();
  ok("a right click picks too, and opens the card for that element", !!R0 && (await R0.eval(`document.body.innerText`)).includes('button "Buy"'));
  await sleep(300);
  ok("the page heard nothing of the picking click", (await inPage(`window.pageClicks.length`)) === 0, JSON.stringify(await inPage(`window.pageClicks`)));
  R0.closeCard();
  await waitFor(async () => !(await cardShown()), 4000);
  R0.close();
  await sleep(1600);   // past the picking click
  await inPop(`chrome.tabs.sendMessage(${pageTabId}, {type:"MTP_SET",on:false}, {frameId:0}).catch(()=>{})`);
  await click("#b");
  ok("one pick, then the next click is the page's own", (await inPage(`window.pageClicks.includes("click")`)) === true, JSON.stringify(await inPage(`window.pageClicks`)));
  ok("and opens no card", (await cardShown()) === false);

  // ---- First finding: the paragraph, the address left short.
  await pick("#t");
  C = await card();
  ok("a pick opens the card, as an extension page in a frame", !!C);
  if (!C) throw new Error("no card frame appeared");
  ok("the page cannot reach into the card's host", (await inPage(`document.querySelector("[data-bug-jar-ui]").shadowRoot`)) === null);
  const text1 = await C.eval(`document.body.innerText`);
  ok("the card shows the paragraph's visible words", /Visible words\s+more words/.test(text1), text1);
  ok("the card leaves out what was typed into the form", !text1.includes(TYPED));
  ok("the card leaves out the editable area", !text1.includes(EDITED));
  ok("the card leaves out hidden text, all four ways", !text1.includes(HIDDEN), text1.match(/HIDDEN-MARK-\w/g)?.join(" "));
  ok("the note is labelled by the question", await C.eval(`document.querySelector("#note").labels[0]?.textContent === "What happened, and what did you expect?"`));
  ok("the card shows the address without ?query and #part", text1.includes(`${ORIGIN}/shop/page.html`) && !text1.includes(SECRET), text1);
  ok("the card offers to include the rest of the address", text1.includes("Include the rest of the address"));
  ok("the card shows the exact data", (await C.eval(`document.getElementById("exact").textContent`)).includes('"tag": "p"'));
  ok("nothing about the finding is in storage while the card is open", (await C.eval(`chrome.storage.local.get(null).then(s => Object.keys(s).length)`)) === 0,
    JSON.stringify(await C.eval(`chrome.storage.local.get(null).then(s => Object.keys(s))`)));

  const shot = await P.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(S, "card.png"), Buffer.from(shot.result.data, "base64"));

  // The note: focus followed the card, so typing goes straight in, and the page hears none of it.
  await inPage(`window.pageHeard.length = 0`);
  await P.send("Input.insertText", { text: NOTE });
  await key("q", "KeyQ", 81);
  ok("focus follows the card: typing lands in the note", (await C.eval(`document.getElementById("note").value`)) === NOTE + "q",
    JSON.stringify(await C.eval(`document.getElementById("note").value`)));
  ok("the page heard nothing typed in the card", (await inPage(`window.pageHeard.length`)) === 0, JSON.stringify(await inPage(`window.pageHeard`)));

  await C.eval(`document.getElementById("add").click(), true`);
  const n1 = await waitFor(async () => { const b = await basket(); return b.length === 1 ? b : null; }, 5000);
  ok("Add to report puts one finding in the basket", !!n1);
  ok("the finding's address is the short one", n1 && n1[0].url === `${ORIGIN}/shop/page.html`, n1 && n1[0].url);
  ok("the finding is about the paragraph, as it was at the click", n1 && n1[0].kind === "element" && n1[0].target.role === "paragraph"
    && n1[0].target.name === "Visible words more words" && n1[0].coveredBy.length === 0, JSON.stringify(n1 && n1[0].target));
  ok("with a random id, the viewport and the browser", n1 && /^[0-9a-f-]{36}$/.test(n1[0].id) && n1[0].viewport[0] > 0 && /\d/.test(n1[0].browser),
    JSON.stringify(n1 && [n1[0].id, n1[0].viewport, n1[0].browser]));
  ok("the note is kept whole", n1 && n1[0].note === NOTE + "q");
  ok("the card closes itself after adding", !!(await waitFor(async () => !(await cardShown()), 4000)));

  // ---- Second finding: the button, with the full address opted in.
  let prev = C.target.id; C.close();
  await pick("#b");
  C = await card(prev);
  await C.eval(`document.getElementById("full").click(), true`);
  ok("ticking the box shows the full address", (await C.eval(`document.getElementById("address").textContent`)) === URL0);
  await C.eval(`document.getElementById("add").click(), true`);
  const n2 = await waitFor(async () => { const b = await basket(); return b.length === 2 ? b : null; }, 5000);
  ok("a second finding joins the basket", !!n2);
  ok("the opted-in address is kept whole", n2 && n2[1].url === URL0, n2 && n2[1].url);
  await waitFor(async () => !(await cardShown()), 4000);

  // ---- A card that has just added must not close the next card when its timer fires.
  prev = C.target.id; C.close();
  await pick("#t");
  C = await card(prev);
  await C.eval(`document.getElementById("add").click(), true`);
  await waitFor(async () => (await basket()).length === 3, 5000);
  prev = C.target.id; C.close();
  await pick("#b");          // within the first card's 1.2 seconds
  C = await card(prev);
  await sleep(2000);
  ok("an older card's timer does not close a newer card", (await cardShown()) && !!C);

  // ---- Every tab hears every card's word that it is done: finishing a card in one
  //      tab must not close the card open in another.
  const tab2 = await J(`/json/new?${encodeURIComponent(URL0)}`, { method: "PUT" });
  const P2 = conn(tab2.webSocketDebuggerUrl); await P2.ready; await P2.send("Runtime.enable");
  const inPage2 = async expr => val(await P2.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }));
  await waitFor(async () => (await inPage2(`document.readyState`)) === "complete");
  const tab2Id = (await inPop(`chrome.tabs.query({}).then(ts => ts.map(t => t.id))`)).find(id => id !== popTabId && id !== pageTabId);
  await P2.send("Page.bringToFront");
  await pick("#b", "left", tab2Id, P2, inPage2);
  ok("a card opens in a second tab", !!(await waitFor(async () => await inPage2(`!!document.querySelector("[data-bug-jar-ui]")`), 8000)));
  await P.send("Page.bringToFront");
  await C.eval(`document.getElementById("add").click(), true`);     // the first tab's card adds and closes
  await waitFor(async () => !(await cardShown()), 4000);
  await sleep(500);
  ok("finishing a card in one tab leaves the other tab's card open", (await inPage2(`!!document.querySelector("[data-bug-jar-ui]")`)) === true);
  await P2.send("Page.close").catch(() => {}); P2.close();
  await waitFor(async () => (await basket()).length === 4, 5000);
  prev = C.target.id; C.close();
  await pick("#b");
  C = await card(prev);

  // ---- The card moves by its title bar, and resizes by its grip, remembered.
  {
    const hostRect = () => inIso(`(() => { const h = [...document.querySelectorAll("[data-bug-jar-ui]")].find(h => chrome.dom.openOrClosedShadowRoot(h)?.querySelector("iframe")); const r = h.getBoundingClientRect(); return [r.left, r.top, r.width, r.right]; })()`);
    const before = await hostRect();
    const from = [before[0] + 60, before[1] + 15];
    await P.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from[0], y: from[1] });
    await P.send("Input.dispatchMouseEvent", { type: "mousePressed", x: from[0], y: from[1], button: "left", buttons: 1, clickCount: 1 });
    await P.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from[0] + 30, y: from[1] + 40, button: "left", buttons: 1 });
    await P.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: from[0] + 30, y: from[1] + 40, button: "left", buttons: 0, clickCount: 1 });
    const moved = await hostRect();
    ok("the frame takes the pointer again after the drag", (await inIso(`getComputedStyle(chrome.dom.openOrClosedShadowRoot([...document.querySelectorAll("[data-bug-jar-ui]")].find(h => chrome.dom.openOrClosedShadowRoot(h)?.querySelector("iframe"))).querySelector("iframe")).pointerEvents`)) === "auto");
    ok("dragging the title bar moves the card", Math.abs(moved[0] - (before[0] + 30)) < 2 && Math.abs(moved[1] - (before[1] + 40)) < 2, JSON.stringify([before, moved]));
    ok("the card's text is 16 px", (await C.eval(`getComputedStyle(document.body).fontSize`)) === "16px");
    await C.eval(`(() => { const g = document.getElementById("ui-resize-grip"); g.focus(); g.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })); g.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })); return true; })()`);
    const grown = await waitFor(async () => { const r = await hostRect(); return r[2] > moved[2] + 10 ? r : null; }, 3000);
    ok("the grip grows the card, its right edge kept", !!grown && Math.abs(grown[3] - moved[3]) < 2, JSON.stringify([moved, grown]));
    ok("and the size is kept for the next card", !!(await waitFor(async () => (await inIso(`chrome.storage.local.get("bugJarCardScale").then(s => s.bugJarCardScale)`)) === 1.1, 3000)));
  }

  // ---- The note's limit shows before anything is cut off.
  await C.eval(`document.getElementById("note").focus(), true`);
  await P.send("Input.insertText", { text: "x".repeat(4100) });
  ok("the note stops at its limit", (await C.eval(`document.getElementById("note").value.length`)) === 4000);
  ok("and says so", (await C.eval(`document.getElementById("count").textContent`)) === "4000 of 4000 characters",
    await C.eval(`document.getElementById("count").textContent`));

  // ---- Escape in the card closes it and adds nothing.
  await key("Escape", "Escape", 27);
  ok("Escape closes the card", !!(await waitFor(async () => !(await cardShown()), 3000)));
  ok("and adds nothing", (await basket()).length === 4);

  // ---- A page cannot open the card itself by its address.
  ok("the page cannot load the card from its fixed address",
    (await inPage(`fetch("chrome-extension://${extId}/bug-jar/card.html").then(() => "loaded", () => "refused")`)) === "refused");

  // ---- Ship from the panel, into Downloads.
  const version = await J("/json/version");
  const Br = conn(version.webSocketDebuggerUrl); await Br.ready;
  await Br.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: DL });
  // A bug caught on another site waits in the same jar: the download takes every site (Magnus).
  const other = (note, url = "https://other.example/x") => `Basket.add({ id: crypto.randomUUID(), kind: "page", note: ${JSON.stringify(note)}, found: new Date().toISOString(),
      url: ${JSON.stringify(url)}, host: new URL(${JSON.stringify(url)}).hostname, route: "/x", version: "t", browser: "t", viewport: [1, 1], target: null, coveredBy: [] })`;
  await inPop(other("from another site"));
  await inPop(other("remove me"));
  await inPop('document.querySelector("#report-open").click(),true');
  ok("six findings in the jar, from two sites", !!await waitFor(()=>inPop('document.querySelector("#report-total").textContent==="6" && document.querySelector("#report-site").options.length===2')));
  // Sophie's review: a bug caught while the panel is open waits; removing one must not let it in.
  await inPop(other("LATE", "https://private.test/x"));
  ok("a late catch shows the Refresh notice", !!await waitFor(()=>inPop('!document.querySelector("#report-update").hidden')));
  await inPop('(() => { const s = document.querySelector("#report-site"); s.value = "https://other.example"; s.dispatchEvent(new Event("change")); return true; })()');
  await inPop('[...document.querySelectorAll("#report-list article")].find(a => a.textContent.includes("remove me")).querySelector(".danger").click(), true');
  await waitFor(()=>inPop('![...document.querySelectorAll("#report-list article")].some(a => a.textContent.includes("remove me"))'));
  ok("after a removal the notice is still there", (await inPop('!document.querySelector("#report-update").hidden')) === true);
  ok("and the download counts the reviewed list, every site", (await inPop('document.querySelector("#report-export").textContent')) === "Download all (5)",
    await inPop('document.querySelector("#report-export").textContent'));
  // New words for a finding, kept as they are typed: the popup can vanish at any moment.
  const article = words => `[...document.querySelectorAll("#report-list article")].find(a => a.textContent.includes(${JSON.stringify(words)}))`;
  const press = (words, name) => inPop(`[...${article(words)}.querySelectorAll("button")].find(b => b.textContent.startsWith(${JSON.stringify(name)})).click(), true`);
  await press("from another site", "Edit");
  await waitFor(() => inPop('!!document.querySelector("#report-list textarea")'));
  await inPop(`(() => { const t = document.querySelector("#report-list textarea"); for (const v of ["from", "from another site, ed", "from another site, edited"]) { t.value = v; t.dispatchEvent(new Event("input")); } return true; })()`);
  const kept = await waitFor(async () => (await basket()).find(f => f.note === "from another site, edited"), 3000);
  ok("an edit is in the jar without pressing anything more", !!kept);
  ok("and nothing else about the finding has changed", kept && kept.route === "/x" && (await basket()).length === 6, JSON.stringify(kept));
  await inPop(`[...document.querySelectorAll("#report-list button")].find(b => b.textContent === "Done").click(), true`);
  ok("Done shows the new words", !!await waitFor(() => inPop(`!!${article("from another site, edited")} && !document.querySelector("#report-list textarea")`)));

  // From the jar to GitHub's own form. The tab is not opened here, only asked for.
  await inPop(`window.opened = [], chrome.tabs.create = async o => { opened.push(o.url); }, true`);
  await press("from another site, edited", "GitHub");
  ok("GitHub without a repository asks right there, on that finding, and opens nothing", !!await waitFor(() => inPop(`!!${article("from another site, edited")}.querySelector("form") && document.querySelectorAll("#reports form").length === 1 && !opened.length`)));
  ok("and all of the question can be seen, its button too", await inPop(`(() => { const l = document.querySelector("#report-list").getBoundingClientRect(), f = document.querySelector("#reports form").getBoundingClientRect(); return f.top >= l.top - 1 && f.bottom <= l.bottom + 1; })()`));
  const answer = async v => { await inPop(`(() => { const f = document.querySelector("#reports form"); f.querySelector("input").value = ${JSON.stringify(v)}; f.querySelector("button").click(); return true; })()`); await sleep(300); };
  await answer("not a repository");
  ok("a repository that isn't one is refused beside the field", await inPop('/owner.name/.test(document.querySelector("#reports form [role=alert]").textContent) && !opened.length') && !(await inPop('chrome.storage.local.get("reportRepos").then(s => s.reportRepos)')));
  await answer("https://github.com/a/b/issues");
  ok("the same press opens the form", await inPop('opened.length === 1 && opened[0].startsWith("https://github.com/a/b/issues/new?")'));
  ok("a pasted address is understood, and kept for this site only", JSON.stringify(await inPop('chrome.storage.local.get("reportRepos").then(s => s.reportRepos)')) === '{"https://other.example":"a/b"}');
  ok("the jar says where issues go", !!await waitFor(() => inPop('!document.querySelector("#report-github").hidden && /Issues go to a\\/b/.test(document.querySelector("#report-github").textContent)')));
  await inPop('document.querySelector("#report-github button").click(), true');
  await answer("a/c");
  ok("and Change shows the new place", !!await waitFor(() => inPop('/Issues go to a\\/c/.test(document.querySelector("#report-github").textContent) && opened.length === 1')));
  await inPop('document.querySelector("#report-github button").click(), true'); await answer("a/b");
  await inPop('opened.length = 0, true');
  await press("from another site, edited", "GitHub");
  const went = await waitFor(() => inPop('opened[0]'));
  ok("GitHub's form is opened with the person's words in it", went && went.startsWith("https://github.com/a/b/issues/new?") && new URL(went).searchParams.get("body").startsWith("> from another site, edited"), went);
  ok("and the finding stays in the jar", (await basket()).some(f => f.note === "from another site, edited"));
  await inPop('document.querySelector("#report-export").click(),true');

  const orgs = () => { try { return readdirSync(DL).filter(n => n.endsWith(".org")); } catch { return []; } };
  const got = await waitFor(async () => orgs().length === 1 ? orgs() : null, 10000);
  ok("Ship puts one .org file in Downloads", !!got, JSON.stringify((() => { try { return readdirSync(DL); } catch { return "no folder"; } })()));
  if (got) {
    const file = readFileSync(join(DL, got[0]), "utf8");
    ok("the file is named as an .org report", /^bug-jar-\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d\.org$/.test(got[0]), got[0]);
    ok("it holds the five reviewed findings, from both sites", (file.match(/^\*\*\* TODO /gm) || []).length === 5 && file.includes("\n* other.example\n") && file.includes("\n* 127.0.0.1\n"),
      String((file.match(/^\*\*\* TODO /gm) || []).length));
    ok("not the one removed, nor the late one", !file.includes("remove me") && !file.includes("LATE"));
    ok("the private code appears only where it was opted in", (file.match(new RegExp(SECRET, "g")) || []).length === 4 && file.includes(`:URL:      ${URL0}`) && file.includes(JSON.stringify(URL0)),
      `${(file.match(new RegExp(SECRET, "g")) || []).length} times`);
    ok("nothing typed into the page's form is in it", !file.includes(TYPED));
    ok("nothing from the editable area is in it", !file.includes(EDITED));
    ok("no hidden text is in it", !file.includes(HIDDEN));
    ok("the reporter's words are in it, made safe", file.includes("    First line") && file.includes("    ,* not a heading") && file.includes("    ,#+end_quoteq"));
    writeFileSync(join(S, "shipped.org"), file);
  }
  ok("only the late catch is left in the jar", (await inPop(`Basket.all().then(b => b.map(f => f.note).join())`)) === "LATE");
  await inPop(`Basket.all().then(b => Basket.remove(b))`);
  ok("download receipt", !!await waitFor(()=>inPop('document.querySelector("#report-status").textContent.includes("Download requested")')));
  await sleep(1100);   // the file name has seconds in it
  await inPop(`document.getElementById("report-again").click(), true`);
  ok("the last report can be downloaded again", !!(await waitFor(async () => orgs().length === 2, 10000)), JSON.stringify(orgs()));
  await inPop(`document.getElementById("report-forget").click(), true`);
  ok("and cleared", !!(await waitFor(async () => (await inPop(`document.getElementById("report-last").hidden && Basket.last().then(l => l.length === 0)`)), 3000)));

  // ---- Words that were refused are on the screen and not in the jar. No button may send the old
  //      ones, which the person has just taken out (Sophie, on 485d42d), and there is a way on.
  await inPop(`chrome.storage.local.set({ reportRepos: { "https://one.example": "a/b" }, reportBasket: ["one", "two"].map(n =>
      ({ id: n, url: "https://" + n + ".example/", host: n + ".example", note: n + " PRIVATE", target: null, found: new Date().toISOString() })) })`);
  const openJar = async () => { await inPop('document.querySelector("#report-back").click(), document.querySelector("#report-open").click(), true'); await sleep(400);
    await inPop('(() => { const s = document.querySelector("#report-site"); s.value = "https://one.example"; s.dispatchEvent(new Event("change")); return true; })()'); await sleep(200); };
  const typeIn = v => inPop(`(() => { const t = document.querySelector("#report-list textarea"); t.value = ${JSON.stringify(v)}; t.dispatchEvent(new Event("input")); return true; })()`);
  const says = () => inPop('document.querySelector("#report-status").textContent');
  await openJar();
  await press("one PRIVATE", "Edit");
  await waitFor(() => inPop('!!document.querySelector("#report-list textarea")'));
  await inPop(`window.copied = [], navigator.clipboard.writeText = async t => { copied.push(t); }, opened.length = 0, true`);
  await inPop(`Basket.all().then(b => (b[0].note = "one PRIVATE, changed elsewhere", chrome.storage.local.set({ reportBasket: b })))`);
  await typeIn("one");
  ok("words over a change nobody has seen are refused, and it says so", !!await waitFor(async () => /^Not saved/.test(await says())));
  const files = orgs().length;
  for (const b of ["GitHub", "Copy", "Done"]) { await inPop(`[...document.querySelectorAll("#report-list button")].find(x => x.textContent.startsWith("${b}")).click(), true`); await sleep(200); }
  for (const b of ["report-copy", "report-export"]) { await inPop(`document.getElementById("${b}").click(), true`); await sleep(200); }
  await inPop('(() => { const s = document.querySelector("#report-site"); s.value = "https://two.example"; s.dispatchEvent(new Event("change")); return true; })()'); await sleep(200);
  ok("after that nothing is sent, copied or downloaded", await inPop("!opened.length && !copied.length") && orgs().length === files && (await basket()).length === 2);
  ok("the words stay in view, and so does the warning", await inPop('document.querySelector("#report-list textarea")?.value === "one" && document.querySelector("#report-site").value === "https://one.example"') && /^Not saved/.test(await says()), await says());
  await openJar();
  if (!await inPop('!!document.querySelector("#report-list textarea")')) await press("one PRIVATE, changed elsewhere", "Edit");
  await waitFor(() => inPop('!!document.querySelector("#report-list textarea")'));
  await typeIn("one");
  ok("opened again, the jar takes the words", !!await waitFor(async () => await says() === "Saved.") && (await basket())[0].note === "one", await says());
  await inPop(`[...document.querySelectorAll("#report-list button")].find(x => x.textContent.startsWith("GitHub")).click(), true`);
  const after = await waitFor(() => inPop("opened[0]"));
  ok("and only those go to GitHub", after && !/PRIVATE/.test(after) && new URL(after).searchParams.get("body").startsWith("> one"), after);
  await inPop(`chrome.storage.local.remove(["reportBasket", "reportRepos"])`);

  // ---- The basket takes one page's changes one at a time.
  const f1 = `{ id: "c1", tool: "t" }`, f2 = `{ id: "c2", tool: "t" }`, f3 = `{ id: "c3", tool: "t" }`;
  const both = await inPop(`Promise.all([Basket.add(${f1}), Basket.add(${f2})]).then(r => r.map(x => x.count).sort().join())`);
  ok("two adds at once both land", both === "1,2" && (await inPop(`Basket.all().then(b => b.map(f => f.id).sort().join())`)) === "c1,c2", both);

  // ---- Sophie's retry: the basket is full, the full address ticked, and Add refused; then the
  //      basket is emptied, the box unticked, and Add tried again. What is shown is what is saved.
  await inPop(`chrome.storage.local.set({ reportBasket: Array(200).fill({ id: "filler" }) })`);
  await pick("#b");
  let R = await card();
  await R.eval(`document.getElementById("full").click(); document.getElementById("add").click(); true`);
  ok("a full basket refuses the Add", !!(await waitFor(() => R.eval(`document.body.innerText.includes("jar is full")`), 5000)));
  await inPop(`chrome.storage.local.remove("reportBasket")`);
  await R.eval(`document.getElementById("full").click(), true`);
  ok("unticking shows the short address again", (await R.eval(`document.getElementById("address").textContent`)) === `${ORIGIN}/shop/page.html`);
  await R.eval(`document.getElementById("add").click(), true`);
  const retry = await waitFor(async () => { const b = await basket(); return b.length === 1 ? b : null; }, 5000);
  ok("and the short address is what is saved", retry && retry[0].url === `${ORIGIN}/shop/page.html`, retry && retry[0].url);
  await waitFor(async () => !(await cardShown()), 4000);
  await inPop(`chrome.storage.local.remove("reportBasket")`);

  // ---- A storage write that fails leaves Add ready to try again.
  await pick("#b");
  R = await card();
  await R.eval(`(() => { const real = chrome.storage.local.set.bind(chrome.storage.local); let once = true;
      chrome.storage.local.set = (...a) => once ? (once = false, Promise.reject(new Error("quota"))) : real(...a); return true; })()`);
  await R.eval(`document.getElementById("add").click(), true`);
  ok("a failed save says so", !!(await waitFor(() => R.eval(`document.getElementById("status").textContent.startsWith("Could not save it")`), 5000)));
  ok("and leaves Add ready", (await R.eval(`document.getElementById("add").disabled`)) === false);
  await R.eval(`document.getElementById("add").click(), true`);
  ok("the second try saves it", !!(await waitFor(async () => (await basket()).length === 1, 5000)));
  await waitFor(async () => !(await cardShown()), 4000);
  await inPop(`chrome.storage.local.remove("reportBasket")`);

  // ---- The hand-over is bound to the card in the tab that offered it, and happens once.
  const offered = await inIso(`chrome.runtime.sendMessage({ type: "report-offer", payload: { x: 1 } })`);
  ok("the worker takes an offer", !!(offered && /^[0-9a-f]{32}$/.test(offered.token)));
  ok("a content script cannot claim it", (await inIso(`chrome.runtime.sendMessage({ type: "report-claim", token: ${JSON.stringify(offered && offered.token)} })`)) == null);
  ok("nor can another extension page", (await inPop(`chrome.runtime.sendMessage({ type: "report-claim", token: ${JSON.stringify(offered && offered.token)} })`)) == null);
  await inIso(`chrome.runtime.sendMessage({ type: "report-drop", token: ${JSON.stringify(offered && offered.token)} }), true`);

  // ---- In a narrow window the card still fits.
  await P.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 640, deviceScaleFactor: 1, mobile: false });
  await pick("#b");
  R = await card();
  const box = await inIso(`(() => { const r = chrome.dom.openOrClosedShadowRoot(document.querySelector("[data-bug-jar-ui]")).querySelector("iframe").getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom, innerWidth, innerHeight]; })()`);
  await inPop(`armTab(${pageTabId})`);
  const notice = await inShield(`r => { const q = r.querySelector(".notice").getBoundingClientRect(); return [q.left, q.right, innerWidth]; }`);
  ok("in a narrow window the notice fits too", notice && notice[0] >= 0 && notice[1] <= notice[2], JSON.stringify(notice));
  await key("Escape", "Escape", 27);
  ok("in a narrow window the card fits", box && box[0] >= 0 && box[1] <= box[4] && box[2] >= 0 && box[3] <= box[5], JSON.stringify(box));
  R.closeCard();
  await waitFor(async () => !(await cardShown()), 4000);
  await P.send("Emulation.clearDeviceMetricsOverride");

  // ---- Awkward targets: what lies on top, what cannot be clicked, frames, empty space.
  async function look(sel, button = "left") {
    await pick(sel, button);
    const c = await card();
    if (!c) return null;
    c.choices = await c.eval(`[...document.querySelectorAll("#choices label")].map(l => l.textContent.trim() + (l.querySelector("input").checked ? " [x]" : ""))`);
    c.seen = await c.eval(`document.getElementById("seen").textContent`);
    return c;
  }
  async function shut(c) { if (!c) return; c.closeCard(); await waitFor(async () => !(await cardShown()), 4000); c.close(); }

  await inPage(`window.pageClicks.length = 0`);
  let L = await look("#under");
  ok("a banner over a button: both layers offered, the top one chosen", L && L.choices.join(" | ") === 'generic "Accept cookies" · on top [x] | button "Under" | The whole page',
    L && L.choices.join(" | "));
  await L.eval(`document.querySelector('#choices input[value="1"]').click(), true`);
  ok("choosing the button underneath says what covered it", (await L.eval(`document.getElementById("seen").textContent`)).includes('Covered by generic "Accept cookies"'));
  await L.eval(`document.getElementById("add").click(), true`);
  const under = await waitFor(async () => { const b = await basket(); return b.length === 1 ? b[0] : null; }, 5000);
  ok("and the finding keeps both", under && under.target.name === "Under" && under.coveredBy.map(c => c.name).join() === "Accept cookies", JSON.stringify(under));
  await waitFor(async () => !(await cardShown()), 4000); L.close();
  await inPop(`chrome.storage.local.remove("reportBasket")`);

  L = await look("#dis");
  ok("a disabled button can be picked, and says so", L && L.choices[0] === 'button "Disabled one" · disabled [x]', L && L.choices.join(" | "));
  await shut(L);
  L = await look("#fr");
  if (!L) console.log("frame pick: still armed?", await inIso(`ReportKit.armed`), "| what is at the point:",
    await inIso(`(() => { const r = document.getElementById("fr").getBoundingClientRect(); return document.elementsFromPoint(r.x + 8, r.y + r.height / 2).map(e => e.id || e.tagName).join(); })()`));
  ok("a frame from elsewhere is named by its origin", L && L.choices[0] === `frame "a frame from ${new URL(FRAME).origin}" [x]`, L && L.choices.join(" | "));
  ok("and the card says its inside is not seen", L && L.seen.includes("what is inside it is not seen"), L && L.seen);
  await shut(L);
  ok("the page heard none of these picks", (await inPage(`window.pageClicks.length`)) === 0, JSON.stringify(await inPage(`window.pageClicks`)));

  // Empty space: the report is about the page. A point inside the view, which is
  // smaller than the window.
  const corner = await inPage(`[innerWidth - 20, innerHeight - 20]`);
  ok("the empty corner really is empty", (await inPage(`document.elementsFromPoint(${corner[0]}, ${corner[1]}).map(e => e.tagName).join()`)) === "HTML" || (await inPage(`document.elementsFromPoint(${corner[0]}, ${corner[1]}).map(e => e.tagName).join()`)) === "BODY,HTML",
    await inPage(`document.elementsFromPoint(${corner[0]}, ${corner[1]}).map(e => e.tagName).join()`));
  await inPop(`armTab(${pageTabId})`);
  for (const type of ["mousePressed", "mouseReleased"]) await P.send("Input.dispatchMouseEvent", { type, x: corner[0], y: corner[1], button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
  L = await card();
  ok("a click on empty space is about the whole page", L && (await L.eval(`document.querySelector("#choices input:checked").value`)) === "-1");
  await shut(L);

  // A web app's wrapper fills the whole view: a click on its empty part is about the page too.
  await inPage(`(() => { const d = document.createElement("div"); d.id = "app"; d.style.cssText = "position:fixed;inset:0;z-index:1"; document.body.append(d); return true; })()`);
  await inPop(`armTab(${pageTabId})`);
  await inPage(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
  for (const type of ["mousePressed", "mouseReleased"]) await P.send("Input.dispatchMouseEvent", { type, x: corner[0], y: corner[1], button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
  ok("and the wrapper is what lies there", (await inIso(`ReportKit.layersAt(${corner[0]}, ${corner[1]}).map(e => e.id).join()`)) === "app");
  L = await card();
  ok("a click on an app's empty wrapper is about the whole page", L && (await L.eval(`document.querySelector("#choices input:checked").value`)) === "-1",
    L && JSON.stringify(await L.eval(`[...document.querySelectorAll("#choices label")].map(l => l.textContent)`)));
  await shut(L);
  await inPage(`document.getElementById("app").remove(), true`);

  // Sophie's column: a tall aside, mostly below the view, is still a column.
  await inPage(`(() => { const d = document.createElement("aside"); d.id = "col"; d.textContent = "Column";
      d.style.cssText = "position:absolute;left:50%;top:0;width:30vw;height:400vh;z-index:2;background:#eef"; document.body.append(d); return true; })()`);
  const colAt = await inPage(`(() => { const r = document.getElementById("col").getBoundingClientRect(); return [r.left + 20, innerHeight - 40]; })()`);
  await inPop(`armTab(${pageTabId})`);
  await inPage(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
  for (const type of ["mousePressed", "mouseReleased"]) await P.send("Input.dispatchMouseEvent", { type, x: colAt[0], y: colAt[1], button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
  L = await card();
  ok("a column taller than the view is still a column, not the page", L && (await L.eval(`document.querySelector("#choices input:checked").value`)) === "0",
    L && JSON.stringify(await L.eval(`[...document.querySelectorAll("#choices label")].map(l => l.textContent)`)));
  await shut(L);
  await inPage(`document.getElementById("col").remove(), true`);

  // What lies under the notice can be the very thing to report (Magnus, slashdot.org, 2026-12-31).
  await inPage(`(() => { const b = document.createElement("button"); b.id = "under-notice"; b.textContent = "Thought Leadership";
      b.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:5"; document.body.append(b); window.pageClicks.length = 0; return true; })()`);
  await inPop(`armTab(${pageTabId})`);
  const seenAs = () => inShield(`r => getComputedStyle(r.querySelector(".notice")).visibility`);
  ok("the notice is there when picking starts", (await seenAs()) === "visible");
  const underAt = await inPage(`(() => { const r = document.getElementById("under-notice").getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  await P.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: underAt[0], y: underAt[1] });
  ok("it steps aside for the pointer", !!await waitFor(async () => (await seenAs()) === "hidden", 2000));
  await P.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: underAt[0], y: underAt[1] + 300 });
  ok("and comes back", !!await waitFor(async () => (await seenAs()) === "visible", 2000));
  for (const type of ["mousePressed", "mouseReleased"]) await P.send("Input.dispatchMouseEvent", { type, x: underAt[0], y: underAt[1], button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
  L = await card();
  ok("a button under the notice can be reported, even without a move first", L && /button "Thought Leadership"/.test(await L.eval(`document.querySelector("#choices label").textContent`)),
    L && await L.eval(`document.querySelector("#choices").textContent`));
  await shut(L);
  await inPage(`document.getElementById("under-notice").remove(), true`);

  // The whole page is chosen in the popup, and nothing has to be pointed at.
  await inPop(`chrome.tabs.sendMessage(${pageTabId}, { type: "report-page" }, { frameId: 0 })`);
  L = await card();
  ok("the popup's whole-page report opens a card about the page alone", L && (await L.eval(`[...document.querySelectorAll("#choices input")].map(i => i.value + (i.checked ? "x" : "")).join()`)) === "-1x");
  ok("and leaves nothing armed", (await inIso(`ReportKit.armed`)) === false);
  await shut(L);
  ok("the page heard none of it", await inPage("window.pageClicks.length === 0"), await inPage("window.pageClicks.join()"));

  // ---- Sophie's rerender: a page that removes the card before it loads. The finding,
  //      private address and all, must not be left behind.
  await inIso(`window.__said = []; { const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = (m, ...a) => { __said.push(m && m.type); return send(m, ...a); }; } true`);
  await inPage(`new MutationObserver(() => document.querySelector("[data-bug-jar-ui]")?.remove()).observe(document.body, { childList: true }), true`);
  await pick("#b");
  await sleep(1500);
  const keys = await inIso(`chrome.storage.local.get(null).then(s => Object.keys(s))`);
  ok("abandoned offer is not persisted", !keys.some(k=>k.startsWith("reportPending:")) && !JSON.stringify(await inIso("chrome.storage.local.get(null)")).includes(SECRET));

  // ---- A strict page, with its own frames forbidden, still gets the card.
  await P.send("Page.navigate", { url: `${ORIGIN}/strict/page.html` });
  P.events.length = 0;
  await waitFor(async () => (await inPage(`location.pathname`)) === "/strict/page.html" && (await inPage(`document.readyState`)) === "complete");
  iso = await isolated();
  await inPop(`armTab(${pageTabId})`);
  ok("a page that forbids inline styles still shows the bug pointer", /^url\("data:image/.test(await inShield(`r => getComputedStyle(r.querySelector(".shield")).cursor`) || ""));
  await key("Escape", "Escape", 27);
  await pick("#t");
  const strict = await card();
  ok("a page that forbids frames still gets the card", !!strict && (await strict.eval(`document.body.innerText`)).includes("Visible words"));

  // ---- Which one of several alike, and what the code calls the things beside it.
  await P.send("Page.navigate", { url: `${ORIGIN}/rows` });
  P.events.length = 0;
  await waitFor(async () => (await inPage(`location.pathname`)) === "/rows" && (await inPage(`document.readyState`)) === "complete");
  iso = await isolated();
  const picked1 = async sel => { await inPop(`armTab(${pageTabId})`); await pick(sel); const c = await card(); const r = { seen: await c.eval(`document.getElementById("seen").textContent`), all: await c.eval(`document.body.textContent`), data: JSON.parse(await c.eval(`document.getElementById("exact").textContent`)) }; c.closeCard(); await waitFor(async () => !(await cardShown()), 4000); return r; };
  const third = await picked1("#d3"), t3 = third.data.target;
  ok("it counts as the source does, and says how many are hidden", JSON.stringify(t3.which) === '{"number":3,"of":4,"hidden":1}' && third.seen.includes("Which: number 3 of 4 alike on the page, 1 of them hidden"), JSON.stringify(t3));
  ok("and what the code calls it", t3.code === "[data-testid=delete-row]", t3.code);
  ok("the neighbours, by kind only", t3.near?.before === "button" && t3.near?.after === "button", JSON.stringify(t3.near));
  ok("no name from the row or from a neighbour comes along", !/PERSON/.test(third.all), third.all.match(/.{40}PERSON.{10}/s)?.[0]);
  const save = (await picked1(".save")).data.target;
  ok("the only one of its name has no number", !("which" in save) && save.near?.before === null && save.near?.after === "table", JSON.stringify(save));
  ok("and its place among its own kind", JSON.stringify(t3.place) === '{"number":2,"of":3,"in":"td"}', JSON.stringify(t3.place));
  const li = await picked1("#i1"), i1 = li.data.target;
  ok("first in a list where no two say the same", JSON.stringify(i1.place) === '{"number":1,"of":3,"in":"ul"}' && !("which" in i1), JSON.stringify(i1));
  ok("a neighbour from outside the list is said to be that", i1.near.before === "(outside) table" && i1.near.after === "li", JSON.stringify(i1.near));
  ok("no class of a neighbour or a parent comes along", !/ncoeY|TooCGb|mvUURb|saveButton/.test(JSON.stringify([i1.near, i1.place])), JSON.stringify(i1));
  ok("a form field has its name", (await picked1("#mail")).data.target.code === "[name=email]");
  ok("a name that is not a code word is left out", !("code" in (await picked1("#code")).data.target));

  // Sophie's review of 0686712: a name can sit in an id, a test id or a form name.
  await inPage(`document.body.innerHTML = '<div class="KariNordmann" id="KariNordmann"><button data-testid="Alice-Smith" role="Bob">View</button><button id="pick">Delete</button><input name="EveJones" type="email" class="EveJones" id="EveJones"></div>';
    for (let i = 0; i < 2; i++) document.body.appendChild(document.createElement("x-row")).attachShadow({ mode: "open" }).innerHTML = "<button>Save</button><button>Save</button>"; true`);
  const del = (await picked1("#pick")).data.target;
  ok("no name comes along from what a neighbour or the parent is called", !/Alice|Eve|Bob|Kari/.test(JSON.stringify([del.near, del.place])) && del.near.before === "button" && del.near.after === "input[type=email]" && del.place.in === "div", JSON.stringify(del));
  await inPage(`document.body.insertAdjacentHTML("afterbegin", '<kari-nordmann><alice-smith>View</alice-smith><button id="odd" data-testid="delete-row">Delete</button><bobjones>More</bobjones></kari-nordmann>'), true`);
  const odd = (await picked1("#odd")).data.target;
  ok("nor from a tag that is not HTML's own, with or without a hyphen", odd.near.before === "another element" && odd.near.after === "another element" && !/alice|bob|kari/i.test(JSON.stringify([odd.near, odd.place])), JSON.stringify(odd));
  ok("and what one points at keeps its test id", odd.code === "[data-testid=delete-row]");
  await inPage(`document.body.insertAdjacentHTML("afterbegin", '<ul><li id="glue">Twin text<ol><li>Deep <b>al</b>pha</li><li>beta</li></ol>one<br>two <span style="display:inline-block">H</span><span style="display:inline-block">i</span><table><tr><td>Sum</td><td>100</td></tr></table><p>co<br hidden>de co<br style="display:none">de</p></li></ul>'), true`);
  const glue = (await inIso(`ReportKit.describe(document.getElementById("glue")).text`));
  ok("a new block, cell or line gets a space; a word cut up for show, or by a line break that is not shown, does not", glue === "Twin text Deep alpha beta one two Hi Sum 100 code code", JSON.stringify(glue));
  await pick("#pick"); const whole = await card();
  const onlyPage = JSON.parse(await whole.eval(`document.querySelector('#choices input[value="-1"]').click(); document.getElementById("exact").textContent`));
  ok("switching to the whole page drops it all", onlyPage.target === null && !/Alice|Eve|Kari|near|which/.test(JSON.stringify(onlyPage)));
  whole.closeCard(); await waitFor(async () => !(await cardShown()), 4000);
  const saves = await inIso(`[...document.querySelectorAll("x-row")].map(x => ReportKit.describe(x.shadowRoot.lastChild).which)`);
  ok("alike in two components: it says in which one", JSON.stringify(saves) === JSON.stringify([1, 2].map(number => ({ number: 2, of: 2, component: { number, of: 2 } }))), JSON.stringify(saves));
  ok("a colon in a tag stops nothing", (await inIso(`(() => { const e = document.body.appendChild(document.createElement("x:widget")); try { return ReportKit.describe(e).tag; } catch (err) { return err.message; } })()`)) === "x:widget");

  // ---- On top of a real dialog: the browser draws a modal over every z-index, and everything outside it is dead.
  const goTo = async path => {
    await P.send("Page.navigate", { url: ORIGIN + path });
    P.events.length = 0;
    await waitFor(async () => (await inPage(`location.pathname`)) === path && (await inPage(`document.readyState`)) === "complete");
    iso = await isolated();
  };
  // Where the card's note is on the page, from the frame's own place and the field's place in it.
  const noteAt = async c => {
    const f = await inIso(`(() => { const h = [...document.querySelectorAll("[data-bug-jar-ui]")].map(h => chrome.dom.openOrClosedShadowRoot(h)?.querySelector("iframe")).find(Boolean); const r = h.getBoundingClientRect(); return [r.x, r.y]; })()`);
    const t = await c.eval(`(() => { const r = document.querySelector("textarea").getBoundingClientRect(); return [r.x + 30, r.y + 12]; })()`);
    return [f[0] + t[0], f[1] + t[1]];
  };
  const clickNote = async c => {
    const [x, y] = await noteAt(c);
    await c.eval(`document.querySelector("textarea").blur()`);
    for (const type of ["mousePressed", "mouseReleased"]) await P.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
    await sleep(150);
    return c.eval(`document.activeElement === document.querySelector("textarea")`);
  };
  await goTo("/dialog");
  await inPop(`armTab(${pageTabId})`);
  await sleep(200);
  ok("over a dialog, the line that says what to do is drawn on top", await inIso(`(() => { const h = document.querySelector("[data-bug-jar-ui]"); return !!h && h.matches(":popover-open"); })()`) === true);
  await pick("#inside");
  const onTop = await card();
  ok("a press inside a dialog picks what is there", !!onTop && JSON.parse(await onTop.eval(`document.getElementById("exact").textContent`)).target?.name === "Send it", onTop && await onTop.eval(`document.getElementById("exact").textContent`));
  ok("the note on the card can be clicked over an open dialog", await clickNote(onTop));
  ok("and the page's own dialog is still open under it", await inPage(`document.getElementById("d").open`) === true);
  const cardBox = await inIso(`(() => { const r = [...document.querySelectorAll("[data-bug-jar-ui]")].map(h => chrome.dom.openOrClosedShadowRoot(h)?.querySelector("iframe")).find(Boolean).getBoundingClientRect(); return [r.width, r.height, r.x >= 0, r.right <= innerWidth, r.bottom <= innerHeight]; })()`);
  ok("the card has its size there, and is on the screen", cardBox[0] > 400 && cardBox[1] > 400 && cardBox[2] && cardBox[3] && cardBox[4], JSON.stringify(cardBox));
  await onTop.eval(`document.querySelector("textarea").value = "kept"`);
  await inPage(`document.getElementById("d").close(), true`);
  await sleep(200);
  ok("when the page closes its dialog, the note is kept", await cardShown() && await onTop.eval(`document.querySelector("textarea").value`) === "kept");
  onTop.closeCard();
  ok("closing the card gives the page back", !!(await waitFor(async () => !(await cardShown()), 4000)) && await inPage(`document.elementFromPoint(20, 20)?.closest("#under-it") !== null`) === true);

  // Closed with Esc over a dialog, the keyboard is back where it was (Sophie's review).
  for (const round of [1, 2]) {
    await goTo("/dialog");
    await inPage(`document.getElementById("inside").focus(), true`);
    await pick("#inside");
    const c = await card();
    await clickNote(c);
    await key("Escape", "Escape", 27);
    const gone = !!(await waitFor(async () => !(await cardShown()), 4000));
    const now = await inPage(`JSON.stringify([document.activeElement?.id, document.hasFocus(), document.getElementById("d").open])`);
    ok(`Esc in the card gives the dialog its focus back (${round})`, gone && now === '["inside",true,true]', `gone=${gone} ${now}`);
  }
  // One card after another over the same dialog: the first one's end is not the second one's.
  await pick("#inside"); const first = await card(); first.closeCard(); await waitFor(async () => !(await cardShown()), 4000);
  await pick("#inside"); const second = await card(first.target.id); await sleep(400);
  ok("a card opened right after another stays", !!second && await cardShown());
  if (second) second.closeCard(); await waitFor(async () => !(await cardShown()), 4000);

  // ---- A page that lets in only frames that say they may be there.
  for (const path of ["/coep-require-corp", "/coep-credentialless"]) {
    await goTo(path);
    await pick("#b");
    const c = await card();
    ok(`the card has its words on a page with ${path.slice(6)}`, !!c && (await c.eval(`document.body.innerText`)).includes("Buy") && await clickNote(c));
    if (c) c.closeCard();
    await waitFor(async () => !(await cardShown()), 4000);
  }

  Q.close(); Br.close(); P.close();
} catch (e) {
  failed = true;
  out.push(`FAIL  ${e.message}`); console.log(`FAIL  ${e.message}`);
} finally {
  chrome.kill("SIGKILL");
  server.close();
}
clearTimeout(watchdog);
const fails = out.filter(l => l.startsWith("FAIL")).length;
console.log(`\n${out.filter(l => l.startsWith("PASS")).length} passed, ${fails} failed   (card picture and shipped file: ${S})`);
process.exit(fails || failed ? 1 : 0);
