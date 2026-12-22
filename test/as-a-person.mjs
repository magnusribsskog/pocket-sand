// Pocket Sand, used the way a person uses it: the real extension in Chromium,
// a mouse that travels, keys that take their time, and a verdict from what is
// on the screen. The other suites check the inside; this one walks a checklist.
//
//   NODE_PATH=/path/to/node_modules node test/as-a-person.mjs SHOTS [H1 H3 ...]
//
//   SHOTS     a folder for one screenshot or more at each step; look at them, the verdicts are not everything
//   CHROME    a Chromium that allows --load-extension (see find-chrome.mjs)
//   EXT       another copy of extension/, for example an older version, to see a step fail
//   OFFLINE=1 leaves out the public sites
//   WATCH     a module exporting watch(page) -> { missed() -> { text }, stop() }: says what came and went between looks
//
// Needs playwright-core. Always headless. About nine minutes, six with OFFLINE=1.
//
// PASS, FAIL, or CAN'T TELL where a machine is no judge. Three things are
// never done as a person does them, because headless Chromium has no window
// frame: the item in the browser's own right-click menu (the right-click is
// real, the choice is handed to the extension as Chrome would), the toolbar
// button (the real popup is opened by the extension), and the window switch in H2.
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromePath } from "./find-chrome.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const [shots, ...only] = process.argv.slice(2);
if (!shots) { console.error("usage: node test/as-a-person.mjs SHOTS [H1 H2 ...]"); process.exit(2); }
mkdirSync(shots, { recursive: true });
const EXT = resolve(process.env.EXT || join(dirname(fileURLToPath(import.meta.url)), "..", "extension"));
const watcher = process.env.WATCH ? await import(pathToFileURL(resolve(process.env.WATCH))) : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const between = (a, b) => a + Math.random() * (b - a);

// ── Pages ───────────────────────────────────────────────────────────────────
const html = body => `<!DOCTYPE html><meta charset="utf-8"><title>Shop</title><style>body{font:18px system-ui;margin:30px;max-width:1000px}button,input{font:inherit;padding:8px 16px}b{font-size:26px}.r{position:absolute;left:640px}</style>${body}`;
const PAGES = {
  "/plain": html(`<h1>Harvest</h1><p><button id="go" onclick="n.textContent = +n.textContent + 1">Pick an apple</button> <b id="n">0</b> apples</p>`),
  "/focus": html(`<h1>Guest book</h1><p><button id="go" onclick="n.textContent = +n.textContent + 1; who.focus()">Sign again</button> <b id="n">0</b> times</p><p class="r" style="top:40px">Your name <input id="who"></p>`),
  "/two": html(`<h1>Harvest</h1><p><button id="go" onclick="n.textContent = +n.textContent + 1">Pick an apple</button> <b id="n">0</b> apples</p>
    <p style="margin-top:120px"><button id="go2" onclick="m.textContent = +m.textContent + 1">Pick a pear</button> <b id="m">0</b> pears</p>
    <p class="r" style="top:420px" id="sum">Total: 12 baskets, which is wrong</p><button class="r" style="top:480px" id="pay" onclick="this.textContent = 'You pressed Pay'">Pay</button>`),
  "/low": html(`<h1>Harvest</h1><button id="go" style="position:fixed;left:60px;bottom:12px">Pick an apple</button>`),
  "/rocket": html(`<h1>Rocket</h1><p><a id="go" href="/arrived">Launch</a></p><p class="r" style="top:60px">Fuel: <b id="fuel">0</b></p>
    <script>setInterval(() => { fuel.textContent = +fuel.textContent + 1; go.href = "/arrived?fuel=" + fuel.textContent; }, 1500)</script>`),
  "/gate": html(`<h1>Gate</h1><p><a id="go" href="#in" onclick="(sign.textContent === 'OPEN' ? open_ : shut).textContent++">Go through</a></p>
    <p class="r" style="top:60px">The gate is <b id="sign">CLOSED</b></p><p class="r" style="top:120px">Clicks while open <b id="open_">0</b>, while closed <b id="shut">0</b></p>
    <script>setInterval(() => { sign.textContent = sign.textContent === "OPEN" ? "CLOSED" : "OPEN"; }, 4000)</script>`),
  "/video": html(`<div id="app"></div><script>
    const draw = () => { const v = new URLSearchParams(location.search).get("v") || "a"; app.innerHTML = "<h1>Film " + v + "</h1><p>About film " + v + "</p><p class=r style=top:300px><a href='/video?v=" + (v === "a" ? "b" : "a") + "' id=next>Next film</a></p>"; };
    document.addEventListener("click", e => { const a = e.target.closest("a"); if (a) { e.preventDefault(); history.pushState({}, "", a.href); draw(); } }); onpopstate = draw; draw();</script>`),
};
const server = createServer((q, r) => { const u = new URL(q.url, "http://x"); r.setHeader("content-type", "text/html");
  r.end(u.pathname === "/arrived" ? html(`<h1>Arrived</h1><p>You launched with fuel <b id="with">${+u.searchParams.get("fuel")}</b></p>`) : PAGES[u.pathname] || ""); });
