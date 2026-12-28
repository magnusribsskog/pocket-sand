// Bug Jar: the .org writer, in plain Node (no browser).
//
//   node test/bug-jar-org.mjs
//
// If Emacs is installed, Org itself also reads the file back and the test
// checks what Org sees: the headings and blocks we wrote, and nothing a
// reporter or a page smuggled in.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { orgReport } = require(join(dirname(fileURLToPath(import.meta.url)), "..", "extension", "bug-jar", "report-org.js"));

const out = [];
const ok = (name, cond, detail = "") => out.push(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);

const base = {
  kind: "element", version: "0.5.0", browser: "Chrome 131 on Linux", viewport: [1200, 800],
  found: "2026-12-15T20:00:00.000Z", coveredBy: [],
  target: { role: "button", name: "Buy", tag: "button", disabled: false, box: [40, 120, 63, 21], dom: "main › button#b", text: "Buy" },
};
const findings = [
  { ...base, id: "a", host: "example.org", route: "/one", url: "https://example.org/one", note: "first" },
  { ...base, id: "b", host: "example.org", route: "/one", url: "https://example.org/one", note: "second" },
  { ...base, id: "c", host: "example.org", route: "/two", url: "https://example.org/two", note: "third" },
  { ...base, id: "d", host: "other.net", route: "/", url: "https://other.net/",
    note: "fourth\n* this would be a heading\n#+end_quote\n# this would be a comment\n,* already escaped\n  #+begin_src sh\n    #+END_QUOTE",
    target: { ...base.target, name: "x\n* page text\n#+end_src", dom: "div\n* d", disabled: true },
    coveredBy: [{ role: "generic", name: "Accept\n* cookies", tag: "div" }] },
  // No words: the heading falls back to the target, whose name comes from the page.
  { ...base, id: "e", host: "other.net", route: "/", url: "https://other.net/", note: "",
    target: { ...base.target, name: "kind\n* extra" } },
  // About the whole page, in a frame-free world.
  { ...base, id: "f", kind: "page", host: "www.reddit.com", route: "/r/x/", url: "https://www.reddit.com/r/x/",
    note: "Nothing loads below the fold", target: null },
  { ...base, id: "g", host: "www.reddit.com", route: "/r/x/", url: "https://www.reddit.com/r/x/", note: "frame",
    target: { ...base.target, role: "frame", tag: "iframe", name: "a frame from https://ads.example", frame: "https://ads.example" } },
];
const text = orgReport(findings, { product: "Test", issues: "https://example.org/issues", now: new Date("2026-12-15T21:00:00Z") });
const lines = text.split("\n");

