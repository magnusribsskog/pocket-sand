#!/usr/bin/env node
/*
 * Open GitHub issues from a Bug Jar file, one at a time, each after a yes.
 *
 *   node tools/bug-jar-to-github.mjs report.org --repo owner/name [--host h] [--state TODO]
 *
 * It shows each issue exactly as it would be sent, then asks. A finding holds
 * page addresses and visible text, and an issue in a public repository is
 * public at once, so there is no "yes to all", and it only runs where the
 * question can be seen. Entries written by hand are left out unless you add
 * --hand-written. Needs GitHub's own gh, signed in.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { filterFindings, parseBugJarOrg, toGitHubIssues, visible } from './bug-jar-convert.mjs';

const USAGE = 'Usage: node bug-jar-to-github.mjs <file.org> --repo <owner/name> [--host <host>] [--state <state>] [--hand-written]';
const gh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'inherit'] }).trim();

async function main() {
    const { values: opts, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            repo: { type: 'string' }, host: { type: 'string' }, state: { type: 'string' },
            'hand-written': { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h' },
        },
    });
    if (opts.help) return console.log(USAGE);
    if (positionals.length !== 1 || !opts.repo) throw new Error(USAGE);
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('This shows each issue and asks before opening it, so input and output both have to be a terminal.');

    const all = parseBugJarOrg(readFileSync(positionals[0], 'utf8'));
    for (const w of all.warnings) console.log(visible(`Warning: ${w}`));
    const issues = toGitHubIssues(filterFindings(all, { ...opts, handWritten: opts['hand-written'] }));
    if (!issues.length) throw new Error(`None of the ${all.findings.length} findings match.`);

    const visibility = gh(['repo', 'view', opts.repo, '--json', 'visibility', '--jq', '.visibility']).toLowerCase();
    if (!['public', 'private', 'internal'].includes(visibility)) throw new Error(`Can't tell whether ${opts.repo} is public, so nothing was opened.`);

    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const closed = new Promise(done => prompt.once('close', () => done('q')));   // Ctrl-C or Ctrl-D is a no to the rest
    let sent = 0;
    try {
        for (const [i, issue] of issues.entries()) {
            console.log(`\n${'='.repeat(70)}\n${i + 1} of ${issues.length}\nTitle (from the heading): ${visible(issue.title)}\n${'-'.repeat(70)}\n${visible(issue.body)}\n`);
            const answer = await Promise.race([prompt.question(`Open this issue in ${opts.repo} (${visibility})? [y/N/q] `), closed]);
            if (/^\s*q/i.test(answer)) break;
            if (!/^\s*y(es)?\s*$/i.test(answer)) continue;
            console.log(visible(gh(['issue', 'create', '--repo', opts.repo, '--title', issue.title, '--body-file', '-'], issue.body)));
            sent++;
        }
    } finally {
        prompt.close();
        console.log(`\n${sent} of ${issues.length} opened.`);
    }
}

main().catch(err => {
    console.error(visible(`bug-jar-to-github: ${err.message}`));
    process.exitCode = 1;
});
