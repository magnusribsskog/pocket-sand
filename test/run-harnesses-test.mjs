// The runner must not be fooled: a page that failed, never finished or tested nothing, or a Chromium that crashed, is a FAIL.
//   node test/run-harnesses-test.mjs        (a stand-in for Chromium; no browser needed)
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAll, verdict } from "./run-harnesses.mjs";
let bad = 0;
const ok = (what, right) => { if (!right) bad++; console.log(`${right ? "PASS" : "FAIL"}  ${what}`); };
const says = (text, name = "aim-harness.html") => verdict(name, `<html><body><div id="result">${text}</div></body></html>`).passed;
const last = text => verdict("occlusion-harness.html", `<pre id="out">${text}</pre>`).passed;

ok("all passed, with a count", says("ALL PASS (23)\nPASS one"));
ok("the other form", says("RESULT: 197 passed, 0 failed\n\nPASS one"));
ok("a failure whose text says ALL PASS", !says("RESULT: 2 passed, 1 failed\nFAIL expected ALL PASS"));
ok("still running, with an earlier batch under it", !says("RUNNING…\nprevious batch: 2 passed, 0 failed"));
ok("nothing was tested", !says("ALL PASS (0)") && !says("RESULT: 0 passed, 0 failed"));
ok("no report at all", !says("") && !verdict("aim-harness.html", "").passed);
ok("a verdict with something after it", !says("ALL PASS (3) so far"));
ok("occlusion: the verdict stands last", last("PASS a\nPASS b\n\nALL PASS"));
ok("occlusion: a failure, whatever the last line says", !last("PASS a\nFAIL b\n\nALL PASS") && !last("PASS a\n\nFAILURES ABOVE"));
ok("occlusion: a verdict with no checks, or not at the end", !last("ALL PASS") && !last("ALL PASS\nPASS a\nrunning…"));

const dir = mkdtempSync(join(tmpdir(), "fake-chrome-")), log = console.log;
const chrome = (code) => { const f = join(dir, "chrome.mjs"); writeFileSync(f, `#!${process.execPath}\n${code}`); chmodSync(f, 0o755); return f; };
const quiet = f => { console.log = () => {}; try { return f(); } finally { console.log = log; } };
const good = `process.stdout.write('<div id="result">ALL PASS (3)</div>');`;
ok("a page that passed, in a Chromium that ended well", quiet(() => runAll(["aim-harness.html"], chrome(good))) === 0);
ok("the same page, but Chromium ended with 17", quiet(() => runAll(["aim-harness.html"], chrome(good + "process.exitCode = 17;"))) === 1);
ok("the same page, but Chromium was killed", quiet(() => runAll(["aim-harness.html"], chrome(`import { writeSync } from "node:fs"; writeSync(1, '<div id="result">ALL PASS (3)</div>'); process.kill(process.pid, "SIGKILL");`))) === 1);
ok("no Chromium there", quiet(() => runAll(["aim-harness.html"], join(dir, "none"))) === 1);
ok("no harnesses found", quiet(() => runAll([], chrome(good))) === 1);
rmSync(dir, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