const longURL = "https://example.org/" + "x".repeat(600) + "?q=one#two";
const longReport = orgReport([{ ...findings[0], url: longURL }]);
const json = longReport.match(/#\+begin_src json\n([\s\S]*?)\n\s*#\+end_src/)[1];
ok("the JSON preserves the complete stored address beyond the short property", JSON.parse(json).url === longURL);

const headings = lines.filter(l => /^\*+ /.test(l));
ok("one heading per site, page and finding (3 sites + 4 pages + 7 findings)", headings.length === 14, headings.join(" | "));
ok("sites in order", headings.filter(l => /^\* /.test(l)).map(l => l.slice(2)).join(",") === "example.org,other.net,www.reddit.com");
ok("findings on the same page share one page heading", lines.filter(l => l === "** /one").length === 1);
ok("the heading is the person's words, on one line", lines.some(l => l.startsWith("*** TODO fourth * this would be a heading #+end_quote") && l.endsWith("…") && l.length <= 9 + 73),
  lines.filter(l => l.startsWith("*** TODO fourth")).join(" | "));
ok("with no words, the heading is the target, on one line", lines.includes('*** TODO button "kind * extra"'), lines.filter(l => l.includes("kind")).join(" | "));
ok("a page name with a line break stays on its property line", lines.includes('    :TARGET:   button "x * page text #+end_src"'));
ok("so does what covered it", lines.includes('    :COVERED_BY: generic "Accept * cookies"'));
ok("and the DOM path", lines.includes("    :DOM:      div * d"));
ok("a disabled target says so", lines.includes("    :DISABLED: yes"));
ok("a page report is about the whole page", lines.includes("    :TARGET:   the whole page") && lines.includes("    :KIND:     page"));
ok("a frame names only its origin", lines.includes("    :FRAME:    https://ads.example"));
ok("the viewport is there, and the position only in the data", !text.includes(":POSITION:") && /"box": \[ 40, 120, 63, 21 \]/.test(text) && lines.includes("    :VIEWPORT: 1200×800 px"));
ok("every block end in the file is one we wrote",
  lines.filter(l => /^\s*#\+end_quote\s*$/i.test(l)).length === 7 && lines.filter(l => /^\s*#\+end_src\s*$/i.test(l)).length === 7,
  `${lines.filter(l => /^\s*#\+end_quote/i.test(l)).length} quote ends, ${lines.filter(l => /^\s*#\+end_src/i.test(l)).length} src ends`);
ok("no line in a note or data can start a heading", !lines.some(l => /^\s+\*+ /.test(l) && !/^\s+,/.test(l)));
ok("the reporter's words are all still there, escaped", text.includes("    ,* this would be a heading") && text.includes("    ,#+end_quote")
  && text.includes("    ,# this would be a comment") && text.includes("    ,,* already escaped") && text.includes("      ,#+begin_src sh"));
ok("JSON data is unchanged inside its block", text.includes('"name": "x\\n* page text\\n#+end_src"'));
ok("where to send it is in the header", text.includes("#   https://example.org/issues"));
ok("no words is an empty quote", text.includes("    #+NAME: bug-jar-note-e\n    #+begin_quote\n    #+end_quote\n"));
ok("both blocks are named after their finding", findings.every(f => ["note", "data"].every(k => lines.filter(l => l === `    #+NAME: bug-jar-${k}-${f.id}`).length === 1)));

// Org itself, if it is here.
let emacs = null;
try { execFileSync("emacs", ["--version"], { stdio: "ignore" }); emacs = "emacs"; } catch {}
if (emacs) {
  const dir = mkdtempSync(join(tmpdir(), "bug-jar-org-"));
  const file = join(dir, "r.org");
  writeFileSync(file, text);
  const lisp = `(progn (require 'org) (require 'org-element)
    (with-temp-buffer (insert-file-contents ${JSON.stringify(file)}) (org-mode)
      (let* ((tree (org-element-parse-buffer))
             (hl (org-element-map tree 'headline (lambda (h) (org-element-property :raw-value h))))
             (q (org-element-map tree 'quote-block #'identity))
             (s (org-element-map tree 'src-block (lambda (b) (org-element-property :value b))))
             (c (org-element-map tree 'comment (lambda (x) (org-element-property :value x))))
             (p (org-element-map tree 'headline (lambda (h) (org-element-property :TARGET h)))))
        (princ (json-encode (list :headlines hl :quotes (length q) :srcs s :comments c :targets p))))))`;
  let r;
  try { r = JSON.parse(execFileSync(emacs, ["--batch", "-Q", "--eval", lisp], { encoding: "utf8" })); }
  catch (e) { r = null; ok("Org reads the file back", false, String(e.message).split("\n")[0]); }
  if (r) {
  ok("Org sees exactly our 14 headings", r.headlines.length === 14, JSON.stringify(r.headlines));
  ok("Org sees 7 quote blocks and 7 source blocks", r.quotes === 7 && r.srcs.length === 7, `${r.quotes} quotes, ${r.srcs.length} srcs`);
  ok("Org's only comment is the file's own header", r.comments.length === 1 && r.comments[0].startsWith("A bug report from Test"), JSON.stringify(r.comments));
  const d = r.srcs.find(v => v.includes("page text"));
  const parse = v => { try { return JSON.parse(v); } catch { return null; } };
  ok("Org unescapes the data back to the JSON we wrote", parse(d)?.target?.name === "x\n* page text\n#+end_src", d);
  ok("Org reads the TARGET property whole", r.targets.includes('button "x * page text #+end_src"') && r.targets.includes("the whole page"), JSON.stringify(r.targets));
  }
} else {
  out.push("SKIP  Org read-back: no emacs on PATH");
}

{
  const t = { role: "button", name: "Delete", tag: "button", dom: "td › button", box: [1, 2, 3, 4], text: "", code: "[data-testid=delete-row]", which: { number: 3, of: 10, hidden: 2 }, place: { number: 1, of: 5, in: "td.tools" }, near: { before: "button.edit", after: null } };
  const one = orgReport([{ id: "n1", kind: "element", host: "h", route: "/", url: "https://h/", note: "x", target: t, coveredBy: [] }], { product: "Test" });
  ok("which one is a property, right after what it is", one.includes("    :TARGET:   button \"Delete\"\n    :WHICH:    3 of 10 alike, 2 of them hidden\n"), one);
  ok("place, code word and neighbours are in the data only", !/:PLACE:|:CODE:|:BETWEEN:/.test(one) && /"place": \{ "number": 1.*"near": \{ "before": "button.edit"/.test(one.replace(/"which".*?\},/, "")), one);
  ok("a report is short: the data takes eleven lines", one.split("\n").findIndex(l => l.includes("#+end_src")) - one.split("\n").findIndex(l => l.includes("#+begin_src")) === 12, one);
  const inRow = orgReport([{ id: "n3", kind: "element", host: "h", route: "/", url: "https://h/", note: "x", target: { ...t, which: { number: 2, of: 2, component: { kind: "x-row", number: 1, of: 2 } } }, coveredBy: [] }], { product: "Test" });
  ok("and in which component", inRow.includes("    :WHICH:    2 of 2 alike, in x-row 1 of 2\n"), inRow);
  const { which, code, near, place, ...old } = t, two = orgReport([{ id: "n2", kind: "element", host: "h", route: "/", url: "https://h/", note: "x", target: old, coveredBy: [] }], { product: "Test" });
  ok("and are not there when there is nothing to say", !/:WHICH:|:PLACE:|:CODE:|:BETWEEN:/.test(two), two);
}
console.log(out.join("\n"));
const fails = out.filter(l => l.startsWith("FAIL")).length;
console.log(`\n${out.filter(l => l.startsWith("PASS")).length} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