await new Promise(r => server.listen(0, "127.0.0.1", r));
const HOME = `http://127.0.0.1:${server.address().port}`;

// ── A browser and a pair of hands ───────────────────────────────────────────
const downloads = mkdtempSync(join(tmpdir(), "ps-person-"));
const context = await chromium.launchPersistentContext("", { headless: true, executablePath: chromePath(), viewport: null, locale: "en-US",
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--no-sandbox", "--disable-gpu", "--mute-audio", "--window-size=1280,900"] });
const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker", { timeout: 20000 });
const browserCdp = await context.browser().newBrowserCDPSession();
await browserCdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
let page = context.pages()[0], ff = null, at = [640, 450], pictures = 0, looks = 0, step = "";

async function open(url) {
  if (ff) { await ff.stop(); ff = null; }
  await page.goto("about:blank"); await sleep(400);      // every step starts without clickers; a page saves its own as it is left
  await worker.evaluate(async () => { const all = await chrome.storage.local.get(null); await chrome.storage.local.remove(Object.keys(all).filter(k => k.startsWith("mt:"))); });
  if (watcher) ff = await watcher.watch(page);
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
  await sleep(1200);
}
async function moveTo([x, y]) {
  const from = at, bend = between(-25, 25), n = 14 + Math.round(Math.hypot(x - from[0], y - from[1]) / 45);
  for (let i = 1; i <= n; i++) { const t = i / n, e = t * t * (3 - 2 * t);
    await page.mouse.move(from[0] + (x - from[0]) * e + bend * Math.sin(Math.PI * t), from[1] + (y - from[1]) * e); await sleep(between(6, 18)); }
  at = [x, y];
}
async function press(button = "left") { await sleep(between(80, 200)); await page.mouse.down({ button }); await sleep(between(50, 110)); await page.mouse.up({ button }); await sleep(between(150, 300)); }
const visible = sel => page.locator(sel).locator("visible=true").first();
async function spot(target, part = 0.5) { const b = await (typeof target === "string" ? visible(target) : target).boundingBox({ timeout: 8000 }); if (!b) throw new Error(`cannot see ${target}`);
  return [b.x + b.width * part, b.y + b.height / 2]; }
async function click(target, button, part) { const p = await spot(target, part), [w, h] = await page.evaluate(() => [innerWidth, innerHeight]);
  if (p[0] < 0 || p[1] < 0 || p[0] > w || p[1] > h) throw new Error(`${target} is off the screen, at ${p.map(Math.round)} in a window of ${w} by ${h}`);
  await moveTo(p); await press(button); }
async function type(text) { for (const k of text) { await page.keyboard.press(k === " " ? "Space" : k, { delay: between(30, 90) }); await sleep(between(60, 190)); } }
const key = async k => { await sleep(between(120, 250)); await page.keyboard.press(k, { delay: 60 }); await sleep(200); };
const shows = async sel => (await visible(sel).count()) > 0;
const words = async sel => (await shows(sel)) ? (await visible(sel).innerText()).replace(/\s+/g, " ").trim() : "";
const value = sel => visible(sel).inputValue();
const number = async sel => +await words(sel);
async function picture(name) { const f = join(shots, `${String(++pictures).padStart(2, "0")}-${step}-${name}.png`); await page.screenshot({ path: f, timeout: 20000 }).catch(e => console.log("      (no picture: " + e.message.split("\n")[0] + ")")); }
const wait = async (f, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await Promise.resolve().then(f).catch(() => null); if (v) return v; await sleep(100); } return null; };

// Right-click, then the item in Chrome's own menu.
async function menu(target, item = "mt-place", part = 0.5) {
  await click(target, "right", part); await sleep(500);
  await worker.evaluate(async id => { const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    chrome.contextMenus.onClicked.dispatch({ menuItemId: id, frameId: 0, editable: false, pageUrl: t.url }, t); }, item);
  if (item === "mt-place" && !await wait(() => shows(".panel"))) throw new Error("no panel came up after Place Clicker-Icon");
  await sleep(500);
}
const icon = n => page.locator("#pocket-sand-root .icon").nth(n);
const openPanel = async (n = 0) => { await moveTo(await spot(icon(n))); await sleep(400); await click(icon(n), "right"); await wait(() => shows(".panel")); await sleep(400); };

// The real popup, with its own mouse.
async function popup() {
  await worker.evaluate(() => chrome.action.openPopup());
  const t = await wait(async () => (await browserCdp.send("Target.getTargets")).targetInfos.find(t => t.url.endsWith("/popup.html")));
  if (!t) throw new Error("the popup did not open");
  const { sessionId } = await browserCdp.send("Target.attachToTarget", { targetId: t.targetId, flatten: false });
  let id = 0; const pending = new Map(), heard = e => { if (e.sessionId !== sessionId) return; const m = JSON.parse(e.message); pending.get(m.id)?.(m); pending.delete(m.id); };
  browserCdp.on("Target.receivedMessageFromTarget", heard);
  const send = (method, params = {}) => new Promise((r, no) => { pending.set(++id, m => m.error ? no(new Error(m.error.message)) : r(m.result)); setTimeout(() => no(new Error("the popup is gone")), 6000);
    browserCdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id, method, params }) }).catch(no); });
  const read = async js => (await send("Runtime.evaluate", { expression: js, returnByValue: true, awaitPromise: true })).result.value;
  await sleep(900);
  return { read, text: () => read("document.body.innerText"),
    async click(sel) { const [x, y] = await read(`(r => [r.x + r.width / 2, r.y + r.height / 2])(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect())`);
      const m = (type, more) => send("Input.dispatchMouseEvent", { type, x, y, ...more });
      await m("mouseMoved"); await sleep(250); await m("mousePressed", { button: "left", buttons: 1, clickCount: 1 }); await sleep(70);
      await m("mouseReleased", { button: "left", clickCount: 1 }).catch(() => {}); await sleep(700); },   // the popup may close under the button
    async picture(name) { writeFileSync(join(shots, `${String(++pictures).padStart(2, "0")}-${step}-${name}.png`), Buffer.from((await send("Page.captureScreenshot")).data, "base64")); },
    async gone() { return !(await browserCdp.send("Target.getTargets")).targetInfos.some(x => x.targetId === t.targetId); },
    async close() { await browserCdp.send("Target.closeTarget", { targetId: t.targetId }).catch(() => {}); browserCdp.off("Target.receivedMessageFromTarget", heard); } };
}

