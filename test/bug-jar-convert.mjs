// Bug Jar: the .org file read back, and turned into other formats, in plain Node.
//
//   node test/bug-jar-convert.mjs
//
// Writes with the extension's own writer and reads with tools/bug-jar-convert.mjs:
// what went in has to come out, and a damaged file has to be an error.
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FORMAT, filterFindings, parseBugJarOrg, toCsv, toGitHubIssues, toMarkdown, unguard } from "../tools/bug-jar-convert.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const writer = require(join(here, "..", "extension", "bug-jar", "report-org.js"));
const { orgReport, guard } = writer;

const out = [];
const ok = (name, cond, detail = "") => out.push(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
const refuses = (name, text, pattern) => {
  try { parseBugJarOrg(text); ok(name, false, "it was accepted"); }
  catch (e) { ok(name, pattern.test(e.message), e.message); }
};

const base = {
  kind: "element", version: "0.9.3", browser: "Chrome 131 on Linux", viewport: [1200, 800],
  found: "2026-12-15T20:00:12.345Z", coveredBy: [], host: "example.org", route: "/one", url: "https://example.org/one", note: "first",
  target: { role: "button", name: "Buy", tag: "button", disabled: false, box: [40, 120, 63, 21], dom: "main › button#b", text: "Buy" },
};
const longRoute = "/" + "r".repeat(300);
const findings = [
  { ...base, id: "a" },
  { ...base, id: "b", note: "second\n\n  indented\n\ttabbed\nlast" },
  { ...base, id: "c", route: "/two", url: "https://example.org/two",
    note: "* heading\n#+end_quote\n# comment\n#\n,* one comma\n,# one comma\n,,# two commas\n,#+x\n  ,# indented\n#hashtag\n, just a comma\n:END:\n#+end_src" },
  { ...base, id: "d", host: "other.net", route: "/", url: "https://other.net/", note: "",
    target: { ...base.target, name: "x\n* page text\n#+end_src", dom: "div\n* d", disabled: true },
    coveredBy: [{ role: "generic", name: "Accept | all\n* cookies", tag: "div" }] },
  { ...base, id: "e", host: "other.net", route: longRoute, url: "https://other.net" + longRoute, note: "long address" },
  { ...base, id: "f", kind: "page", host: "www.reddit.com", route: "/r/x/", url: "https://www.reddit.com/r/x/", note: "whole page", target: null },
  { ...base, id: "g", host: "", route: "/C:/page.html", url: "file:///C:/page.html", note: "a local file" },
];
const text = orgReport(findings, { product: "Test", now: new Date("2026-12-15T21:00:00Z") });
const doc = parseBugJarOrg(text);

// Round trip.
ok("the writer and the converter agree on the format", writer.FORMAT === FORMAT && doc.formatVersion === FORMAT, `${writer.FORMAT} ${FORMAT} ${doc.formatVersion}`);
ok("every finding comes back, in order", doc.findings.map(f => f.id).join("") === "abcdefg", doc.findings.map(f => f.id).join());
for (const f of findings) {
  const got = doc.findings.find(g => g.id === f.id) || {};
  const wrong = ["kind", "note", "found", "url", "route", "target", "coveredBy", "viewport", "browser", "version"]
    .filter(k => JSON.stringify(got[k]) !== JSON.stringify(f[k]));
  if (got.host !== (f.host || "(local file)")) wrong.push("host");
  ok(`finding ${f.id} comes back exactly`, !wrong.length, wrong.map(k => `${k}: ${JSON.stringify(got[k])}`).join(" | "));
}
ok("nothing to warn about", doc.warnings.length === 0, doc.warnings.join());
const tricky = ["", "a", "* h", "#+x", "# c", "#", "#x", ",", ",* a", ",,* a", ",# c", ",,# c", ",#", ",#+x", "  ,# c", "\t* t", ", a"];
ok("taking a comma away undoes adding one, for every kind of line", tricky.every(l => unguard(guard(l), "") === l), tricky.filter(l => unguard(guard(l), "") !== l).join(" | "));
ok("no guarded line is still Org structure", tricky.every(l => !/^\s*(\*|#\+|#(\s|$))/.test(guard(l))));
ok("Windows line endings change nothing", JSON.stringify(parseBugJarOrg("\uFEFF" + text.replace(/\n/g, "\r\n")).findings) === JSON.stringify(doc.findings));
ok("a lone carriage return in a note can't start a heading", parseBugJarOrg(orgReport([{ ...base, id: "r", note: "a\r* b" }])).findings[0].note === "a\n* b");

// A file from before the header: local time to the minute, less in the JSON.
const one = orgReport([{ ...base, id: "a" }]);
const before = one.replace(/#\+BUG_JAR_FORMAT.*\n/, "").replace(/^ +"(id|kind|found|browser)": .*\n/gm, "").replace(/,\n +"version": .*\n/, "\n");
const old = parseBugJarOrg(before);
ok("an older file still reads", old.formatVersion === 0 && old.findings[0].id === "a" && old.findings[0].kind === "element"
  && old.findings[0].browser === base.browser && old.findings[0].version === "0.9.3" && /^\[2026-12-1/.test(old.findings[0].found), JSON.stringify(old.findings[0]));

// A file somebody has worked in.
const edited = parseBugJarOrg(one
  .replace("#+STARTUP: overview", "#+STARTUP: overview\n#+TODO: TODO NEXT(n) | DONE(d)")
  .replace("*** TODO first", "*** NEXT first\n    CLOSED: [2026-12-16 Wed 09:00]")
  .replace("    :END:", "    :ASSIGNEE: Sam\n    :END:")
  .replace("    first\n", "    first, and more\n")
  + "    #+begin_quote\n    my own note\n    #+end_quote\n    #+begin_src json\n    {\"mine\": true}\n    #+end_src\n**** A sub-heading\n     text\n").findings[0];
ok("the file's own states, edited words and added properties are read", edited.state === "NEXT" && edited.summary === "first"
  && edited.note === "first, and more" && edited.properties.ASSIGNEE === "Sam", JSON.stringify(edited));
ok("blocks added later don't replace Bug Jar's", edited.id === "a" && edited.target.name === "Buy");
const added = parseBugJarOrg(one + "*** TODO written by hand\n");
ok("an entry without data is kept, with a warning", added.findings.length === 2 && added.warnings.length === 1 && /written by hand/.test(added.warnings[0]));

// Damage is an error, never an empty result.
const two = orgReport([{ ...base, id: "a" }, { ...base, id: "b" }]);
refuses("an unclosed quote doesn't swallow the next finding", two.replace("    #+end_quote\n", "").replace(/    #\+begin_src json[\s\S]*?#\+end_src\n/, ""), /line \d+: this quote block is never closed/);
refuses("nor does an unclosed drawer", two.replace("    :END:\n", ""), /line \d+: this property drawer is never closed/);
refuses("an unclosed block at the end", one.replace("    #+end_src\n", ""), /line \d+: this src block is never closed/);
refuses("broken JSON names its finding", one.replace('"url"', "url"), /line \d+: the JSON in "first" can't be read/);
refuses("a newer format", one.replace("FORMAT: 1", "FORMAT: 2"), /format 2/);
refuses("a format that isn't a number", one.replace("FORMAT: 1", "FORMAT: one"), /should be a number/);
refuses("a file that isn't Bug Jar's", "# Notes\n\nhello\n", /No Bug Jar findings/);

// Markdown and issues.
const words = parseBugJarOrg(orgReport([{ ...base, id: "m", note: "the <button> is *gone*, ask @octocat\n1. not a list\n- nor this\nsee #1 and https://example.org/a_b_c?x=1&y=2.",
  target: { ...base.target, name: "a | b `c`" } }]));
const md = toMarkdown(words);
ok("what people wrote is text, not markup", md.includes("the \\<button\\> is \\*gone\\*") && md.includes("> 1\\. not a list") && md.includes("> \\- nor this"), md);
ok("and an @name in it is not a mention", !/@octocat/.test(md.split("<details>")[0]) && md.includes("@<!-- -->octocat"));
ok("nor a #1 a link to an issue", md.includes("see \\#<!-- -->1 and "), md);
ok("a web address in a note goes through whole", md.includes("<https://example.org/a_b_c?x=1&y=2>."), md);
ok("a page's name stays inside its table cell", md.includes('| Target | ``button "a \\| b `c`"`` |'), md);
const issues = toGitHubIssues(doc);
ok("one issue per finding, titled with the site", issues.length === 7 && issues[0].title === "[example.org] first", issues[0].title);
ok("titles fit GitHub", issues.every(i => i.title.length <= 256 && !/\n/.test(i.title)));

// CSV, read back by a small reader of our own.
const cells = csv => { const rows = [[]]; for (const m of csv.matchAll(/("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n)/g)) { rows.at(-1).push(m[1].replace(/^"|"$/g, "").replace(/""/g, '"')); if (m[2] !== ",") rows.push([]); } return rows.slice(0, -1); };
const csv = toCsv(doc), rows = cells(csv.slice(1));
ok("CSV: a header and a row per finding, all the same width", csv[0] === "\uFEFF" && rows.length === 8 && rows.every(r => r.length === rows[0].length), rows.map(r => r.length).join());
ok("CSV keeps a note with line breaks whole", rows[2][1] === findings[1].note, rows[2][1]);
const formulas = cells(toCsv(parseBugJarOrg(orgReport(["=1+1", "+1", "-1", "@SUM(1)", "  =1"].map((note, i) => ({ ...base, id: "x" + i, note }))))).slice(1)).slice(1);
ok("no cell can run as a formula", formulas.length === 5 && formulas.flat().every(c => !/^\s*[=+\-@]/.test(c)), JSON.stringify(formulas.map(r => r.slice(0, 2))));

ok("filter by host takes subdomains, not lookalikes", filterFindings(doc, { host: "reddit.com" }).findings.length === 1 && filterFindings(doc, { host: "ddit.com" }).findings.length === 0);
ok("filter by state", filterFindings(doc, { state: "todo" }).findings.length === 7 && filterFindings(doc, { state: "DONE" }).findings.length === 0);

// The command itself.
const dir = mkdtempSync(join(tmpdir(), "bug-jar-convert-"));
try {
  const file = join(dir, "r.org");
  writeFileSync(file, text);
  const run = (args, input) => spawnSync(process.execPath, [join(here, "..", "tools", "bug-jar-convert.mjs"), ...args], { encoding: "utf8", input });
  ok("from a file, JSON by default", JSON.parse(run([file]).stdout).findings.length === 7);
  ok("from standard input", run(["-", "-f", "csv"], text).stdout === csv);
  ok("gh gives the payloads", JSON.parse(run([file, "-f", "gh"]).stdout).length === 7);
  const split = join(dir, "split");
  ok("--split writes a file per finding", run([file, "-f", "md", "--split", split]).status === 0 && readdirSync(split).length === 7, readdirSync(dir).join());
  const first = join(split, readdirSync(split).sort()[0]);
  writeFileSync(first, "edited");
  ok("and never overwrites one", run([file, "-f", "md", "--split", split]).status === 1 && readFileSync(first, "utf8") === "edited");
  for (const [name, args] of [["an unknown format", [file, "-f", "xml"]], ["an option without its value", [file, "--host"]], ["a misspelt option", [file, "--hots", "x"]],
    ["no file", []], ["two files", [file, file]], ["a filter that matches nothing", [file, "--host", "nowhere.example"]], ["--split with csv", [file, "-f", "csv", "--split", split]]]) {
    const r = run(args);
    ok(`${name} is an error, with nothing on standard output`, r.status === 1 && r.stdout === "" && r.stderr !== "", `${r.status} ${r.stdout.slice(0, 80)}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(out.join("\n"));
const fails = out.filter(l => l.startsWith("FAIL")).length;
console.log(`\n${out.length - fails} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
