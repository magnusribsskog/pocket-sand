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
 * sends nothing. It ends with a code that stands for exactly that text in
 * exactly that repository, as public or private as it was. Only the same code
 * sends it. If anything has changed, nothing is sent. What is sent is read
 * back from GitHub before this says that it is there.
 *
 * An issue can hold page addresses and visible text, and in a public
 * repository it is public at once. Let the person you work for see the preview
 * before you use the code. At a terminal, bug-jar-to-github.mjs asks instead.
 *
 * Node's own modules only. "issue" needs GitHub's own gh, signed in.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { filterFindings, parseBugJarOrg, toGitHubIssues, toMarkdown, visible } from './bug-jar-convert.mjs';

const USAGE = `Usage:
  node bug-jar-agent.mjs list  <file.org> [--host <host>] [--state <state>]
  node bug-jar-agent.mjs show  <file.org> <id>
  node bug-jar-agent.mjs issue <file.org> <id> --repo <owner/name> [--label <label>]...
      a preview; sends nothing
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
    // The search knows every issue but learns of a new one late; the plain list has the newest at once.
    const issues = args => JSON.parse(gh(['issue', 'list', '--repo', repo, '--state', 'all', '--json', 'url,state,body',
        '--jq', `[.[] | select(.body | contains(${JSON.stringify(finding.id)})) | {url, state}]`, ...args]) || '[]');
    const there = [...new Map([...issues(['--search', `"${finding.id}" in:body`]), ...issues(['--limit', '100'])]
        .map(i => [i.url, i])).values()];
    if (there.length) throw new Error(`This finding is in ${repo} already: ${there.map(i => `${i.url} (${i.state.toLowerCase()})`).join(', ')}. Nothing was sent.`);

    if (send === undefined) {
        say(`PREVIEW. Nothing has been sent.\nRepository: ${repo} (${visibility}${visibility === 'public' ? ': anyone can read it at once' : ''})\nLabels: ${labels.join(', ') || 'none'}\nTitle: ${title}\n${'-'.repeat(70)}\n${body}\n${'-'.repeat(70)}`);
        return say(`Show this to the person you work for. If they say yes, send exactly this with:\n  --send ${code}`);
    }

    const url = gh(['issue', 'create', '--repo', repo, '--title', title, ...labels.flatMap(l => ['--label', l]), '--body-file', '-'], body).split('\n').at(-1);
    let back;
    try {
        back = JSON.parse(gh(['issue', 'view', url, '--json', 'title,body,number']));
    } catch {
        throw new Error(`GitHub answered ${url}, but the issue could not be read back. Look there before you try again.`);
    }
    const plain = text => text.replace(/\r\n/g, '\n').trimEnd();
    if (back.title !== title || plain(back.body) !== plain(body)) throw new Error(`${url} was opened, but it does not hold what was sent. Look there before you try again.`);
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
