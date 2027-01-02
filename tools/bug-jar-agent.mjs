#!/usr/bin/env node
/*
 * Bug Jar for agents: one finding at a time, short answers, no questions.
 *
 *   node tools/bug-jar-agent.mjs list  report.org [--host h] [--state TODO]
 *   node tools/bug-jar-agent.mjs show  report.org <id>
 *   node tools/bug-jar-agent.mjs issue report.org <id> --repo owner/name [--label bug]
 *   node tools/bug-jar-agent.mjs issue report.org <id> --repo owner/name [--label bug] --send <code>
 *
 * <id> is the finding's ID, or the start of it. "issue" shows the issue and
 * opens nothing. It ends with a code that stands for exactly that text in
 * exactly that repository, as public or private as it was. Only the same code
 * sends it. If anything has changed, nothing is sent. What is sent is read
 * back from GitHub before this says that it is there.
 *
 * Before it sends, it writes a receipt for that finding in that repository, in
 * ~/.local/state/bug-jar (or BUG_JAR_STATE). Only one process can write it, and
 * while it is there the finding isn't sent again from this computer, confirmed
 * or not. GitHub has no "only if it isn't there", so two computers can still
 * open the same issue: let one agent do the sending.
 *
 * An issue can hold page addresses and visible text, and in a public
 * repository it is public at once. Let the person you work for see the preview
 * before you use the code. At a terminal, bug-jar-to-github.mjs asks instead.
 *
 * Node's own modules only. "issue" needs GitHub's own gh, signed in.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { filterFindings, parseBugJarOrg, toGitHubIssues, toMarkdown, visible } from './bug-jar-convert.mjs';

const USAGE = `Usage:
  node bug-jar-agent.mjs list  <file.org> [--host <host>] [--state <state>]
  node bug-jar-agent.mjs show  <file.org> <id>
  node bug-jar-agent.mjs issue <file.org> <id> --repo <owner/name> [--label <label>]...
      a preview; opens nothing
  node bug-jar-agent.mjs issue <file.org> <id> --repo <owner/name> [--label <label>]... --send <code>
      sends what the preview showed`;

const say = text => console.log(visible(text));
const gh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'inherit'] }).trim();

function pick(doc, id) {
    const found = doc.findings.filter(f => f.id && f.id.toLowerCase().startsWith(id.toLowerCase()));
    if (id.length < 4) throw new Error('Give at least four characters of the ID.');
    if (!found.length) throw new Error(`No finding has an ID that starts with "${id}". "list" shows them.`);
    if (found.length > 1) throw new Error(`${found.length} findings have an ID that starts with "${id}". Give more of it.`);
    return found[0];
}

function list(all, opts) {
    const { findings } = filterFindings(all, opts);
    if (!findings.length) throw new Error(`None of the ${all.findings.length} findings match.`);
    say(`${findings.length} of ${all.findings.length} findings. ID, state, page, words:`);
    const few = Math.max(8, ...findings.map(f => {     // as few characters as tell them all apart
        const others = all.findings.filter(o => o !== f && o.id && f.id);
        let n = 8;
        while (n < (f.id?.length ?? 0) && others.some(o => o.id.slice(0, n) === f.id.slice(0, n))) n++;
        return n;
    }));
    for (const f of findings) say(`${(f.id ?? '(no ID)').slice(0, few)}  ${f.state ?? '-'}  ${f.host ?? ''}${f.route ?? ''}  ${f.summary}`);
}

// One receipt for each finding in each repository. 'wx' lets one process make it, and only one.
function receiptFor(repo, finding) {
    const dir = process.env.BUG_JAR_STATE || join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'bug-jar');
    const file = join(dir, `${createHash('sha256').update(JSON.stringify([repo.toLowerCase(), finding.id])).digest('hex').slice(0, 24)}.json`);
    const known = { repo, finding: finding.id, started: new Date().toISOString() };
    const write = (more, flag) => writeFileSync(file, `${JSON.stringify({ ...known, ...more }, null, 2)}\n`, { flag });
    return {
        held: `Until somebody has looked, this finding is held back here: ${file}`,
        take() {
            mkdirSync(dir, { recursive: true });
            try { return write({ state: 'sending' }, 'wx'); } catch (err) { if (err.code !== 'EEXIST') throw err; }
            let was = {};
            try { was = JSON.parse(readFileSync(file, 'utf8')); } catch { /* another process is writing it now */ }
            if (was.state === 'confirmed') throw new Error(`This finding has already been sent: ${was.url}. Nothing was sent. If that issue is gone and it should be opened again, delete ${file} first.`);
            throw new Error(`This finding is being sent by another process, or was sent and never confirmed${was.url ? `: ${was.url}` : ''}${was.started ? ` (${was.started})` : ''}. Nothing was sent now. Look in ${repo} for ${finding.id}. If it isn't there, delete ${file} and send again.`);
        },
        note: more => write(more, 'w'),
        drop: () => rmSync(file, { force: true }),
    };
}