// ── Verdicts ────────────────────────────────────────────────────────────────
const table = [];
function verdict(id, where, result, did, saw, note) { table.push([id, where, result]); console.log(`${id}  ${result}  ${where}\n      did:  ${did}\n      saw:  ${saw}${note ? `\n      note: ${note}` : ""}`); }
async function lookBack() {
  if (!ff) return;
  const text = await ff.missed().then(m => m.text, e => "(no answer: " + e.message.split("\n")[0] + ")"), alike = new Map();
  writeFileSync(join(shots, `missed-${String(++looks).padStart(2, "0")}-${step}.txt`), text + "\n");       // all of it; here, lines that differ only in numbers are one
  for (const l of text.split("\n")) { const k = l.replace(/\d+(\.\d+)?/g, "#"); alike.set(k, { line: alike.get(k)?.line ?? l, n: (alike.get(k)?.n ?? 0) + 1 }); }
  const lines = [...alike.values()].map(({ line, n }) => (n > 1 ? `${n} x ` : "") + (line.length > 230 ? line.slice(0, 230) + "…" : line));
  console.log("      missed: " + [...lines.slice(0, 16), ...(lines.length > 16 ? [`(${lines.length - 16} more kinds)`] : [])].join("\n              "));
}
async function walk(id, where, f) {
  if (only.length && !only.includes(id)) return;
  step = id;
  try { await f((result, did, saw, note) => verdict(id, where, result, did, saw, note)); }
  catch (e) { await picture("stuck"); verdict(id, where, "CAN'T TELL", "got stuck on the way", e.message.split("\n")[0], "look at the picture ending in -stuck"); }
  await lookBack().catch(() => {});
}

