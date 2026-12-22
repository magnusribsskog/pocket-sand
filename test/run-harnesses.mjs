// Runs the HTML harnesses in headless Chromium, one at a time, and fails if any of them does.
// node test/run-harnesses.mjs [name ...]      no names: every *harness.html in this folder
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromePath } from "./find-chrome.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const chrome = chromePath();
const names = process.argv.slice(2).length ? process.argv.slice(2).map(n => n.replace(/\.html$/, "") + ".html")
  : readdirSync(here).filter(f => f.endsWith("harness.html")).sort();
let bad = 0;
for (const name of names) {
  const profile = mkdtempSync(join(tmpdir(), "harness-"));
  const run = spawnSync(chrome, ["--headless=new", "--no-sandbox", "--window-size=1400,1000", `--user-data-dir=${profile}`,
    "--virtual-time-budget=120000", "--dump-dom", pathToFileURL(join(here, name)).href],
    { encoding: "utf8", timeout: 240000, maxBuffer: 1 << 28 });
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chromium may still be letting go of it */ }
  const report = (run.stdout || "").match(/<(div|pre) id="(?:result|out)"[^>]*>([\s\S]*?)<\/\1>/)?.[2] || "";
  // A page that never finished says RUNNING, or nothing. Only a page that says it passed has passed.
  const passed = /\bALL PASS\b/.test(report) || /\b[1-9]\d* passed, 0 failed\b/i.test(report);
  if (!passed) bad++;
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}  ${report.match(/ALL PASS[^\n]*|\d+ passed, \d+ failed/i)?.[0] || "no result"}`);
  if (!passed) console.log(report.split("\n").filter(l => /FAIL|✗/.test(l)).slice(0, 40).join("\n") || (run.error?.message ?? run.stderr?.slice(-800) ?? ""));
}
process.exit(bad ? 1 : 0);
