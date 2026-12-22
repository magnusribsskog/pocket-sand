// Runs the HTML harnesses in headless Chromium, one at a time, and fails if any of them does.
// node test/run-harnesses.mjs [name ...]      no names: every *harness.html in this folder
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromePath } from "./find-chrome.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * What a page's own report says: { passed, line }. Only the one line where a page puts its verdict counts, and only in the
 * page's own form: words like "ALL PASS" can also stand in what a failed check expected, or in an earlier batch.
 */
export function verdict(name, dom) {
  const report = dom.match(/<(div|pre) id="(?:result|out)"[^>]*>([\s\S]*?)<\/\1>/)?.[2] ?? "";
  const lines = report.split("\n").map(l => l.trim()).filter(Boolean);
  if (name === "occlusion-harness.html") {          // counts nothing, and gives its verdict last
    const line = lines.at(-1) ?? "", checks = lines.slice(0, -1);
    return { line, passed: line === "ALL PASS" && checks.some(l => /^PASS\b/.test(l)) && !checks.some(l => /^FAIL\b/.test(l)) };
  }
  const line = lines[0] ?? "";                      // the others give it first, with a number that can't be 0
  return { line, passed: /^ALL PASS \([1-9]\d*\)$/.test(line) || /^RESULT: [1-9]\d* passed, 0 failed$/.test(line) };
}

/** Whether Chromium itself came through. A crash after the page was printed is still a crash. */
export const trouble = run => run.error ? run.error.message : run.signal ? `Chromium was stopped (${run.signal})`
  : run.status !== 0 ? `Chromium ended with ${run.status}` : "";

export function runAll(names, chrome) {
  if (!names.length) { console.log("FAIL  no harnesses found"); return 1; }
  let bad = 0;
  for (const name of names) {
    const profile = mkdtempSync(join(tmpdir(), "harness-"));
    const run = spawnSync(chrome, ["--headless=new", "--no-sandbox", "--window-size=1400,1000", `--user-data-dir=${profile}`,
      "--virtual-time-budget=120000", "--dump-dom", pathToFileURL(join(here, name)).href],
      { encoding: "utf8", timeout: 240000, maxBuffer: 1 << 28 });
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chromium may still be letting go of it */ }
    const { passed, line } = verdict(name, run.stdout || ""), why = trouble(run);
    if (passed && !why) { console.log(`PASS  ${name}  ${line}`); continue; }
    bad++;
    console.log(`FAIL  ${name}  ${why || line || "no result"}`);
    console.log((run.stdout || "").split("\n").filter(l => /FAIL|✗/.test(l)).slice(0, 40).join("\n") || (run.stderr || "").slice(-800));
  }
  return bad ? 1 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const asked = process.argv.slice(2).map(n => n.replace(/\.html$/, "") + ".html");
  process.exit(runAll(asked.length ? asked : readdirSync(here).filter(f => f.endsWith("harness.html")).sort(), chromePath()));
}