// ── H1. A number typed slowly into a running clicker ────────────────────────
async function rate(name, clumsy, tell) {
  const counts = await page.locator("#n").count(), thief = await page.locator("#who").count();
  if (thief) { await click("#go"); if (!await page.evaluate(() => document.activeElement === who)) throw new Error("the page was supposed to take the focus and did not"); }
  await menu("[data-aim], #go");
  await click(".p-toggle"); await sleep(1500);
  const running = await words(".p-toggle") === "STOP";
  if (!running) { await picture(name + "-not-running"); return tell("CAN'T TELL", "placed a clicker and pressed START", `it is not running: "${await words(".panel .status")}"`); }
  if (clumsy) {              // End, too many Backspaces, a wrong digit, the mouse wandering off over the page
    await click(".p-interval"); await key("End"); for (let i = 0; i < 6; i++) await key("Backspace");
    await sleep(1300); await type("4"); await sleep(1200); await key("Backspace"); await type("3");
    await moveTo([900, 600]);
  } else { await moveTo(await spot(".p-interval", 0.4)); await page.mouse.click(...at, { clickCount: 3, delay: 60 }); await sleep(300); await type("3"); }
  await sleep(1700);         // longer than the click interval
  const mid = await value(".p-interval"), mark = await shows(".unsaved") && await words(".unsaved");
  await picture(name + "-paused-after-3");
  await type("5"); await sleep(1300);
  const typed = await value(".p-interval");
  await key("Enter"); await sleep(1500);
  const after = await value(".p-interval"), n0 = counts && await number("#n"); await sleep(2000);
  const n1 = counts && await number("#n"), speed = (n1 - n0) / 2;
  const own = await page.locator("#who").count() ? await value("#who") : "";
  await picture(name + "-after-enter");
  await click(".b-close"); await sleep(700); await openPanel();
  const again = await value(".p-interval"); await picture(name + "-reopened");
  const still = await words(".p-toggle") === "STOP";
  await click(".p-toggle"); await click(".b-close");
  const lost = !(mid === "3" && typed === "35" && after === "35" && again === "35" && !own), good = !lost && mark === "Not saved yet: press Enter" && still && (!counts || speed > 5);
  tell(good ? "PASS" : "FAIL", `${clumsy ? "clumsily: cleared it key by key, a wrong digit, the mouse wandering; " : ""}typed 3, waited 1.7 s, typed 5, Enter, closed and reopened the panel, clicker running at 1000 ms`,
    `after 3: "${mid}", marked "${mark || "nothing"}"; after 5: "${typed}"; after Enter: "${after}"; reopened: "${again}"${counts ? `; the page then counted ${speed} clicks a second` : ""}${own ? `; the page's own field got "${own}"` : ""}${still ? "" : "; it had stopped"}`, good ? "" : lost ? "the number did not survive" : "the number survived, the rest did not");
}
for (const [path, name, clumsy] of [["/plain", "a plain page", false], ["/plain", "a plain page, clumsily", true], ["/focus", "a page that takes the focus at every click", false], ["/focus", "the same, clumsily", true]])
  await walk("H1", name, async tell => { await open(HOME + path); await rate(name.replace(/\W+/g, "-"), clumsy, tell); });
if (!process.env.OFFLINE) for (const [url, aim, name] of [["https://en.wikipedia.org/wiki/Apple", "#firstHeading", "Wikipedia, on a heading"], ["https://en.wikipedia.org/wiki/Pear", "input[name=search]", "Wikipedia, on its search field"]])
  await walk("H1", name, async tell => { await open(url); await visible(aim).evaluate(e => e.setAttribute("data-aim", "")); await sleep(1500); await rate(name.replace(/\W+/g, "-"), false, tell); });

// ── H2. A half-finished number, and another window ──────────────────────────
await walk("H2", "a plain page", async tell => {
  await open(HOME + "/plain"); await menu("#go"); await click(".p-toggle"); await sleep(800);
  await page.evaluate(() => { window.left = 0; addEventListener("blur", () => left++); });
  await moveTo(await spot(".p-interval", 0.4)); await page.mouse.click(...at, { clickCount: 3, delay: 60 }); await type("35"); await sleep(600);
  const cdp = await context.newCDPSession(page); await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false }); await sleep(200);
  const me = (await cdp.send("Target.getTargetInfo")).targetInfo.targetId, { windowId } = await browserCdp.send("Browser.getWindowForTarget", { targetId: me });
  const window_ = windowState => browserCdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState } });
  await window_("minimized"); await sleep(4000); const away = await page.evaluate(() => [left, document.hasFocus()]);
  await window_("normal"); await sleep(900); await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  const back = await value(".p-interval"), mark = await words(".unsaved"); await picture("back");
  await click(".p-interval"); await key("Enter"); await sleep(500); const saved = await value(".p-interval"), clean = !await words(".unsaved");
  const good = back === "35" && mark === "Not saved yet: press Enter" && saved === "35" && clean;
  tell(good ? "CAN'T TELL" : "FAIL", "typed 35 in a running clicker, no Enter; the window was minimised for 4 s and came back; then Enter",
    `the page lost the focus: ${away[0] > 0 && !away[1]}; on return "${back}", marked "${mark || "nothing"}"; after Enter "${saved}"${clean ? ", unmarked" : ", still marked"}`,
    good ? "what is asked for was seen, but a second headless window does not take the focus from the first, so ours was minimised instead; nobody pressed Alt+Tab on a desktop" : "");
});

