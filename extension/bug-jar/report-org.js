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

    // JSON with one line for each key at the top, so that the data stays small on the page.
    // A line break inside a text is written \\n in JSON, so every real one here is only layout.
    function dataLines(data) {
        const keys = Object.entries(data);
        return ['{', ...keys.map(([k, v], i) => `  ${JSON.stringify(k)}: ${JSON.stringify(v ?? null, null, 1).replace(/\n\s*/g, ' ')}${i < keys.length - 1 ? ',' : ''}`), '}'];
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
            '# For you: the headings and the quotes. For a program or an AI: the rest.',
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
                    // What a person asks first comes first. The converter needs ID, FOUND, URL, KIND and DOM; the rest is in the data too.
                    const line = (key, value, max) => { if (value) out.push(`    ${`:${key}:`.padEnd(10)} ${oneLine(value, max)}`); };
                    const which = t && t.which;
                    out.push(`*** TODO ${oneLine(f.note) || oneLine(what) || 'Report'}`, '    :PROPERTIES:');
                    line('TARGET', what, 200);
                    line('WHICH', which && `${which.number} of ${which.of} alike${which.hidden ? `, ${which.hidden} of them hidden` : ''}${which.component ? `, in ${which.component.kind} ${which.component.number} of ${which.component.of}` : ''}`, 120);
                    line('DISABLED', t && t.disabled && 'yes');
                    line('COVERED_BY', f.coveredBy && f.coveredBy.map(c => `${c.role} "${c.name || c.tag}"`).join(', then '), 300);
                    line('FRAME', t && t.frame, 200);
                    line('URL', f.url || '-', 500);
                    line('BROWSER', f.browser || '-', 80);
                    line('VIEWPORT', Array.isArray(f.viewport) && `${f.viewport[0]}×${f.viewport[1]} px`, 40);
                    line('FOUND', f.found ? stamp(new Date(f.found)) : '-');
                    line('KIND', f.kind || '-', 20);
                    line('DOM', t && t.dom || '-', 300);
                    line('VERSION', f.version || '-', 40);
                    line('ID', f.id || '-', 60);
                    out.push('    :END:');
                    const id = oneLine(f.id, 60);
                    block(out, `bug-jar-note-${id}`, '#+begin_quote', '#+end_quote',
                        f.note ? String(f.note).split(/\r\n?|\n/) : []);
                    block(out, `bug-jar-data-${id}`, '#+begin_src json', '#+end_src',
                        dataLines({
                            id: f.id ?? null, kind: f.kind ?? null, found: f.found ?? null, url: f.url,
                            target: t ?? null, coveredBy: f.coveredBy || [], viewport: f.viewport ?? null,
                            browser: f.browser ?? null, version: f.version ?? null,
                        }));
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
