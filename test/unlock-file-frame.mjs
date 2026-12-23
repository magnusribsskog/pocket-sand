// Pocket Sand — Unlock inside file:// iframes regression test.
//   npm i --no-save playwright-core && node test/unlock-file-frame.mjs
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const here = dirname(fileURLToPath(import.meta.url));
const unlockCode = readFileSync(join(here, "..", "extension", "unlock", "content.js"), "utf8");

const STUB = `window.chrome = {
  storage: {
    local: { async get() { return { "unlock:sites": ["file://"] }; } },
    onChanged: { addListener() {} }
  }
};`;

const tmp = mkdtempSync(join(tmpdir(), "ps-unlock-file-"));
writeFileSync(join(tmp, "inner.html"),
  `<!doctype html><script>${STUB}</script><script>${unlockCode}</script><body>inner</body>`);
writeFileSync(join(tmp, "outer.html"),
  `<!doctype html><script>${STUB}</script><script>${unlockCode}</script><body><iframe src="inner.html"></iframe></body>`);

const out = [];
const ok = (name, cond, detail = "") => out.push(`${cond ? "PASS" : "FAIL"}  ${name}${cond || !detail ? "" : "  — " + detail}`);
const browser = await chromium.launch({ channel: "chromium" });
try {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto("file://" + join(tmp, "outer.html"));
  await page.waitForTimeout(200);
  const top = await page.evaluate(() => ({ site: window.__MTU.site, on: window.__MTU.on }));
  const frame = page.frames().find(f => f.url().endsWith("inner.html"));
  const sub = await frame.evaluate(() => ({ site: window.__MTU.site, on: window.__MTU.on }));
  ok("file:// top frame computes site='file://' and activates", top.site === "file://" && top.on === true, JSON.stringify(top));
  ok("file:// iframe computes site='file://' and activates", sub.site === "file://" && sub.on === true, JSON.stringify(sub));
  await ctx.close();
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
const fails = out.filter(l => l.startsWith("FAIL")).length;
console.log((fails ? `${out.length - fails} passed, ${fails} FAILED` : `ALL PASS (${out.length})`) + "\n" + out.join("\n"));
process.exit(fails ? 1 : 0);