// ── H3. Bug Jar with two clickers going ─────────────────────────────────────
const card = () => wait(async () => { const f = page.frames().find(f => /\/card\.html/.test(f.url())); return f && await f.locator("#add:enabled").count() && f; });
for (const drafting of [false, true]) await walk("H3", drafting ? "with a half-typed number in the open panel" : "two counters", async tell => {
  await open(HOME + "/two");
  await menu("#go"); await click(".p-toggle"); await sleep(400); await click(".b-close");
  await menu("#go2"); await click(".p-toggle"); await sleep(400);
  if (drafting) { await moveTo(await spot(".p-interval", 0.4)); await page.mouse.click(...at, { clickCount: 3, delay: 60 }); await type("7"); } else await click(".b-close");
  await sleep(2300);
  const both = async () => [await number("#n"), await number("#m")];
  const c0 = await both(), p = await popup(); await p.picture("popup"); await p.click("#report-pick");
  const closed = await wait(() => p.gone(), 3000); await p.close(); await sleep(300);
  const c1 = await both();
  await moveTo([700, 200]); await moveTo(await spot("#go2")); await sleep(900); await moveTo(await spot("#pay")); await sleep(1500);
  await picture("pointing"); const c2 = await both(), early = page.frames().some(f => /\/card\.html/.test(f.url()));
  await press(); const f = await card(); if (!f) throw new Error("no card after pointing and clicking");
  const about = (await f.locator("#seen").innerText()).split("\n")[0]; await sleep(500);
  const cb = await (await f.frameElement()).boundingBox(), nb = await visible(".jarnote").boundingBox().catch(() => null), lies = nb && nb.x < cb.x + cb.width && nb.y < cb.y + cb.height && nb.x + nb.width > cb.x && nb.y + nb.height > cb.y;
  await type("I pressed Pay and nothing happened"); await sleep(400); await picture("card");
  await click(f.locator("#add")); await sleep(500); await picture("added"); await wait(() => !page.frames().some(f => /\/card\.html/.test(f.url())), 6000); await sleep(2500);
  const note = await words(".jarnote"), c3 = await both(), paid = await words("#pay"), draft = drafting ? [await value(".p-interval"), await words(".unsaved")] : null; await picture("filed-still-paused");
  await click(".jn-here"); await sleep(3300);
  const c4 = await both(); await picture("restarted");
  const same = (a, b) => a.join() === b.join(), good = !early && same(c1, c2) && same(c2, c3) && c4.every((v, i) => v > c3[i]) && /Pay/.test(about) && paid === "Pay" && /paused/i.test(note) && c0.every(v => v > 0) && (!draft || draft[0] === "7" && draft[1]);
  tell(good ? "PASS" : "FAIL", `Catch a bug in the popup, wandered over the page for a few seconds, clicked Pay, wrote a sentence, Add to jar, waited, clicked "here"${drafting ? "; a 7 stood unsaved in the panel all the while" : ""}`,
    `popup closed itself: ${!!closed}; counters while pointing ${c1} → ${c2}, after filing ${c3}, after "here" ${c4}; the card says ${about}; the page's Pay button: "${paid}"; notice: "${note}"${draft ? `; the draft after filing: "${draft[0]}", marked "${draft[1] || "nothing"}", and after "here" the rate is ${await value(".p-interval")}` : ""}`, lies ? "the notice about the pause lies over the lower corner of the card" : "");
});

