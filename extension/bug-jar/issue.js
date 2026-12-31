/*
 * Bug Jar: one finding to GitHub's own "new issue" form.
 * ======================================================
 *
 * Pure: no page, no chrome.*. It makes an address. The panel opens it, GitHub
 * shows the form filled in, and the person reads it and submits it there. No
 * key, no sign-in of ours, and nothing is posted by us.
 *
 * The text is the one tools/bug-jar-convert.mjs writes, and test/bug-jar-issue.mjs
 * holds the two together. The tools are used without the extension, so each has its own.
 */
(function (root) {
    'use strict';

    const MAX_URL = 7500;   // GitHub refuses addresses of about 8 KB
    const PASTE = 'This report is too long for a link. It is on your clipboard: paste it here, in place of this line.';

    // "owner/name", or the address of any page in the repository. '' when it is neither.
    function repository(text) {
        const m = String(text ?? '').trim().match(/^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/)?([A-Za-z\d](?:[A-Za-z\d-]*[A-Za-z\d])?)\/([\w.-]+?)(?:\.git)?(?:[/?#].*)?$/);
        return m && !/^\.+$/.test(m[2]) ? `${m[1]}/${m[2]}` : '';
    }

    const oneLine = (text, max) => { const s = String(text ?? '').replace(/\s+/g, ' ').trim(); return s.length > max ? s.slice(0, max) + '…' : s; };
    const named = x => `${x.role} "${x.name || x.tag}"`;
    const counted = (c, what) => (c ? `${c.number} of ${c.of} ${what}${c.hidden ? `, ${c.hidden} of them hidden` : ''}` : '');

    // Control and direction characters, which page text can hold, are shown and not obeyed.
    const visible = text => String(text).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,
        c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

    // What people and pages wrote is text, not markup, and must not call on a stranger's name.
    function mdEscape(text, atStart) {
        const s = text.replace(/[\\`*_{}[\]<>#|~&]/g, '\\$&').replace(/@|#(?=\d)/g, '$&<!-- -->');
        return !atStart ? s : s
            .replace(/^(\s*)([-+=]|\d+(?=[.)]))/, (m, space, mark) => space + (/\d/.test(mark) ? `${mark}\\` : `\\${mark}`))
            .replace(/^\s+/, space => '&nbsp;'.repeat(space.replace(/\t/g, '    ').length));
    }
    function mdText(line) {
        return line.split(/(https?:\/\/[^\s<>]*[^\s<>.,;:!?)\]'"])/).map((part, i) => (i % 2 ? `<${part}>` : mdEscape(part, i === 0))).join('');
    }
    function mdCode(value) {
        const s = String(value ?? '').replace(/\s+/g, ' ').trim();
        if (!s) return '-';
        const ticks = '`'.repeat(Math.max(0, ...(s.match(/`+/g) || []).map(t => t.length)) + 1);
        const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
        return ticks + pad + s + pad + ticks;
    }

    function issue(f) {
        const t = f.target, which = t && t.which, component = which && which.component;
        const what = t ? named(t) : 'the whole page';
        const note = f.note
            ? f.note.split(/\r\n?|\n/).map(l => (l.trim() ? `> ${mdText(l.trimEnd())}  ` : '>'))
            : ['> _(nothing written)_'];
        const rows = [
            ['Target', what + (t && t.disabled ? ' (disabled)' : '')],
            ['Which', counted(which, 'alike') + (component ? `, in component ${component.number} of ${component.of}` : '')],
            ['Covered by', (f.coveredBy || []).map(named).join(', then ')],
            ['Frame origin', t && t.frame],
            ['URL', f.url],
            ['Browser', f.browser],
            ['Viewport', f.viewport ? `${f.viewport[0]}×${f.viewport[1]} px` : ''],
            ['Found', f.found],
        ].filter(([, v]) => v);
        const shown = text => visible(text.replace(/\t/g, '    '));
        const data = { id: f.id, kind: f.kind, found: f.found, url: f.url, target: t ?? null,
            coveredBy: f.coveredBy || [], viewport: f.viewport ?? null, browser: f.browser, version: f.version };
        const short = [...note, '', '| Field | Value |', '| --- | --- |',
            ...rows.map(([k, v]) => `| ${k} | ${mdCode(v).replace(/\|/g, '\\|')} |`)].join('\n');
        return {
            title: visible([...`[${f.host || 'web'}] ${oneLine(f.note, 72) || oneLine(what, 72)}`.replace(/\s+/g, ' ')].slice(0, 240).join('')),
            short: shown(short),
            body: shown([short, '', '<details>', '<summary>Exact data, for a program or an AI</summary>', '',
                '```json', JSON.stringify(data, null, 2), '```', '', '</details>'].join('\n')),
        };
    }

    // { url, clipboard }: clipboard holds the text when it is too long for an address.
    // The exact data goes in when there is room. The person's words are never cut.
    function draft(repo, finding) {
        const to = repository(repo);
        if (!to) throw new Error('Write the repository as owner/name.');
        const { title, short, body } = issue(finding);
        const address = text => `https://github.com/${to}/issues/new?${new URLSearchParams({ title, body: text })}`;
        for (const text of [body, short]) if (address(text).length <= MAX_URL) return { url: address(text), clipboard: '' };
        return { url: address(PASTE), clipboard: body };
    }

    const api = { repository, issue, draft, MAX_URL };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.BugJarIssue = api;
})(globalThis);
