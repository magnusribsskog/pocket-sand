// Run with node test/bug-jar-issue.mjs. From the jar to GitHub's form: addresses only, nothing is opened.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parseBugJarOrg, toGitHubIssues } from '../tools/bug-jar-convert.mjs';
const require = createRequire(import.meta.url);
const load = file => { const module = { exports: {} }; new Function('module', readFileSync(new URL(`../extension/bug-jar/${file}`, import.meta.url), 'utf8'))(module); return Object.keys(module.exports).length ? module.exports : null; };
const { repository, issue, draft, MAX_URL } = load('issue.js');
const { orgReport } = load('report-org.js') ?? globalThis.ReportOrg;

for (const [typed, want] of [['a/b', 'a/b'], [' a/b ', 'a/b'], ['https://github.com/a/b', 'a/b'], ['github.com/a/b/issues?q=x', 'a/b'], ['https://github.com/a/b.git', 'a/b'], ['a/b.c-d_e', 'a/b.c-d_e'],
    ['', ''], ['a', ''], ['a/..', ''], ['https://evil.test/a/b', ''], ['a b/c', ''], ['-a/b', ''], ['a/b c', '']]) assert.equal(repository(typed), want, typed);

const target = { role: 'button', name: 'Send `now` | later', tag: 'button', disabled: true, box: [1, 2, 3, 4], dom: 'main › button', text: '', which: { number: 2, of: 3, hidden: 1, component: { number: 1, of: 2 } } };
const base = { id: 'f63318ad-59df-4387-915f-fbb5dfaa9874', kind: 'element', found: '2026-12-27T09:15:00.000Z', url: 'https://chat.example.org/new', host: 'chat.example.org', route: '/new',
    browser: 'Chrome 131 on Linux', version: '0.9.2', viewport: [1200, 800], coveredBy: [{ role: 'dialog', name: 'Help', tag: 'div' }] };
const cases = [
    { ...base, note: 'The mic is dead.\n\n1. ask @someone about #12, <b>now</b>\n  see https://x.test/a_b?c=1.', target },
    { ...base, note: '', target },
    { ...base, kind: 'page', note: 'a '.repeat(80), target: null, coveredBy: [] },
    { ...base, note: 'pay \u202eeno\u2069\tnow', target: { ...target, name: 'Se\u202end' } },
];
for (const f of cases) {
    const [there] = toGitHubIssues(parseBugJarOrg(orgReport([f], { product: 'Pocket Sand' })));
    const here = issue(f);
    assert.equal(here.title, there.title);
    assert.equal(here.body, there.body, 'the panel and the converter write the same issue');
}

const read = d => { const u = new URL(d.url); return { at: u.origin + u.pathname, title: u.searchParams.get('title'), body: u.searchParams.get('body') }; };
let d = draft('a/b', cases[0]);
assert.deepEqual(read(d), { at: 'https://github.com/a/b/issues/new', title: issue(cases[0]).title, body: issue(cases[0]).body });
assert.equal(d.clipboard, '');
d = draft('a/b', { ...cases[0], target: { ...target, dom: 'x › '.repeat(900) } });
assert.equal(read(d).body, issue(cases[0]).short, 'the exact data gives way first');
d = draft('a/b', { ...cases[0], note: 'æ'.repeat(4000) });
assert.ok(d.url.length <= MAX_URL && /clipboard/.test(read(d).body) && d.clipboard.includes('æ'.repeat(4000)), 'and the words are never cut');
assert.throws(() => draft('nowhere', cases[0]), /owner\/name/);
console.log('Issues: repositories, the same text as the converter, and long reports passed.');