// ── H6, here because the jar has something in it now ────────────────────────
await walk("H6", "the jar from H3", async tell => {
  await open(HOME + "/two");
  let p = await popup(); await p.click("#report-open");
  if (await p.read(`document.querySelector("#report-review").hidden`)) {   // H6 by itself: catch one first
    await p.close(); await sleep(500); p = await popup(); await p.click("#report-pick"); await p.close(); await click("#sum"); const f = await card(); await type("Wrong total"); await click(f.locator("#add")); await sleep(2000); p = await popup(); await p.click("#report-open"); }
  await p.picture("jar"); const listed = await p.read(`document.querySelectorAll("#report-list article").length`);
  await p.click("#report-export"); await p.picture("downloaded"); const said = await p.read(`document.querySelector("#report-status").textContent`);
  const name = await wait(() => readdirSync(downloads).find(f => f.endsWith(".org")), 10000); await sleep(400); await p.close();
  if (!name) return tell("FAIL", "popup, Bug Jar, Download all", `${listed} listed; no .org file arrived; the popup says "${said}"`);
  const lines = readFileSync(join(downloads, name), "utf8").split("\n"), line = lines.indexOf("#+BUG_JAR_FORMAT: 1") + 1;
  tell(line > 0 && line <= 10 ? "PASS" : "FAIL", "popup, Bug Jar, Download all, opened the file", `${name}: ${listed} finding(s) listed; line ${line || "none"} is #+BUG_JAR_FORMAT: 1; the top reads ${JSON.stringify(lines.slice(0, 6))}; the popup says "${said}"`);
});

