/*
 * Bug Jar: findings to one .org file.
 * ======================================
 *
 * Pure: no page, no chrome.*. It runs in the extension's panel, and in Node
 * for the tests (test/org.test.mjs).
 *
 * One heading per site, one per page under it, one entry per finding: the
 * reporter's own words first, then the exact data as JSON. A maintainer reads
 * the words; an AI assistant can work from the data without a follow-up
 * question.
 *
 * Org reads some lines as structure wherever they appear: a line starting
 * with "*" is a heading, one starting with "#+" can end a block, and "# "
 * hides the line as a comment. Text from a page or from the reporter must
 * never do any of that, so every such line gets Org's own escape, a leading
 * comma (guard below).
 *
 * tools/bug-jar-convert.mjs reads this file back. #+BUG_JAR_FORMAT says which
 * layout it is: raise FORMAT here, and teach the converter, when a change
 * would make an older reader misread the file. The quote and the JSON carry
 * the finding's ID in their #+NAME, so that blocks people add beside them, or
 * entries they move, can't be taken for ours.
 */

(function (root) {
    'use strict';

    const FORMAT = 1;
    const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    function stamp(d) {
        const p = n => String(n).padStart(2, '0');
        return `[${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${DAYS[d.getDay()]} ${p(d.getHours())}:${p(d.getMinutes())}]`;
    }

    // For headings and property values, which must stay on one line.
    function oneLine(text, max = 72) {
        const s = String(text ?? '').replace(/\s+/g, ' ').trim();
        return s.length > max ? s.slice(0, max) + '…' : s;
    }

    // Org's escape: a comma before "*", "#+" or a "#" that would make a comment
    // line. A line that already has commas there gets one more, so that taking
    // one away always gives back exactly what was written.
    function guard(line) {
        return /^\s*,*(\*|#\+|#(\s|$))/.test(line) ? line.replace(/^(\s*)/, '$1,') : line;
    }

    function block(out, name, begin, end, lines) {
        out.push('    #+NAME: ' + name);
        out.push('    ' + begin);
        for (const line of lines) out.push('    ' + guard(line));
        out.push('    ' + end);
    }

    /*
     * findings: what the card put in the basket (see report-card.js).
     * meta:     { product, issues, now }; issues is where to file a report.
     */
    function orgReport(findings, meta = {}) {
        const product = oneLine(meta.product || 'this extension', 60);
        const now = meta.now || new Date();
        const out = [
            `#+TITLE: ${product} bug report ${stamp(now)}`,
            '#+STARTUP: overview',
            `#+BUG_JAR_FORMAT: ${FORMAT}`,
            `# A bug report from ${product}: one entry per finding, the reporter's`,
            '# words first, then the exact data.',
            '# A heading is a title of its own: if you rewrite the words under it,',
            '# rewrite the heading too.',
        ];
        if (meta.issues) out.push('# To send it: attach this file to an issue at', `#   ${oneLine(meta.issues, 200)}`,
            "# or give it to your AI assistant together with the extension's source.");
        out.push('# It holds what each card showed and the addresses of the pages;',
            '# read it through before you share it.', '');

        const bySite = new Map();
        for (const f of findings) {
            if (!bySite.has(f.host)) bySite.set(f.host, new Map());
            const routes = bySite.get(f.host);
            if (!routes.has(f.route)) routes.set(f.route, []);
            routes.get(f.route).push(f);
        }
        for (const [host, routes] of bySite) {
            out.push(`* ${oneLine(host, 120) || '(local file)'}`);
            for (const [route, list] of routes) {
                out.push(`** ${oneLine(route, 120) || '/'}`);
                for (const f of list) {
                    const t = f.target;
                    const what = t ? `${t.role} "${t.name || t.tag}"` : 'the whole page';
                    out.push(`*** TODO ${oneLine(f.note) || oneLine(what) || 'Report'}`,
                        '    :PROPERTIES:',
                        `    :ID:       ${oneLine(f.id, 60)}`,
                        `    :FOUND:    ${f.found ? stamp(new Date(f.found)) : '-'}`,
                        `    :URL:      ${oneLine(f.url, 500)}`,
                        `    :KIND:     ${oneLine(f.kind, 20)}`,
                        `    :TARGET:   ${oneLine(what, 200)}`);
                    if (t && t.disabled) out.push('    :DISABLED: yes');
                    if (t && t.frame) out.push(`    :FRAME:    ${oneLine(t.frame, 200)}`);
                    const count = (c, what) => `${c.number} of ${c.of} ${what}${c.hidden ? `, ${c.hidden} of them hidden` : ''}`;
                    if (t && t.which) out.push(`    :WHICH:    ${oneLine(count(t.which, 'alike'), 60)}`);
                    if (t && t.place) out.push(`    :PLACE:    ${oneLine(count(t.place, `${t.tag} in ${t.place.in}`), 120)}`);
                    if (t && t.code) out.push(`    :CODE:     ${oneLine(t.code, 80)}`);
                    if (t && t.near) out.push(`    :BETWEEN:  ${oneLine(`${t.near.before || '(nothing)'} and ${t.near.after || '(nothing)'}`, 200)}`);
                    if (f.coveredBy && f.coveredBy.length) {
                        out.push(`    :COVERED_BY: ${oneLine(f.coveredBy.map(c => `${c.role} "${c.name || c.tag}"`).join(', then '), 300)}`);
                    }
                    if (t && Array.isArray(t.box)) out.push(`    :POSITION: ${oneLine(`${t.box[0]}, ${t.box[1]} · ${t.box[2]}×${t.box[3]} px`, 60)}`);
                    if (Array.isArray(f.viewport)) out.push(`    :VIEWPORT: ${oneLine(`${f.viewport[0]}×${f.viewport[1]} px`, 40)}`);
                    out.push(`    :BROWSER:  ${oneLine(f.browser, 80) || '-'}`,
                        `    :VERSION:  ${oneLine(f.version, 40) || '-'}`,
                        `    :DOM:      ${oneLine(t && t.dom, 300) || '-'}`,
                        '    :END:');
                    const id = oneLine(f.id, 60);
                    block(out, `bug-jar-note-${id}`, '#+begin_quote', '#+end_quote',
                        f.note ? String(f.note).split(/\r\n?|\n/) : []);
                    block(out, `bug-jar-data-${id}`, '#+begin_src json', '#+end_src',
                        JSON.stringify({
                            id: f.id ?? null, kind: f.kind ?? null, found: f.found ?? null, url: f.url,
                            target: t ?? null, coveredBy: f.coveredBy || [], viewport: f.viewport ?? null,
                            browser: f.browser ?? null, version: f.version ?? null,
                        }, null, 2).split('\n'));
                    out.push('');
                }
            }
        }
        return out.join('\n') + '\n';
    }

    const ReportOrg = { orgReport, stamp, oneLine, guard, FORMAT };
    if (typeof module === 'object' && module.exports) module.exports = ReportOrg;
    else root.ReportOrg = ReportOrg;
})(typeof globalThis !== 'undefined' ? globalThis : this);
