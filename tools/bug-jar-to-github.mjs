#!/usr/bin/env node
/*
 * Open GitHub issues from a Bug Jar file, one at a time, each after a yes.
 *
 *   node tools/bug-jar-to-github.mjs report.org --repo owner/name [--host h] [--state TODO]
 *
 * It shows each issue exactly as it would be sent, then asks. A finding holds
 * page addresses and visible text, and an issue in a public repository is
 * public at once, so there is no "yes to all". Needs GitHub's own gh, signed in.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { filterFindings, parseBugJarOrg, toGitHubIssues } from './bug-jar-convert.mjs';

const USAGE = 'Usage: node bug-jar-to-github.mjs <file.org> --repo <owner/name> [--host <host>] [--state <state>]';
const gh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'inherit'] }).trim();

async function main() {
    const { values: opts, positionals } = parseArgs({
        allowPositionals: true,
        options: { repo: { type: 'string' }, host: { type: 'string' }, state: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    });
    if (opts.help) return console.log(USAGE);
    if (positionals.length !== 1 || !opts.repo) throw new Error(USAGE);
    if (!process.stdin.isTTY) throw new Error('This asks before each issue, so it has to run in a terminal.');

    const all = parseBugJarOrg(readFileSync(positionals[0], 'utf8'));
    for (const w of all.warnings) console.error(`warning: ${w}`);
    const issues = toGitHubIssues(filterFindings(all, opts));
    if (!issues.length) throw new Error(`None of the ${all.findings.length} findings match.`);

    const visibility = gh(['repo', 'view', opts.repo, '--json', 'visibility', '--jq', '.visibility']).toLowerCase();
    // Page text can hold terminal control codes; show them instead of obeying them.
    const show = s => s.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, c => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
    const ask = createInterface({ input: process.stdin, output: process.stdout });
    let sent = 0;
    try {
        for (const [i, issue] of issues.entries()) {
            console.log(`\n${'='.repeat(70)}\n${i + 1} of ${issues.length}: ${show(issue.title)}\n${'-'.repeat(70)}\n${show(issue.body)}\n`);
            const answer = (await ask.question(`Open this issue in ${opts.repo} (${visibility})? [y/N/q] `)).trim().toLowerCase();
            if (answer === 'q') break;
            if (answer !== 'y' && answer !== 'yes') continue;
            console.log(gh(['issue', 'create', '--repo', opts.repo, '--title', issue.title, '--body-file', '-'], issue.body));
            sent++;
        }
    } finally {
        ask.close();
        console.log(`\n${sent} of ${issues.length} opened.`);
    }
}

main().catch(err => {
    console.error(`bug-jar-to-github: ${err.message}`);
    process.exitCode = 1;
});