// ── H5. A watch, on a link ──────────────────────────────────────────────────
const watchFor = async (sel, how, text) => { await click(".p-spick"); await moveTo(await spot(sel)); await sleep(700); await picture("choosing-what-to-watch"); await press(); await wait(() => shows(".p-sval"));
  if (how) { await visible(".p-scond").focus(); await visible(".p-scond").selectOption(how); }   // the list itself is Chrome's, not on the page
  await click(".p-sval"); await type(text); await key("Enter"); };
const rocket = async (tell, need, guarded) => {
  await open(HOME + "/rocket"); await menu("#go", "mt-place"); const warned = await words(".navwarn"), box = await visible(".p-navguard").isChecked();
  await watchFor("#fuel", null, String(need)); if (!guarded) await click(".p-navguard");
  await click(".p-toggle"); await sleep(3500);
  const at0 = await number("#fuel"), status = await words(".panel .status"); await picture("waiting"); await lookBack();
  const left = await wait(() => page.url().includes("/arrived"), 50000); await sleep(1000); await picture("later");
  const fuel = left ? await number("#with") : await number("#fuel"); let stayed = null;
  if (left) { await page.goBack(); await sleep(5000); stayed = page.url().endsWith("/rocket"); await picture("back-again"); }
  tell(left && fuel >= need && at0 < need && stayed ? "PASS" : "FAIL", `placed a clicker on the link, "watch element…", clicked the fuel number, typed ${need}, ${guarded ? "left" : "took away"} the tick at "click once, after the page settles", START`,
    `at fuel ${at0} it said "${status}"; ${left ? `it left the page with fuel ${fuel}; after Back it ${stayed ? "stayed put" : "left again"}` : `at fuel ${fuel} it had still not clicked, and the button says ${await words(".p-toggle")}`}; the panel had warned "${warned}", ticked: ${box}`);
};
await walk("H5", "a link that leaves the page, as the panel sets it up", tell => rocket(tell, 20, true));
await walk("H5", "the same link, without the tick for one careful click", tell => rocket(tell, 20, false));
await walk("H5", "a link within the page, while a sign says OPEN", async tell => {
  await open(HOME + "/gate"); await menu("#go"); await watchFor("#sign", "contains", "OPEN");
  await moveTo(await spot(".p-interval", 0.4)); await page.mouse.click(...at, { clickCount: 3, delay: 60 }); await type("300"); await key("Enter");
  if (await shows(".p-navguard") && await visible(".p-navguard").isChecked()) await click(".p-navguard");
  await click(".p-toggle"); await sleep(17000); await picture("after-two-rounds");
  const yes = await number("#open_"), no = await number("#shut");
  tell(yes > 5 && no === 0 ? "PASS" : "FAIL", "the same, watching for the word OPEN, 300 ms, 17 s", `clicks while it said OPEN: ${yes}; while it said CLOSED: ${no}`, "the list of conditions was set without the mouse: it is drawn by the browser");
  await click(".p-toggle");
});

// ── X1. Not on the checklist: a banner comes over the button, and goes ─────
await walk("X1", "a banner over the button for a while", async tell => {
  await open(HOME + "/plain"); await menu("#go"); await click(".p-toggle"); await sleep(2000);
  await page.evaluate(() => { const b = document.createElement("div"); b.id = "banner"; b.textContent = "We value your privacy"; b.style.cssText = "position:fixed;left:0;top:0;width:100%;height:170px;background:#cde;font-size:30px;text-align:right"; document.body.append(b); setTimeout(() => b.remove(), 5000); });
  await sleep(3000); const n0 = await number("#n"), under = await words(".panel .status"); await picture("covered");
  await sleep(5000); const n1 = await number("#n"), after = await words(".panel .status"); await picture("uncovered");
  tell(n1 > n0 && /covered/.test(under) && !/covered/.test(after) ? "PASS" : "FAIL", "a running clicker, a banner over the page for 5 s, 3 s more", `under the banner "${under}"; when it had gone the page's count went ${n0} → ${n1} and the panel said "${after}"`);
  await click(".p-toggle");
});

