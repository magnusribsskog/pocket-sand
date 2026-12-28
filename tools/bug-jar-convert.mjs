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
 * The .org file is a living document: people change states, rewrite notes, move
 * entries and add things. So:
 *   - A heading of any depth starts a section, and a section's drawer and
 *     blocks belong to it alone. A finding is found by what it holds, at
 *     whatever depth it has been moved to.
 *   - The words come from the quote and the exact data from the JSON, each
 *     known by its #+NAME. Two candidates is an error, never a guess.
 *   - What is left out is a warning. What can't be read properly is an error
 *     that names the line, never an empty result.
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

// As report-org.js does it, to compare what it wrote with what is there now.
function oneLine(text, max) {
    const s = String(text ?? '').replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max) + '…' : s;
}

// One section's lines, as its property drawer, its blocks, and where anything else starts.
function readBody(body) {
    const found = { properties: null, blocks: [], extra: null };
    let name = null;
    for (let i = 0; i < body.length; i++) {
        const { text, line } = body[i];
        const until = end => body.findIndex((l, j) => j > i && end.test(l.text));
        const named = name;
        name = null;

        const drawer = text.match(/^\s*:([\w-]+):\s*$/);
        if (drawer) {
            const ours = /^properties$/i.test(drawer[1]);
            const end = until(/^\s*:END:\s*$/i);
            if (end < 0 && ours) throw new Error(`line ${line}: this property drawer is never closed.`);
            if (end >= 0) {
                if (ours) {
                    if (found.properties) throw new Error(`line ${line}: a second property drawer under one heading. Two entries seem to have run together.`);
                    found.properties = {};
                    for (const l of body.slice(i + 1, end)) {
                        const m = l.text.match(/^\s*:([^\s:]+):\s*(.*)$/);
                        if (m) found.properties[m[1].toUpperCase()] = m[2].trim();
                    }
                }
                i = end;
                continue;
            }
        }
        const label = text.match(/^\s*#\+NAME:\s*(\S+)\s*$/i);
        if (label) { name = label[1]; continue; }
        const begin = text.match(/^(\s*)#\+begin_(\S+)(.*)$/i);
        if (begin) {
            const type = begin[2].toLowerCase();
            const end = until(new RegExp(`^\\s*#\\+end_${type.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i'));
            if (end < 0) throw new Error(`line ${line}: this ${type} block is never closed.`);
            found.blocks.push({
                type: type === 'src' && /^\s+json\b/i.test(begin[3]) ? 'json' : type,
                name: named, line,
                text: body.slice(i + 1, end).map(l => unguard(l.text, begin[1])).join('\n'),
            });
            i = end;
            continue;
        }
        if (text.trim() && !/^\s*(CLOSED|DEADLINE|SCHEDULED):/.test(text)) found.extra ??= line;
    }
    return found;
}

// Bug Jar's own quote or JSON in a section: by name, or in a file from before the names, the only one there is.
function pick(section, kind, type, formatVersion) {
    const own = section.blocks.filter(b => b.name && b.name.toLowerCase().startsWith(`bug-jar-${kind}-`));
    const at = list => list.map(b => b.line).join(' and ');
    if (own.length > 1) throw new Error(`line ${section.line}: "${section.summary}" has ${own.length} blocks named bug-jar-${kind} (lines ${at(own)}). Keep one.`);
    if (own.length) {
        if (own[0].type !== type) throw new Error(`line ${own[0].line}: the block named ${own[0].name} should be a ${type} block.`);
        return own[0];
    }
    const others = section.blocks.filter(b => !b.name && b.type === type);
    if (!others.length) return null;
    if (formatVersion === 0 && others.length === 1) return others[0];
    throw new Error(`line ${section.line}: can't tell which ${type} block in "${section.summary}" is Bug Jar's (line ${at(others)}). `
        + `Put  #+NAME: bug-jar-${kind}-${section.properties?.ID || '<ID>'}  on the line above the right one.`);
}

function readData(block, summary) {
    const bad = why => new Error(`line ${block.line}: the JSON in "${summary}" ${why}`);
    let d;
    try { d = JSON.parse(block.text); } catch (err) { throw bad(`can't be read: ${err.message}`); }
    const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
    const numbers = (x, n) => Array.isArray(x) && x.length === n && x.every(Number.isFinite);
    const text = x => x == null || typeof x === 'string';
    const element = x => object(x) && typeof x.role === 'string' && text(x.name) && text(x.tag);
    const count = x => x == null || (object(x) && [x.number, x.of, x.hidden ?? 0].every(Number.isInteger));
    if (!object(d) || typeof d.url !== 'string'
        || !(d.target === null || (element(d.target) && text(d.target.dom) && text(d.target.frame) && (d.target.box == null || numbers(d.target.box, 4))
            && text(d.target.code) && [d.target.which, d.target.place].every(count) && text(d.target.place?.in)
            && (d.target.near == null || (object(d.target.near) && text(d.target.near.before) && text(d.target.near.after)))))
        || !Array.isArray(d.coveredBy) || !d.coveredBy.every(element)
        || !(d.viewport === null || numbers(d.viewport, 2))
        || ![d.id, d.kind, d.found, d.browser, d.version].every(text)) throw bad("isn't a Bug Jar finding.");
    return d;
}

/**
 * Read a Bug Jar .org file.
 * Returns { formatVersion, title, meta, findings, warnings }. A finding with
 * handWritten: true is an entry somebody typed in themselves.
 */
export function parseBugJarOrg(text) {
    const lines = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
    const meta = {};
    const states = new Set(STATES);
    const sections = [];
    for (const [i, line] of lines.entries()) {
        const heading = line.match(/^(\*+) +(.*)$/);
        if (heading) { sections.push({ line: i + 1, level: heading[1].length, title: heading[2].trim(), body: [] }); continue; }
        if (sections.length) { sections.at(-1).body.push({ text: line, line: i + 1 }); continue; }
        const kw = line.match(/^#\+([A-Za-z0-9_-]+):\s*(.*)$/);
        if (!kw) continue;
        const key = kw[1].toUpperCase();
        meta[key] = kw[2].trim();
        // States the file declares for itself, such as  #+TODO: TODO NEXT(n) | DONE(d)
        if (/^(SEQ_|TYP_)?TODO$/.test(key)) {
            for (const word of meta[key].split(/\s+/)) if (word && word !== '|') states.add(word.replace(/\(.*\)$/, ''));
        }
    }
    const formatVersion = readFormat(meta.BUG_JAR_FORMAT);   // before reading anything it might have changed

    for (const s of sections) {
        const [first] = s.title.split(/\s/, 1);
        s.state = states.has(first) ? first : null;
        s.summary = s.state ? s.title.slice(first.length).trim() : s.title;
        Object.assign(s, readBody(s.body));
        s.ours = s.blocks.some(b => /^bug-jar-(note|data)-/i.test(b.name || ''))
            || ['ID', 'FOUND', 'URL', 'KIND', 'DOM'].every(k => k in (s.properties || {}));
    }

    const findings = [];
    const warnings = [];
    const seen = new Map();
    const above = [];   // the headings over this one
    sections.forEach((s, i) => {
        while (above.length && above.at(-1).level >= s.level) above.pop();
        const [host = null, route = null] = above.filter(a => !a.ours).map(a => a.title);
        above.push(s);
        const warn = (line, what) => warnings.push(`line ${line}: ${what}`);

        if (s.ours) {
            findings.push(readFinding(s, { host, route }, formatVersion, warn));
            const { id } = findings.at(-1);
            if (id && seen.has(id)) warn(s.line, `"${s.summary}" has the same ID as the entry at line ${seen.get(id)}.`);
            else if (id) seen.set(id, s.line);
            return;
        }
        const written = s.extra ?? s.blocks[0]?.line;
        const next = sections[i + 1];
        const groups = !s.state && !written && (s.level < 3 || next?.level > s.level);
        if (groups) return;   // a site or a page
        if (s.level === 3 || (s.level < 3 && s.state)) {
            warn(s.line, `"${s.summary}" has no Bug Jar data, so it's read as written by hand.`);
            const end = s.properties ? s.body.findIndex(l => /^\s*:END:\s*$/i.test(l.text)) + 1 : 0;
            findings.push({
                id: null, state: s.state, summary: s.summary, host, route, url: null, kind: null, found: null, browser: null, version: null,
                note: s.body.slice(end).map(l => l.text.trim()).join('\n').trim(),
                target: null, coveredBy: [], viewport: null, properties: s.properties || {}, handWritten: true,
            });
        } else {
            warn(s.line, `the heading "${s.summary}" isn't Bug Jar's, and is left out.`);
        }
    });

    const header = meta.BUG_JAR_FORMAT !== undefined;
    if (!findings.length || (!header && findings.every(f => f.handWritten))) throw new Error('No Bug Jar findings in this file.');
    return { formatVersion, title: meta.TITLE || null, meta, findings, warnings };
}

function readFinding(s, where, formatVersion, warn) {
    const props = s.properties || {};
    const prop = key => (props[key] && props[key] !== '-' ? props[key] : null);
    const quote = pick(s, 'note', 'quote', formatVersion);
    const json = pick(s, 'data', 'json', formatVersion);
    const data = json ? readData(json, s.summary) : {};

    // Everything in the section has to be about the same finding.
    const ids = [props.ID, ...[quote, json].map(b => b?.name?.replace(/^bug-jar-(note|data)-/i, '')), data.id && oneLine(data.id, 60)].filter(Boolean);
    if (new Set(ids).size > 1) throw new Error(`line ${s.line}: "${s.summary}" mixes more than one finding (IDs ${[...new Set(ids)].join(', ')}).`);
    if (json && 'URL' in props && props.URL !== oneLine(data.url, 500)) {
        throw new Error(`line ${s.line}: the address of "${s.summary}" is not the same in its properties and its JSON (line ${json.line}). Change both or neither.`);
    }

    if (!json) warn(s.line, `"${s.summary}" has no JSON, so only its properties were read.`);
    if (!quote) warn(s.line, `"${s.summary}" has no quote, so it has no note.`);
    const added = [s.extra, ...s.blocks.filter(b => b !== quote && b !== json).map(b => b.line)].filter(Boolean);
    if (added.length) warn(Math.min(...added), `what has been added to "${s.summary}" is left out.`);

    const note = quote && !(formatVersion === 0 && quote.text === '(nothing written)') ? quote.text : '';
    if (json) {
        const was = oneLine(note, 72) || oneLine(data.target ? named(data.target) : 'the whole page', 72);
        const title = s.summary.replace(/^\[#[A-Z0-9]+\]\s*/, '').replace(/\s+:[\w@#%:]+:$/, '');
        if (![title, s.summary].includes(was)) warn(s.line, `the heading "${s.summary}" no longer matches its note. It is used as the title, so read it before sharing.`);
    }

    // Headings are cut at 120 characters and the :URL: property at 500; the JSON's address is whole.
    const url = data.url ?? prop('URL');
    let { host, route } = where;
    try {
        const u = new URL(url);
        host = u.hostname || '(local file)';
        route = u.pathname || '/';
    } catch { /* no usable address: keep the headings */ }

    return {
        id: data.id ?? prop('ID'),
        state: s.state, summary: s.summary, host, route, url,
        kind: data.kind ?? prop('KIND'),
        found: data.found ?? prop('FOUND'),   // ISO time, or before format 1 only local time to the minute
        browser: data.browser ?? prop('BROWSER'),
        version: data.version ?? prop('VERSION'),
        note,
        target: data.target ?? null, coveredBy: data.coveredBy ?? [], viewport: data.viewport ?? null,
        properties: props, handWritten: false,
    };
}

// ---- Words for the parts --------------------------------------------------

function named(x) { return `${x.role} "${x.name || x.tag}"`; }
const describeTarget = f => (f.handWritten ? '' : f.target ? named(f.target) + (f.target.disabled ? ' (disabled)' : '') : 'the whole page');
const describeCoveredBy = f => f.coveredBy.map(named).join(', then ');
const counted = (c, what) => (c ? `${c.number} of ${c.of} ${what}${c.hidden ? `, ${c.hidden} of them hidden` : ''}` : '');
const describeWhich = f => counted(f.target?.which, 'alike');
const describePlace = f => counted(f.target?.place, `${f.target?.tag} in ${f.target?.place?.in}`);
const describeBetween = f => (f.target?.near ? `${f.target.near.before || '(nothing)'} and ${f.target.near.after || '(nothing)'}` : '');
const describePosition = f => (Array.isArray(f.target?.box) ? `${f.target.box[0]}, ${f.target.box[1]} · ${f.target.box[2]}×${f.target.box[3]} px` : '');
const describeViewport = f => (f.viewport ? `${f.viewport[0]}×${f.viewport[1]} px` : '');
const titleOf = f => `[${f.host || 'web'}] ${f.summary || describeTarget(f)}`.replace(/\s+/g, ' ');

/** For a terminal: control and direction characters, which page text can hold, shown instead of obeyed. */
export function visible(text) {
    return String(text).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,
        c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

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
        ['Which', describeWhich(f)],
        ['Place', describePlace(f)],
        ['In the code', f.target?.code],
        ['Between', describeBetween(f)],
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
    if (f.handWritten) return note.join('\n');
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
        ['Which', describeWhich],
        ['Place', describePlace],
        ['In the code', f => f.target?.code],
        ['Between', describeBetween],
    ];
    const rows = [columns.map(([name]) => name), ...doc.findings.map(f => columns.map(([, get]) => get(f)))];
    // Excel takes a CSV without this mark for something other than UTF-8.
    return '\uFEFF' + rows.map(r => r.map(csvCell).join(',') + '\r\n').join('');
}

// ---- Command line ---------------------------------------------------------

/** Keep the findings for one host (and its subdomains), in one state, and/or only Bug Jar's own. */
export function filterFindings(doc, { host, state, handWritten = true } = {}) {
    const h = host?.toLowerCase();
    const s = state?.toUpperCase();
    return {
        ...doc,
        findings: doc.findings.filter(f => {
            const own = (f.host || '').toLowerCase();
            return (handWritten || !f.handWritten) && (!h || own === h || own.endsWith(`.${h}`)) && (!s || (f.state || '').toUpperCase() === s);
        }),
    };
}

const USAGE = `Usage: node bug-jar-convert.mjs <file.org | -> [options]

  -f, --format <fmt>   json (default), md, gh (GitHub issue payloads as JSON) or csv
      --host <host>    only this host and its subdomains
      --state <state>  only this Org state, e.g. TODO
      --hand-written   with -f gh: include entries written by hand (the others always do)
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
            'hand-written': { type: 'boolean', default: false },
            help: { type: 'boolean', short: 'h' },
        },
    });
    if (opts.help) return console.log(USAGE);
    if (positionals.length !== 1) throw new Error(`Give one file, or - for standard input.\n\n${USAGE}`);
    if (!FORMATS.includes(opts.format)) throw new Error(`Unknown format "${opts.format}". Use ${FORMATS.join(', ')}.`);
    if (opts.split !== undefined && !['md', 'json'].includes(opts.format)) throw new Error('--split works with -f md or -f json.');

    const all = parseBugJarOrg(readFileSync(positionals[0] === '-' ? 0 : positionals[0], 'utf8'));
    for (const w of all.warnings) console.error(visible(`bug-jar-convert: warning: ${w}`));
    const doc = filterFindings(all, { ...opts, handWritten: opts.format !== 'gh' || opts['hand-written'] });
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
        console.error(visible(`bug-jar-convert: ${err.message}`));
        process.exitCode = 1;
    }
}
