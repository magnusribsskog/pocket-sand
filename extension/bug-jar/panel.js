(() => {
    'use strict';
    const byId = id => document.getElementById(id);
    const reports = byId('reports');
    const site = byId('report-site');
    const status = byId('report-status');
    function groupUrl(url) {
        try {
            const u = new URL(url);
            if (u.protocol === 'file:') return '(local file)';
            return u.origin && u.origin !== 'null' ? u.origin : u.protocol;
        } catch {
            return '(local file)';
        }
    }
    const group = f => groupUrl(f.url);
    let snapshot = [], last = [], revision = 0;
    let editing = '';                       // the ID of the finding whose words are open
    let asking = '';                        // and of the one that asks where its issue goes
    let view = '';                          // this review of the jar, to the worker
    // Settles when the newest words are kept. Refused, it stays refused until the jar
    // is read again: the words on the screen are then not the ones a button would send.
    let saving = Promise.resolve();
    let keys = 0;
    let shown = '';                         // the site whose findings are on the screen
    const MAX_NOTE = 4000;                  // as on the card
    const REPOS = 'reportRepos';            // { site: 'owner/name' }
    const repos = async () => (await chrome.storage.local.get(REPOS))[REPOS] || {};

    function node(tag, text) {
        const el = document.createElement(tag);
        el.textContent = text;
        return el;
    }

    const localTime = new Intl.DateTimeFormat(undefined, {
        day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
    });
    function describe(f) {
        if (!f.target) return 'The whole page';
        const label = t => t.role + (t.name ? ' “' + t.name + '”' : '');
        const lines = [label(f.target) + (f.target.disabled ? ' (disabled)' : '')];
        if (f.target.frame) lines.push('Frame from ' + f.target.frame);
        if (f.coveredBy?.length) lines.push('Above it: ' + f.coveredBy.map(label).join(', then '));
        return lines.join(' · ');
    }

    function plain(list) {
        return list.map(f => [f.note, describe(f), f.url, f.found].filter(Boolean).join('\n')).join('\n\n');
    }

    function download(list) {
        const text = ReportOrg.orgReport(list, { product: 'Pocket Sand' });
        const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
        const a = node('a', '');
        a.href = url;
        a.download = 'bug-jar-' + new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19) + '.org';
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        status.textContent = 'Download requested. Check Downloads.';
    }

    // fresh: it reads the jar again, so it may go on after a refusal.
    function action(button, run, fresh = false) {
        button.onclick = async () => {
            button.disabled = true;
            status.textContent = '';
            try { await (fresh ? saving.catch(() => {}) : saving); await run(); }
            catch (e) { status.textContent = e.message; }
            finally { button.disabled = false; }
        };
    }

    function draw(suggest = '') {
        shown = site.value;
        const list = snapshot.filter(f => group(f) === site.value);
        const rows = byId('report-list');
        rows.replaceChildren();
        rows.scrollTop = 0;
        for (const f of list) {
            const article = node('article', '');
            const details = node('details', '');
            details.append(node('summary', 'Technical details'), node('pre', JSON.stringify(f, null, 2)));
            const buttons = node('div', '');
            buttons.className = 'line';
            const edit = node('button', editing === f.id ? 'Done' : 'Edit');
            const github = node('button', 'GitHub ↗');
            const copy = node('button', 'Copy');
            const remove = node('button', 'Remove');
            remove.className = 'danger';
            action(edit, () => {
                editing = editing === f.id ? '' : f.id;
                draw();
                const box = rows.querySelector('textarea');
                box?.focus();
                box?.closest('article').scrollIntoView({ block: 'nearest' });
            });
            action(github, () => toGitHub(f));
            action(copy, () => copyText([f]));
            action(remove, async () => {
                await Basket.remove([f]);
                await removed([f]);
            });
            buttons.append(edit, github, copy, remove);
            article.append(editing === f.id ? words(f) : node('p', f.note || 'No observation'), node('small', describe(f)),
                node('small', f.url), node('small', Number.isFinite(Date.parse(f.found)) ? localTime.format(new Date(f.found)) : "Time unavailable"), details, buttons);
            if (asking === f.id) article.append(repoForm('Which repository should it go to?', 'Open on GitHub ↗', suggest, repo => openIssue(repo, f)));
            rows.append(article);
        }
        drawRepo();
        action(byId('report-copy'), () => copyText(list));
        action(byId('report-clear'), async () => {
            if (!confirm('Discard these ' + list.length + ' findings for ' + group(list[0]) + '?')) return;
            await Basket.remove(list);
            await removed(list);
        });
        // The download is the whole jar, every site (Magnus): the list reviewed
        // when the panel opened, never anything added since.
        action(byId('report-export'), async () => {
            const taken = await Basket.remove(snapshot, true);
            download(taken);
            last = await Basket.last();
            await removed(taken);
        });
    }

    // Kept as it is typed: the popup is gone the moment the person clicks beside it.
    // So the worker does the writing, and only the newest words are called saved.
    function words(f) {
        const box = node('textarea', f.note || '');
        box.value = f.note || '';
        box.maxLength = MAX_NOTE;
        box.setAttribute('aria-label', 'What happened, and what did you expect?');
        box.addEventListener('input', () => {
            const key = ++keys;
            status.textContent = '';
            const kept = chrome.runtime.sendMessage({ type: 'report-type', view, finding: f, note: box.value.trim() }).then(r => {
                if (!r?.kept) throw new Error(r?.error || 'Open the jar again.');
                Object.assign(f, r.kept);
                if (key === keys) status.textContent = 'Saved.';
            }).catch(e => { throw new Error('Not saved. ' + e.message); });
            kept.catch(e => { if (key === keys) status.textContent = e.message; });
            saving = kept;
        });
        return box;
    }

    // Asks for the repository, and then does what the button says: nothing is filled in for later.
    function repoForm(label, button, value, done) {
        const form = node('form', ''), line = node('div', ''), input = node('input', ''), why = node('small', '');
        const name = node('label', label);
        name.append(input);
        input.value = value;
        input.placeholder = 'owner/name';
        input.spellcheck = false;
        input.autocomplete = 'off';
        line.className = 'line';
        line.append(node('small', 'As on GitHub: owner/name'), node('button', button));
        why.setAttribute('role', 'alert');
        form.append(name, line, why);
        form.onsubmit = async e => {
            e.preventDefault();
            const repo = BugJarIssue.repository(input.value);
            if (!repo) { why.textContent = 'That isn’t a repository. Write it as owner/name, or paste its address.'; return; }
            try {
                await saving;
                await chrome.storage.local.set({ [REPOS]: { ...await repos(), [site.value]: repo } });
                await done(repo);
            } catch (err) { why.textContent = err.message; }
        };
        return form;
    }

    // Where this site's issues go, once that is known.
    async function drawRepo() {
        const at = site.value, repo = (await repos())[at], line = byId('report-github');
        if (at !== site.value) return;
        line.hidden = !repo;
        if (!repo) return line.replaceChildren();
        const change = node('button', 'Change');
        change.onclick = () => {
            line.replaceChildren(repoForm('Send this site’s issues to', 'Save', repo, drawRepo));
            line.querySelector('input').select();
        };
        line.replaceChildren('Issues go to ', node('b', repo), ' ', change);
    }

    async function toGitHub(f) {
        const all = await repos(), repo = all[group(f)];
        if (repo) return openIssue(repo, f);
        asking = asking === f.id ? '' : f.id;
        draw(Object.values(all).at(-1) || '');
        const form = byId('report-list').querySelector('form');
        form?.querySelector('input').select();
        form?.scrollIntoView({ block: 'end' });      // all of it, the button too
    }
    async function openIssue(repo, f) {
        const { url, clipboard } = BugJarIssue.draft(repo, f);
        if (clipboard) await navigator.clipboard.writeText(clipboard);
        asking = '';
        draw();
        status.textContent = 'Opened on GitHub. Nothing is posted until you submit it there.';
        await chrome.tabs.create({ url });
    }

    async function copyText(list) {
        await navigator.clipboard.writeText(plain(list));
        status.textContent = 'Copied as plain text. The findings are still here.';
    }

    // The reviewed list is the panel's own: only the Refresh notice reloads it
    // from the jar. Removing, discarding and downloading take findings out of
    // it; anything caught since stays out until the person asks for it
    // (Sophie's review: a removal must not quietly let a late finding in).
    async function refresh(preferred = site.value) {
        const turn = ++revision;
        const [all, retained] = await Promise.all([Basket.all(), Basket.last()]);
        if (turn !== revision) return;
        byId('report-update').hidden = true;
        snapshot = all;
        last = retained;
        view = crypto.randomUUID();
        saving = Promise.resolve();
        keys++;
        render(preferred);
    }

    function render(preferred = site.value) {
        const all = snapshot, retained = last;
        byId('report-total').textContent = all.length;
        byId('report-export').textContent = 'Download all (' + all.length + ')';
        const counts = new Map();
        for (const f of all) counts.set(group(f), (counts.get(group(f)) || 0) + 1);
        site.replaceChildren(...Array.from(counts, ([key, n]) => new Option(key + ' (' + n + ')', key)));
        if (counts.has(preferred)) site.value = preferred;
        byId('report-review').hidden = !all.length;
        byId('report-empty').hidden = !!all.length;
        byId('report-last').hidden = !retained.length;
        const lastSites = new Set(retained.map(group)).size;
        byId('report-last-label').textContent = retained.length
            ? 'Last download · ' + (lastSites === 1 ? group(retained[0]) : lastSites + ' sites') + ' (' + retained.length + ')' : '';
        draw();
    }

    // Takes findings out of the reviewed list, then says whether the jar holds
    // anything the list does not.
    async function removed(list) {
        const ids = new Set(list.map(f => f.id));
        snapshot = snapshot.filter(f => !ids.has(f.id));
        render();
        await checkChanged();
    }
    async function checkChanged() {
        const ids = new Set(snapshot.map(f => f.id));
        const all = await Basket.all();
        byId('report-update').hidden = !all.some(f => !ids.has(f.id));
    }

    for (const [button, type] of [['report-pick', 'report-arm'], ['report-page', 'report-page']]) byId(button).onclick = async () => {
        const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
        const reply = tab && await chrome.tabs.sendMessage(tab.id, {type}, {frameId:0}).catch(() => null);
        if (reply?.armed) window.close();
        else byId('pick-status').textContent = 'Could not start here. Try refreshing an ordinary web page.';
    };
    action(byId('report-open'), async () => {
        const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
        await refresh(tab?.url ? groupUrl(tab.url) : '');
        byId('toolbox').hidden = true;
        reports.hidden = false;
        byId('report-back').focus();
    }, true);
    byId('report-back').onclick = () => {
        reports.hidden = true;
        byId('toolbox').hidden = false;
        byId('report-open').focus();
    };
    action(byId('report-update'), () => refresh(), true);
    site.onchange = async () => {
        const to = site.value;
        site.value = shown;
        try { await saving; } catch (e) { status.textContent = e.message; return; }   // the draft stays in view
        site.value = to;
        status.textContent = '';
        editing = asking = '';
        draw();
    };
    action(byId('report-again'), () => download(last));
    action(byId('report-forget'), async () => {
        await Basket.clearLast(last);
        last = await Basket.last();
        render();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !(changes.reportBasket || changes.reportLastShipped)) return;
        if (reports.hidden) refresh();
        // Do not redraw underneath a review or overwrite a download receipt.
        else checkChanged();
    });
    refresh();
})();
