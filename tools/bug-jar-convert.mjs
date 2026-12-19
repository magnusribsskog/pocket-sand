#!/usr/bin/env node
/*
 * Bug Jar converter: .org to JSON, Markdown, GitHub issue payloads or CSV.
 *
 *   node tools/bug-jar-convert.mjs report.org -f md
 *   node tools/bug-jar-convert.mjs report.org -f gh --host app.example.org
 *   node tools/bug-jar-convert.mjs report.org -f md --split ./issues
 *   cat report.org | node tools/bug-jar-convert.mjs - -f csv > bugs.csv
 *
 * Node's own modules only, and nothing is sent anywhere. The parser and the
 * formatters are exported, for tests and for other tools.
 *
 * The .org file is a living document: people change states, rewrite notes and
 * add things. So the words come from the Org text, and the exact data comes
 * from the JSON block. A file this cannot read properly is an error that names
 * the line, never an empty result.
 *
 * Designed by Gemini with Magnus Ribsskog.
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/** The newest #+BUG_JAR_FORMAT this reads. Files from before the header count as 0. */
export const FORMAT = 1;

const STATES = ['TODO', 'DONE', 'IN-PROGRESS', 'WAITING', 'WONTFIX'];
const FORMATS = ['json', 'md', 'gh', 'csv'];

