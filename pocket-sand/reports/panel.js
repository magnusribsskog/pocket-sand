(() => {
    'use strict';
    const byId = id => document.getElementById(id);
    const reports = byId('reports');
    const site = byId('report-site');
    const status = byId('report-status');
    const group = f => new URL(f.url).origin;
    let snapshot = [], last = [], revision = 0;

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

    function action(button, run) {
        button.onclick = async () => {
            button.disabled = true;
            status.textContent = '';
            try { await run(); }
            catch (e) { status.textContent = e.message; }
            finally { button.disabled = false; }
        };
    }

    function draw() {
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
            const copy = node('button', 'Copy');
            const remove = node('button', 'Remove');
            remove.className = 'danger';
            action(copy, () => copyText([f]));
            action(remove, async () => {
                await Basket.remove([f]);
                await refresh();
            });
            buttons.append(copy, remove);
            article.append(node('p', f.note || 'No observation'), node('small', describe(f)),
                node('small', f.url), node('small', Number.isFinite(Date.parse(f.found)) ? localTime.format(new Date(f.found)) : "Time unavailable"), details, buttons);
            rows.append(article);
        }
        action(byId('report-copy'), () => copyText(list));
        action(byId('report-clear'), async () => {
            if (!confirm('Discard these ' + list.length + ' findings for ' + group(list[0]) + '?')) return;
            await Basket.remove(list);
            await refresh();
        });
        // The download is the whole jar, every site (Magnus): the list reviewed
        // when the panel opened, never anything added since.
        action(byId('report-export'), async () => {
            download(await Basket.remove(snapshot, true));
            await refresh();
        });
    }

    async function copyText(list) {
        await navigator.clipboard.writeText(plain(list));
        status.textContent = 'Copied as plain text. The findings are still here.';
    }

    async function refresh(preferred = site.value) {
        const turn = ++revision;
        const [all, retained] = await Promise.all([Basket.all(), Basket.last()]);
        if (turn !== revision) return;
        byId('report-total').textContent = all.length;
        byId('report-export').textContent = 'Download all (' + all.length + ')';
        byId('report-update').hidden = true;
        snapshot = all;
        last = retained;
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

    byId('report-pick').onclick = async () => {
        const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
        const reply = tab && await chrome.tabs.sendMessage(tab.id, {type:'report-arm'}, {frameId:0}).catch(() => null);
        if (reply?.armed) window.close();
        else byId('pick-status').textContent = 'Could not start here. Try refreshing an ordinary web page.';
    };
    action(byId('report-open'), async () => {
        const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
        await refresh(tab?.url ? new URL(tab.url).origin : '');
        byId('toolbox').hidden = true;
        reports.hidden = false;
        byId('report-back').focus();
    });
    byId('report-back').onclick = () => {
        reports.hidden = true;
        byId('toolbox').hidden = false;
        byId('report-open').focus();
    };
    action(byId('report-update'), () => refresh());
    site.onchange = () => { status.textContent = ''; draw(); };
    action(byId('report-again'), () => download(last));
    action(byId('report-forget'), async () => {
        await Basket.clearLast(last);
        await refresh();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !(changes.reportBasket || changes.reportLastShipped)) return;
        if (reports.hidden) refresh();
        else {
            // Do not redraw underneath a review or overwrite a download receipt.
            byId('report-update').hidden = false;
        }
    });
    refresh();
})();