// ── X2. Not on the checklist either: a clicker low in the window ───────────
await walk("X2", "a button near the bottom of the window", async tell => {
  await open(HOME + "/low"); await menu("#go"); const h = await page.evaluate(() => innerHeight);
  const fits = async () => { const b = await visible(".p-toggle").boundingBox(); return [Math.round(b.y + b.height), b.y + b.height <= h]; };
  const first = await fits(); await picture("placed"); await key("Escape");
  if (await shows(".panel")) { await visible(".b-close").focus(); await key("Enter"); }
  await openPanel(); const second = await fits(); await picture("opened-again");
  tell(first[1] && second[1] ? "PASS" : "FAIL", "Place Clicker-Icon on it, closed the panel from the keyboard, opened it again", `the window ends at ${h}; START ended at ${first[0]} the first time and at ${second[0]} the second`);
});

// ── H4. Another video, and back ─────────────────────────────────────────────
// The clicker sits on the title, which does nothing when it is clicked.
async function films(tell, title, next, where) {
  await menu(title, "mt-place", 0.05); await click(".p-toggle"); await sleep(2500); await click(".b-close"); await picture("placed");
  const icons = () => page.locator("#pocket-sand-root .icon").locator("visible=true").count(), a = await words(title), first = page.url(), n0 = await icons();
  await lookBack();
  await click(next); await wait(() => page.url() !== first, 15000); await sleep(5000);
  const b = await words(title), n1 = await icons(), second = page.url(); await picture("the-other-one");
  await page.goBack({ waitUntil: "commit" }); await wait(async () => await words(title) === a, 15000); await sleep(4000);
  const n2 = await icons(), c = await words(title); await picture("back");
  let panel = "", status = "", going = false;
  if (n2) { await openPanel(); const s0 = await words(".panel .status"); await sleep(3000); status = await words(".panel .status"); going = s0 !== status; panel = `${await words(".p-anchor")}, "${s0}" and 3 s later "${status}", button ${await words(".p-toggle")}`; await picture("back-panel"); }
  tell(first === second || a !== c ? "CAN'T TELL" : n0 === 1 && n2 === 1 ? "PASS" : "FAIL", `a clicker on the title of ${where}, running; clicked another one; went Back`,
    `"${a}": ${n0} clicker; "${b}": ${n1}; back at "${c}": ${n2}${panel && `; its panel: ${panel}`}`, "Back is the browser's button, pressed for us" + (going && /gone|covered/.test(status) ? "; the panel says it is waiting while the count goes up" : ""));
}
if (!process.env.OFFLINE) await walk("H4", "YouTube", async tell => {
  await open("https://www.youtube.com/watch?v=jNQXAC9IVRw&hl=en"); await sleep(5000);
  const no = page.getByText("Reject all", { exact: true }).locator("visible=true").first();
  if (await wait(() => no.count(), 15000)) { await sleep(1500); await picture("cookies"); await click(no); await sleep(6000); if (await no.count()) throw new Error("the question about cookies would not go away"); }
  await picture("video"); const title = "ytd-watch-metadata h1";
  if (!await wait(() => shows(title), 15000)) throw new Error("no video page without an account");
  await moveTo([500, 400]); for (let i = 0; i < 5; i++) { await page.mouse.wheel(0, 100); await sleep(200); } await sleep(1500);
  await films(tell, title, "ytd-watch-next-secondary-results-renderer a[href*='/watch?v=']:has(h3), ytd-watch-next-secondary-results-renderer h3 a[href*='/watch?v=']", "a video page");
});
await walk("H4", "a local page that changes route by itself", async tell => { await open(HOME + "/video?v=a"); await films(tell, "#app h1", "#next", "a film page"); });

if (ff) await ff.stop();
await context.close(); server.close(); rmSync(downloads, { recursive: true, force: true });
console.log("\n" + table.map(r => `${r[0]}  ${r[2].padEnd(10)}  ${r[1]}`).join("\n"));
process.exitCode = table.some(r => r[2] === "FAIL") ? 1 : 0;