/** Undo report-org.js's indentation and its guard(): take one comma away. */
export function unguard(line, indent = '    ') {
    const body = indent && line.startsWith(indent) ? line.slice(indent.length) : line;
    return body.replace(/^(\s*),(,*(?:\*|#\+|#(?:\s|$)))/, '$1$2');
}

function readFormat(value) {
    if (value === undefined) return 0;
    if (!/^\d+$/.test(value)) throw new Error(`#+BUG_JAR_FORMAT should be a number, not "${value}".`);
    const n = Number(value);
    if (n > FORMAT) throw new Error(`This file is Bug Jar format ${n}, and this converter reads up to ${FORMAT}. Get the newer converter.`);
    return n;
}

/**
 * Read a Bug Jar .org file.
 * Returns { formatVersion, title, meta, findings, warnings }.
 */
export function parseBugJarOrg(text) {
    const lines = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
    const meta = {};
    const states = new Set(STATES);
    const findings = [];
    const warnings = [];

    let host = null;
    let route = null;
    let current = null;
    let open = null;   // the drawer or block being read: { name, end, indent, line, buf }

    function finish() {
        if (!current) return;
        const { properties, line } = current;
        if (!current.data) warnings.push(`line ${line}: "${current.summary}" has no data block, so only its Org text was read.`);
        const data = current.data || {};
        const prop = key => (properties[key] && properties[key] !== '-' ? properties[key] : null);

        // Headings are cut at 120 characters and the :URL: property at 500; the JSON's address is whole.
        const url = data.url ?? prop('URL');
        let where = { host: current.host, route: current.route };
        try {
            const u = new URL(url);
            where = { host: u.hostname || '(local file)', route: u.pathname || '/' };
        } catch { /* no usable address: keep the headings */ }

        findings.push({
            id: data.id ?? prop('ID'),
            state: current.state,
            summary: current.summary,
            ...where,
            url,
            kind: data.kind ?? prop('KIND'),
            found: data.found ?? prop('FOUND'),   // ISO time, or before format 1 only local time to the minute
            browser: data.browser ?? prop('BROWSER'),
            version: data.version ?? prop('VERSION'),
            note: current.note === null || current.note === '(nothing written)' ? '' : current.note,
            target: data.target ?? null,
            coveredBy: Array.isArray(data.coveredBy) ? data.coveredBy : [],
            viewport: Array.isArray(data.viewport) ? data.viewport : null,
            properties,
        });
        current = null;
    }

    function close(lineNo) {
        if (open.name === 'quote') current.note = open.buf.join('\n');
        if (open.name === 'json') {
            let data;
            try {
                data = JSON.parse(open.buf.join('\n'));
            } catch (err) {
                throw new Error(`line ${lineNo}: the JSON in "${current.summary}" can't be read: ${err.message}`);
            }
            if (!data || typeof data !== 'object' || Array.isArray(data)) {
                throw new Error(`line ${lineNo}: the JSON in "${current.summary}" is not an object.`);
            }
            current.data = data;
        }
        open = null;
    }

    lines.forEach((line, i) => {
        const lineNo = i + 1;
        const heading = line.match(/^(\*+) +(.*)$/);

        if (open) {
            // To Org, a heading ends everything. An unclosed block must not swallow the finding after it.
            if (heading) throw new Error(`line ${open.line}: this ${open.what} is never closed.`);
            if (open.end.test(line)) return close(lineNo);
            if (open.name === 'drawer') {
                const m = line.match(/^\s*:([^\s:]+):\s*(.*)$/);
                if (m) current.properties[m[1].toUpperCase()] = m[2].trim();
            } else {
                open.buf.push(unguard(line, open.indent));
            }
            return;
        }

        if (heading) {
            const [, stars, rest] = heading;
            if (stars.length > 3) return;   // somebody's own sub-heading
            finish();
            if (stars.length === 1) { host = rest.trim(); route = null; }
            else if (stars.length === 2) route = rest.trim();
            else {
                const [first] = rest.split(/\s/, 1);
                const state = states.has(first) ? first : null;
                current = {
                    host, route, state, line: lineNo,
                    summary: (state ? rest.slice(state.length) : rest).trim(),
                    properties: {}, note: null, data: null,
                };
            }
            return;
        }

        if (host === null) {
            const kw = line.match(/^#\+([A-Za-z0-9_-]+):\s*(.*)$/);
            if (!kw) return;
            const key = kw[1].toUpperCase();
            meta[key] = kw[2].trim();
            if (key === 'BUG_JAR_FORMAT') readFormat(meta[key]);   // before reading anything it might have changed
            // States the file declares for itself, such as  #+TODO: TODO NEXT(n) | DONE(d)
            if (/^(SEQ_|TYP_)?TODO$/.test(key)) {
                for (const word of meta[key].split(/\s+/)) if (word && word !== '|') states.add(word.replace(/\(.*\)$/, ''));
            }
            return;
        }

        if (!current) return;
        const start = (name, what, end, indent = '') => { open = { name, what, end, indent, line: lineNo, buf: [] }; };
        if (/^\s*:PROPERTIES:\s*$/i.test(line)) return start('drawer', 'property drawer', /^\s*:END:\s*$/i);
        const block = line.match(/^(\s*)#\+begin_(\S+)(.*)$/i);
        if (!block) return;
        // The first quote and the first JSON block are Bug Jar's. Any later block is somebody's addition.
        const kind = block[2].toLowerCase();
        const name = kind === 'quote' && current.note === null ? 'quote'
            : kind === 'src' && /^\s+json\b/i.test(block[3]) && !current.data ? 'json' : 'other';
        const tail = kind.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        start(name, `${kind} block`, new RegExp(`^\\s*#\\+end_${tail}\\s*$`, 'i'), block[1]);
    });

    if (open) throw new Error(`line ${open.line}: this ${open.what} is never closed.`);
    finish();
    const formatVersion = readFormat(meta.BUG_JAR_FORMAT);
    if (!findings.length) throw new Error('No Bug Jar findings in this file.');
    return { formatVersion, title: meta.TITLE || null, meta, findings, warnings };
}

// ---- Words for the parts --------------------------------------------------

const named = x => `${x.role} "${x.name || x.tag}"`;
const describeTarget = f => (f.target ? named(f.target) + (f.target.disabled ? ' (disabled)' : '') : 'the whole page');
const describeCoveredBy = f => f.coveredBy.map(named).join(', then ');
const describePosition = f => (Array.isArray(f.target?.box) ? `${f.target.box[0]}, ${f.target.box[1]} · ${f.target.box[2]}×${f.target.box[3]} px` : '');
const describeViewport = f => (f.viewport ? `${f.viewport[0]}×${f.viewport[1]} px` : '');
const titleOf = f => `[${f.host || 'web'}] ${f.summary || describeTarget(f)}`.replace(/\s+/g, ' ');

// ---- Markdown -------------------------------------------------------------

// What people and pages wrote is text, not markup: "<button>" must not vanish,
// and "@name" or "#1" must not reach a stranger when the report becomes an issue.
// Web addresses are the exception: they go through whole, as links.
function mdText(line) {
    return line.split(/(https?:\/\/[^\s<>]*[^\s<>.,;:!?)\]'"])/).map((part, i) => (i % 2 ? `<${part}>` : mdEscape(part, i === 0))).join('');
}

function mdEscape(text, atStart) {
    const s = text.replace(/[\\`*_{}[\]<>#|~&]/g, '\\$&').replace(/@|#(?=\d)/g, '$&<!-- -->');
    return !atStart ? s : s
        .replace(/^(\s*)([-+=]|\d+(?=[.)]))/, (m, space, mark) => space + (/\d/.test(mark) ? `${mark}\\` : `\\${mark}`))
        .replace(/^\s+/, space => '&nbsp;'.repeat(space.replace(/\t/g, '    ').length));
}

// Code on one line, inside backticks longer than any it contains.
function mdCode(value) {
    const s = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (!s) return '-';
    const ticks = '`'.repeat(Math.max(0, ...(s.match(/`+/g) || []).map(t => t.length)) + 1);
    const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
    return ticks + pad + s + pad + ticks;
}

export function formatFindingMarkdown(f) {
    const note = f.note
        ? f.note.split('\n').map(l => (l.trim() ? `> ${mdText(l.trimEnd())}  ` : '>'))
        : ['> _(nothing written)_'];
    const rows = [
        ['URL', f.url],
        ['Kind', f.kind],
        ['Target', describeTarget(f)],
        ['Frame origin', f.target?.frame],
        ['Covered by', describeCoveredBy(f)],
        ['DOM path', f.target?.dom],
        ['Position', describePosition(f)],
        ['Viewport', describeViewport(f)],
        ['Browser', f.browser],
        ['Found', f.found],
        ['Version', f.version],
        ['Finding ID', f.id],
    ].filter(([, v]) => v);
    const data = {
        id: f.id, kind: f.kind, found: f.found, url: f.url, target: f.target,
        coveredBy: f.coveredBy, viewport: f.viewport, browser: f.browser, version: f.version,
    };
    return [
        ...note, '',
        '| Field | Value |', '| --- | --- |',
        ...rows.map(([k, v]) => `| ${k} | ${mdCode(v).replace(/\|/g, '\\|')} |`), '',
        '<details>', '<summary>Exact data</summary>', '',
        '```json', JSON.stringify(data, null, 2), '```', '',
        '</details>',
    ].join('\n');
}

export function toMarkdown(doc) {
    const out = [`# ${mdText(doc.title || 'Bug Jar report')}`, ''];
    for (const f of doc.findings) out.push(`## ${mdText(titleOf(f))}`, '', formatFindingMarkdown(f), '');
    return out.join('\n');
}

// ---- GitHub issues and CSV ------------------------------------------------

export function toGitHubIssues(doc) {
    return doc.findings.map(f => ({
        id: f.id,
        title: [...titleOf(f)].slice(0, 240).join(''),
        body: formatFindingMarkdown(f),
        labels: ['bug', 'bug-jar'],
    }));
}

// A cell that starts like a formula would run as one in a spreadsheet, and page
// text gets in here. The apostrophe is the spreadsheets' own mark for plain text.
function csvCell(value) {
    let s = String(value ?? '');
    if (/^\s*[=+\-@]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(doc) {
    const columns = [
        ['Summary', f => f.summary || describeTarget(f)],
        ['Description', f => f.note],
        ['State', f => f.state],
        ['Host', f => f.host],
        ['Route', f => f.route],
        ['URL', f => f.url],
        ['Kind', f => f.kind],
        ['Target', describeTarget],
        ['Covered by', describeCoveredBy],
        ['Position', describePosition],
        ['Viewport', describeViewport],
        ['Browser', f => f.browser],
        ['Version', f => f.version],
        ['Found', f => f.found],
        ['DOM path', f => f.target?.dom],
        ['ID', f => f.id],
    ];
    const rows = [columns.map(([name]) => name), ...doc.findings.map(f => columns.map(([, get]) => get(f)))];
    // Excel takes a CSV without this mark for something other than UTF-8.
    return '\uFEFF' + rows.map(r => r.map(csvCell).join(',') + '\r\n').join('');
}

// ---- Command line ---------------------------------------------------------

/** Keep the findings for one host (and its subdomains) and/or in one state. */
export function filterFindings(doc, { host, state } = {}) {
    const h = host?.toLowerCase();
    const s = state?.toUpperCase();
    return {
        ...doc,
        findings: doc.findings.filter(f => {
            const own = (f.host || '').toLowerCase();
            return (!h || own === h || own.endsWith(`.${h}`)) && (!s || (f.state || '').toUpperCase() === s);
        }),
    };
}

const USAGE = `Usage: node bug-jar-convert.mjs <file.org | -> [options]

  -f, --format <fmt>   json (default), md, gh (GitHub issue payloads as JSON) or csv
      --host <host>    only this host and its subdomains
      --state <state>  only this Org state, e.g. TODO
      --split <dir>    one file per finding in <dir> (md or json)
  -h, --help           this help`;

const slug = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 48).replace(/^-|-$/g, '') || 'finding';

function runCli(argv) {
    const { values: opts, positionals } = parseArgs({
        args: argv,
        allowPositionals: true,
        options: {
            format: { type: 'string', short: 'f', default: 'json' },
            host: { type: 'string' },
            state: { type: 'string' },
            split: { type: 'string' },
            help: { type: 'boolean', short: 'h' },
        },
    });
    if (opts.help) return console.log(USAGE);
    if (positionals.length !== 1) throw new Error(`Give one file, or - for standard input.\n\n${USAGE}`);
    if (!FORMATS.includes(opts.format)) throw new Error(`Unknown format "${opts.format}". Use ${FORMATS.join(', ')}.`);
    if (opts.split !== undefined && !['md', 'json'].includes(opts.format)) throw new Error('--split works with -f md or -f json.');

    const all = parseBugJarOrg(readFileSync(positionals[0] === '-' ? 0 : positionals[0], 'utf8'));
    for (const w of all.warnings) console.error(`bug-jar-convert: warning: ${w}`);
    const doc = filterFindings(all, opts);
    if (!doc.findings.length) throw new Error(`None of the ${all.findings.length} findings match.`);

    if (opts.split !== undefined) {
        const dir = resolve(opts.split);
        const files = doc.findings.map((f, i) => [
            join(dir, `${String(i + 1).padStart(3, '0')}-${slug(f.host)}-${slug(f.summary)}.${opts.format}`),
            opts.format === 'md' ? toMarkdown({ title: titleOf(f), findings: [] }) + formatFindingMarkdown(f) + '\n' : JSON.stringify(f, null, 2) + '\n',
        ]);
        const taken = files.find(([path]) => existsSync(path));
        if (taken) throw new Error(`${taken[0]} is already there. Nothing was written.`);
        mkdirSync(dir, { recursive: true });
        for (const [path, content] of files) writeFileSync(path, content, { flag: 'wx' });
        return console.error(`Wrote ${files.length} file(s) to ${dir}`);
    }

    process.stdout.write({
        json: () => JSON.stringify(doc, null, 2) + '\n',
        md: () => toMarkdown(doc),
        gh: () => JSON.stringify(toGitHubIssues(doc), null, 2) + '\n',
        csv: () => toCsv(doc),
    }[opts.format]());
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
    process.stdout.on('error', err => { if (err.code !== 'EPIPE') throw err; });   // piped to head
    try {
        runCli(process.argv.slice(2));
    } catch (err) {
        console.error(`bug-jar-convert: ${err.message}`);
        process.exitCode = 1;
    }
}
