"""Bug Jar: opening GitHub issues, with a stand-in for gh. No issue is ever opened.

    python3 test/bug-jar-to-github.py

The tool publishes, so what matters is that nothing goes out unless somebody
saw it and said yes. Runs it in a pseudo-terminal (Linux or macOS).
"""
import json, os, pty, select, subprocess, sys, tempfile, time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOL = str(ROOT / "tools" / "bug-jar-to-github.mjs")
PROMPT = b"[y/N/q] "
results = []

def ok(name, cond, detail=""):
    results.append(bool(cond))
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else f"  -- {detail}"))

GH = """#!/bin/sh
if [ "$1" = repo ]; then printf '%s' "$FAKE_VISIBILITY"; exit 0; fi
printf '%s\\n' "$4 $6" >> "$FAKE_LOG"
cat >> "$FAKE_LOG.bodies"
[ -z "$FAKE_FAIL" ] || exit 1
echo https://github.example/issues/1
"""

WRITE = """
const { orgReport } = require(process.argv[1]);
const base = { kind: "page", version: "1", browser: "b", viewport: [1, 2], found: "2026-12-15T20:00:00Z",
  host: "example.org", route: "/", url: "https://example.org/", target: null };
process.stdout.write(orgReport(JSON.parse(process.argv[2]).map((note, i) => ({ ...base, id: "i" + i, note }))));
"""

def main():
    with tempfile.TemporaryDirectory(prefix="bug-jar-github-") as tmp:
        tmp = Path(tmp)
        (tmp / "gh").write_text(GH)
        (tmp / "gh").chmod(0o755)
        count = 0

        def report(*notes):
            return subprocess.run(["node", "-e", WRITE, str(ROOT / "extension/bug-jar/report-org.js"), json.dumps(notes)],
                                  check=True, capture_output=True, text=True).stdout

        def run(text, answers, visibility="PUBLIC", fail="", stdout=None, args=()):
            """Answer each question in turn. Returns what the terminal showed, the titles sent, and the exit code."""
            nonlocal count
            count += 1
            file, log = tmp / f"{count}.org", tmp / f"{count}.log"
            file.write_text(text)
            env = {**os.environ, "PATH": f"{tmp}{os.pathsep}{os.environ['PATH']}", "FAKE_LOG": str(log),
                   "FAKE_VISIBILITY": visibility, "FAKE_FAIL": fail}
            ours, theirs = pty.openpty()
            proc = subprocess.Popen(["node", TOOL, str(file), "--repo", "a/b", *args], stdin=theirs,
                                    stdout=stdout or theirs, stderr=theirs, env=env, start_new_session=True)
            os.close(theirs)
            if stdout:
                os.write(ours, b"y\n")   # somebody typing at a question they can't see
            shown, asked, deadline = b"", 0, time.monotonic() + 60
            while time.monotonic() < deadline:
                if select.select([ours], [], [], 0.2)[0]:
                    try:
                        data = os.read(ours, 65536)
                    except OSError:
                        break
                    if not data:
                        break
                    shown += data
                    while shown.count(PROMPT) > asked and asked < len(answers):
                        os.write(ours, answers[asked])
                        asked += 1
                elif proc.poll() is not None:
                    break
            else:
                proc.kill()
                shown += b"TIMED OUT"
            code = proc.wait()
            os.close(ours)
            return shown.decode(errors="replace"), log.read_text().splitlines() if log.exists() else [], code

        three = report("one", "two", "three")
        shown, sent, code = run(three, [b"n\n", b"y\n", b"q\n"])
        ok("no, yes, quit: only the yes is sent", sent == ["a/b [example.org] two"] and code == 0, (sent, code, shown[-300:]))
        ok("it says the repository is public, and how many were opened", "in a/b (public)?" in shown and "1 of 3 opened." in shown, shown[-300:])
        ok("it names the title as the heading's", "Title (from the heading): [example.org] one" in shown)
        ok("just Enter is a no", run(three, [b"\n"] * 3)[1] == [])
        shown, sent, _ = run(three, [b"\x04"])
        ok("Ctrl-D opens nothing and ends", sent == [] and "0 of 3 opened." in shown, shown[-300:])
        shown, sent, code = run(three, [b"y\n"] * 3, fail="1")
        ok("a failed create stops the rest", len(sent) == 1 and code == 1, (sent, code))

        with open(tmp / "out.txt", "wb") as f:
            shown, sent, code = run(three, [], stdout=f)
        ok("with the output sent to a file, it refuses: nobody could see the question", sent == [] and code == 1 and "have to be a terminal" in shown, (sent, code, shown))
        piped = subprocess.run(["node", TOOL, str(tmp / "1.org"), "--repo", "a/b"], input="y\n", capture_output=True, text=True,
                               env={**os.environ, "PATH": f"{tmp}{os.pathsep}{os.environ['PATH']}", "FAKE_LOG": str(tmp / "piped.log"), "FAKE_VISIBILITY": "PUBLIC"})
        ok("answers from a pipe are refused", piped.returncode == 1 and not (tmp / "piped.log").exists(), piped.stderr)
        for word in ["", "SOMETHING"]:
            shown, sent, code = run(three, [b"y\n"] * 3, visibility=word)
            ok(f"visibility {word!r} opens nothing", sent == [] and code == 1 and "Can't tell whether" in shown, (sent, code, shown[-300:]))

        red = report("a \x1b[31mred\u202e note").replace("    a \x1b[31mred", "    changed \x1b[31mred")
        shown, _, _ = run(red, [b"q\n"])
        ok("control characters are shown, not obeyed, in warnings and previews", "\x1b[31m" not in shown and "\u202e" not in shown
           and "no longer matches" in shown and shown.count("\\u001b") >= 3, repr(shown[:600]))
        shown, _, code = run(red.replace('"url"', "url"), [])
        ok("and in errors", code == 1 and "\x1b[31m" not in shown and "can't be read" in shown, repr(shown))

        mixed = report("one") + "*** TODO mine\n    secret plans\n"
        ok("an entry written by hand isn't offered", run(mixed, [b"y\n"] * 2)[1] == ["a/b [example.org] one"])
        ok("unless asked for", run(mixed, [b"y\n"] * 2, args=["--hand-written"])[1] == ["a/b [example.org] one", "a/b [example.org] mine"])
        ambiguous = report("one").replace("    #+NAME: bug-jar-note-i0\n", "")
        shown, sent, code = run(ambiguous, [b"y\n"])
        ok("a finding that can't be told apart is never offered", sent == [] and code == 1 and "can't tell which" in shown, shown)

    print(f"\n{sum(results)} passed, {len(results) - sum(results)} failed")
    return 0 if all(results) else 1

sys.exit(main())
