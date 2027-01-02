/*
 * Bug Jar for agents, with a stand-in for gh. No issue is ever opened.
 *
 *   node test/bug-jar-agent.mjs        (Linux or macOS)
 *
 * The tool publishes for somebody who isn't at a terminal, so what matters is
 * that nothing goes out but what the preview showed, once, to the same place.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOL = fileURLToPath(new URL('../tools/bug-jar-agent.mjs', import.meta.url));
const EXAMPLE = readFileSync(new URL('../docs/bug-jar-example.org', import.meta.url), 'utf8');
const ID = 'f63318ad-59df-4387-915f-fbb5dfaa9874';
const dir = mkdtempSync(join(tmpdir(), 'bug-jar-agent-'));
const results = [];
const ok = (name, cond, detail = '') => { results.push(!!cond); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : `  -- ${detail}`}`); };

// The stand-in keeps the issue it was given, and answers with it. FAKE_* bends it.
writeFileSync(join(dir, 'gh'), `#!/usr/bin/env node
const fs = require('fs'), at = process.env.FAKE_LOG, [a, b] = process.argv.slice(2);
const seen = process.env.FAKE_VISIBILITY || 'PRIVATE';
if (a === 'repo') console.log(process.argv.includes('visibility') ? seen : JSON.stringify({ visibility: seen, url: 'https://' + (process.env.GH_HOST || 'github.example') + '/' + process.argv[4] }));
else if (b === 'list' && process.env.FAKE_BUSY && !process.argv.includes('--jq')) console.log(JSON.stringify([{ url: '', state: 'OPEN', body: 'x'.repeat(3e6) }]));
else if (b === 'list') console.log((process.argv.includes('--search') ? process.env.FAKE_FOUND : process.env.FAKE_NEWEST) || '[]');
else if (b === 'create' && process.env.FAKE_REFUSES) process.exit(1);
else if (b === 'create') { fs.appendFileSync(at, JSON.stringify({ args: process.argv.slice(2), body: fs.readFileSync(0, 'utf8') }) + '\\n'); console.log('https://github.example/a/b/issues/7'); }
else if (b === 'view') { if (process.env.FAKE_LOST) process.exit(1); const s = JSON.parse(fs.readFileSync(at, 'utf8').trim().split('\\n').at(-1)); console.log(JSON.stringify({ number: 7, title: process.env.FAKE_TITLE || s.args[s.args.indexOf('--title') + 1], body: process.env.FAKE_BODY ? s.body + process.env.FAKE_BODY : s.body.replaceAll('\\n', '\\r\\n') })); }
`);
chmodSync(join(dir, 'gh'), 0o755);

let n = 0;
function run(text, args, env = {}) {
    const file = join(dir, `${++n}.org`), log = join(dir, `${n}.log`);
    writeFileSync(file, text);
    const [command, ...rest] = args;
    const r = spawnSync(process.execPath, [TOOL, command, file, ...rest], { encoding: 'utf8', input: '', env: { ...process.env, GH_HOST: '', PATH: dir + delimiter + process.env.PATH, FAKE_LOG: log, BUG_JAR_STATE: join(dir, `state${n}`), ...env } });
    const sent = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
    return { ...r, sent };
}
const codeIn = r => r.stdout.match(/--send (\w+)/)?.[1];
const REPO = ['--repo', 'a/b'];

try {
    let r = run(EXAMPLE, ['list']);
    ok('list gives one line for the finding, with a short ID', r.status === 0 && /^f63318ad {2}TODO {2}chat\.example\.org\/new {2}After I close Help/m.test(r.stdout), r.stdout + r.stderr);
    const twin = EXAMPLE + '\n' + EXAMPLE.slice(EXAMPLE.indexOf('*** TODO')).replaceAll(ID, ID.slice(0, -1) + '5');
    r = run(twin, ['list']);
    ok('IDs that begin alike are shown long enough to tell apart', r.stdout.includes(ID) && r.stdout.includes(ID.slice(0, -1) + '5'), r.stdout + r.stderr);
    ok('an ID that fits two is refused', run(twin, ['show', 'f633']).status === 1);
    r = run(EXAMPLE, ['list', '--state', 'DONE']);
    ok('a filter that leaves nothing is an error, not an empty answer', r.status === 1 && /None of the 1/.test(r.stderr), r.stderr);
    r = run(EXAMPLE, ['show', 'F63318AD']);
    ok('show gives the finding as Markdown', r.status === 0 && /Covered by \| `dialog "Help"`/.test(r.stdout), r.stdout + r.stderr);
    ok('an unknown ID is an error', run(EXAMPLE, ['show', 'deadbeef']).status === 1);

    const preview = run(EXAMPLE, ['issue', 'f63318ad', ...REPO]), code = codeIn(preview);
    ok('issue without a code sends nothing and says so', preview.status === 0 && !preview.sent.length && /PREVIEW\. No issue has been opened/.test(preview.stdout) && code, preview.stdout + preview.stderr);
    r = run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code]);
    ok('the code sends it once, and it is read back', r.status === 0 && r.sent.length === 1 && /Opened and read back: issue 7 in https:\/\/github\.example\/a\/b \(private\)/.test(r.stdout), r.stdout + r.stderr);
    ok('what is sent is what the preview showed', r.sent.length === 1 && preview.stdout.includes(r.sent[0].body) && preview.stdout.includes(r.sent[0].args[r.sent[0].args.indexOf('--title') + 1]));

    const refused = (name, x, words) => ok(name, x.status === 1 && !x.sent.length && words.test(x.stderr), x.stdout + x.stderr);
    refused('a made-up code sends nothing', run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', 'yes']), /Nothing was sent/);
    refused('an empty code sends nothing', run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', '']), /Nothing was sent/);
    refused('the code is no good when the note has changed', run(EXAMPLE.replaceAll('no longer starts', 'never starts'), ['issue', 'f63318ad', ...REPO, '--send', code]), /Nothing was sent/);
    refused('nor for another repository', run(EXAMPLE, ['issue', 'f63318ad', '--repo', 'a/c', '--send', code]), /Nothing was sent/);
    refused('nor when the repository has become public', run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code], { FAKE_VISIBILITY: 'PUBLIC' }), /Nothing was sent/);
    refused('nor when nobody can tell who sees it', run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code], { FAKE_VISIBILITY: 'SECRET' }), /Nothing was sent/);
    const there = JSON.stringify([{ url: 'https://github.example/a/b/issues/3', state: 'CLOSED', body: `x ${ID} y` }]);
    refused('a finding that is there already is not opened again', run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code], { FAKE_FOUND: there }), /already: https:\/\/github\.example\/a\/b\/issues\/3 \(closed\)/);
    refused('nor when only the list of the newest has it', run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code], { FAKE_NEWEST: there }), /already/);
    const labelled = run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--label', 'bug', '--label', 'chat']);
    ok('labels stand in the preview', /^Labels: bug, chat$/m.test(labelled.stdout), labelled.stdout + labelled.stderr);
    r = run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--label', 'bug', '--label', 'chat', '--send', codeIn(labelled)]);
    ok('and are sent', r.status === 0 && r.sent[0]?.args.join(' ').includes('--label bug --label chat'), r.stdout + r.stderr);
    refused('the code is no good for other labels', run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--label', 'bug', '--send', codeIn(labelled)]), /Nothing was sent/);
    r = run(EXAMPLE, ['issue', 'f63318ad', ...REPO], { FAKE_VISIBILITY: 'PUBLIC' });
    ok('a public repository is said to be public in the preview', /public: anyone can read it at once/.test(r.stdout), r.stdout);
    r = run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code], { FAKE_LOST: '1' });
    ok('an issue that cannot be read back is not called opened', r.status === 1 && !/Opened and read back/.test(r.stdout) && /could not be read back[\s\S]*\.json/.test(r.stderr), r.stdout + r.stderr);
    r = run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code], { FAKE_TITLE: 'something else' });
    ok('nor one that holds something else', r.status === 1 && /does not hold what was sent[\s\S]*\.json/.test(r.stderr), r.stdout + r.stderr);
    r = run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code], { FAKE_BODY: '\nAdded by a robot' });
    ok('nor one whose text was changed on the way', r.status === 1 && /does not hold what was sent/.test(r.stderr), r.stdout + r.stderr);
    ok('the preview names the full address', /^Repository: https:\/\/github\.example\/a\/b \(private\)$/m.test(preview.stdout), preview.stdout);
    refused('the code is no good when the same name leads to another host', run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code], { GH_HOST: 'github.other' }), /Nothing was sent/);
    r = run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code]);
    ok('it is sent to the address the preview named', r.sent[0]?.args[r.sent[0].args.indexOf('--repo') + 1] === 'https://github.example/a/b', JSON.stringify(r.sent));
    ok('a repository with megabytes of issues can be used', run(EXAMPLE, ['issue', 'f63318ad', ...REPO], { FAKE_BUSY: '1' }).status === 0);
    // Sophie's race: two senders with the same code, and a GitHub that hasn't the issue yet when either looks.
    const shared = join(dir, 'race'), log = join(dir, 'race.log'), file = join(dir, 'race.org');
    writeFileSync(file, EXAMPLE);
    const sender = () => new Promise(done => {
        const p = spawn(process.execPath, [TOOL, 'issue', file, 'f63318ad', ...REPO, '--send', code], { env: { ...process.env, GH_HOST: '', PATH: dir + delimiter + process.env.PATH, FAKE_LOG: log, BUG_JAR_STATE: shared } });
        let err = ''; p.stderr.on('data', d => { err += d; }); p.on('close', status => done({ status, err }));
    });
    const both = await Promise.all([sender(), sender(), sender()]);
    ok('three senders at once open one issue', readFileSync(log, 'utf8').trim().split('\n').length === 1 && both.filter(b => b.status === 0).length === 1, JSON.stringify(both));
    ok('and the others say why', both.filter(b => b.status !== 0).every(b => /already been sent|being sent/.test(b.err)), JSON.stringify(both));
    const state = { BUG_JAR_STATE: join(dir, 'kept') };
    r = run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code], { ...state, FAKE_LOST: '1' });
    refused('after a send nobody could confirm, it is not sent again', run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code], state), /never confirmed[\s\S]*https:\/\/github\.example\/a\/b\/issues\/7[\s\S]*\.json/);
    ok('but a preview can still be made', run(EXAMPLE, ['issue', 'f63318ad', ...REPO], state).status === 0);
    state.BUG_JAR_STATE = join(dir, 'failed');
    r = run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code], { ...state, FAKE_REFUSES: '1' });
    ok('a create that fails is not called certain either way', r.status === 1 && /may or may not have been opened[\s\S]*\.json/.test(r.stderr), r.stderr);
    refused('and holds the next one back too', run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code], state), /never confirmed/);
    state.BUG_JAR_STATE = join(dir, 'found');
    run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code], { ...state, FAKE_FOUND: there });
    ok('a refusal before anything was sent holds nothing back', run(EXAMPLE, ['issue', 'f63318ad', ...REPO, '--send', code], state).status === 0);

    // What is hidden in the preview must not come alive on GitHub.
    const turned = EXAMPLE.replaceAll('clicking the mic', 'clicking \u202ethe\u2069 mic');
    const p2 = run(turned, ['issue', 'f63318ad', ...REPO]);
    r = run(turned, ['issue', 'f63318ad', ...REPO, '--send', codeIn(p2)]);
    const got = r.sent[0], title2 = got?.args[got.args.indexOf('--title') + 1];
    ok('a character that turns the text around is sent as the six letters the preview showed', r.status === 0 && title2.includes('\\u202ethe') && !/[\u202e\u2069]/.test(title2 + got.body)
        && p2.stdout.includes(title2) && p2.stdout.includes(got.body), r.stdout + r.stderr);
    ok('no repository, no issue', run(EXAMPLE, ['issue', 'f63318ad']).status === 1);
    ok('a command that does not exist is an error', run(EXAMPLE, ['send', 'f63318ad']).status === 1);
} finally {
    rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${results.filter(Boolean).length} of ${results.length} passed`);
process.exitCode = results.every(Boolean) ? 0 : 1;