function issue(finding, { repo: asked, send, label: labels = [] }) {
    if (!asked) throw new Error(`--repo is missing.\n\n${USAGE}`);
    // A name can lead to another host when gh's settings change. The address it leads to now can't.
    const found = JSON.parse(gh(['repo', 'view', asked, '--json', 'url,visibility']));
    const repo = found.url, visibility = String(found.visibility).toLowerCase();
    if (!/^https:\/\/[^/]+\/[^/]+\/[^/]+$/.test(repo)) throw new Error(`Can't tell where ${asked} is. Nothing was sent.`);
    if (!['public', 'private', 'internal'].includes(visibility)) throw new Error(`Can't tell whether ${repo} is public. Nothing was sent.`);
    const [{ title, body }] = toGitHubIssues({ findings: [finding] });
    const code = createHash('sha256').update(JSON.stringify([repo.toLowerCase(), visibility, title, body, labels])).digest('hex').slice(0, 10);

    if (send !== undefined && send !== code) {
        throw new Error('That code belongs to another preview: the finding, the labels, the repository or who can see it is not the same. Nothing was sent. Preview it again.');
    }
    const receipt = receiptFor(repo, finding);
    if (send !== undefined) receipt.take();   // before the look, so that two can't both look and then both send
    let there;
    try {
        // The search knows every issue but learns of a new one late; the plain list has the newest at once.
        const issues = args => JSON.parse(gh(['issue', 'list', '--repo', repo, '--state', 'all', '--json', 'url,state,body',
            '--jq', `[.[] | select(.body | contains(${JSON.stringify(finding.id)})) | {url, state}]`, ...args]) || '[]');
        there = [...new Map([...issues(['--search', `"${finding.id}" in:body`]), ...issues(['--limit', '100'])]
            .map(i => [i.url, i])).values()];
    } catch (err) {
        if (send !== undefined) receipt.drop();   // nothing has been sent yet
        throw err;
    }
    if (there.length && send !== undefined) receipt.drop();
    if (there.length) throw new Error(`This finding is in ${repo} already: ${there.map(i => `${i.url} (${i.state.toLowerCase()})`).join(', ')}. Nothing was sent.`);

    if (send === undefined) {
        say(`PREVIEW. No issue has been opened.\nRepository: ${repo} (${visibility}${visibility === 'public' ? ': anyone can read it at once' : ''})\nLabels: ${labels.join(', ') || 'none'}\nTitle: ${title}\n${'-'.repeat(70)}\n${body}\n${'-'.repeat(70)}`);
        return say(`Show this to the person you work for. If they say yes, send exactly this with:\n  --send ${code}`);
    }

    let url;
    try {
        url = gh(['issue', 'create', '--repo', repo, '--title', title, ...labels.flatMap(l => ['--label', l]), '--body-file', '-'], body).split('\n').at(-1);
    } catch {
        receipt.note({ state: 'unconfirmed' });
        throw new Error(`gh stopped while opening the issue. It may or may not have been opened. Look in ${repo} for ${finding.id}. ${receipt.held}`);
    }
    receipt.note({ state: 'unconfirmed', url });
    let back;
    try {
        back = JSON.parse(gh(['issue', 'view', url, '--json', 'title,body,number']));
    } catch {
        throw new Error(`GitHub answered ${url}, but the issue could not be read back. Look there. ${receipt.held}`);
    }
    const plain = text => text.replace(/\r\n/g, '\n').trimEnd();
    if (back.title !== title || plain(back.body) !== plain(body)) throw new Error(`${url} was opened, but it does not hold what was sent. Look there. ${receipt.held}`);
    receipt.note({ state: 'confirmed', url });
    say(`Opened and read back: issue ${back.number} in ${repo} (${visibility}), "${back.title}"\n${url}`);
}

try {
    const { values: opts, positionals: [command, file, id, ...rest] } = parseArgs({
        allowPositionals: true,
        options: { host: { type: 'string' }, state: { type: 'string' }, repo: { type: 'string' }, label: { type: 'string', multiple: true }, send: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    });
    if (opts.help) {
        console.log(USAGE);
    } else {
        if (!['list', 'show', 'issue'].includes(command) || !file || rest.length || (command === 'list') !== (id === undefined)) throw new Error(USAGE);
        const all = parseBugJarOrg(readFileSync(file, 'utf8'));
        for (const w of all.warnings) console.error(visible(`warning: ${w}`));
        if (command === 'list') list(all, opts);
        else if (command === 'show') say(toMarkdown({ ...all, findings: [pick(all, id)] }));
        else issue(pick(all, id), opts);
    }
} catch (err) {
    console.error(visible(`bug-jar-agent: ${err.message}`));
    process.exitCode = 1;
}
