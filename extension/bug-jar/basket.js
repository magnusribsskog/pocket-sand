/*
 * Bug Jar: the basket, kept by the extension's own pages only.
 * ==============================================================
 *
 * Findings collect in chrome.storage.local under reportBasket. Every change,
 * adding, shipping or throwing away, reads and writes the whole list, so two
 * changes at once could each start from the same old list and one would be
 * lost. Each change therefore runs under one lock (navigator.locks). It keeps
 * one page's own changes in order. The card has a lock of its own, since its
 * frame is credentialless, and that is enough: the popup closes when somebody
 * clicks on the page, so nobody uses both at once. The popup's typing is written
 * by the worker, under the same lock, because the worker outlives the popup.
 *
 * Content scripts never touch the basket; they run in the page's origin,
 * where this lock is not shared.
 */
const Basket = (() => {
    'use strict';

    const KEY = 'reportBasket';
    const LAST = 'reportLastShipped';
    const LOCK = 'bug-jar-basket';
    const MAX = 200;

    const locked = fn => navigator.locks.request(LOCK, fn);
    const read = async key => (await chrome.storage.local.get(key))[key] || [];

    const typed = new Map();    // finding's ID -> { view, at, note, writing }

    const api = {
        MAX,
        all: () => read(KEY),
        last: () => read(LAST),
        // { added, count }: added is false when the basket is full.
        add: finding => locked(async () => {
            const list = await read(KEY);
            if (list.length >= MAX) return { added: false, count: list.length };
            list.push(finding);
            await chrome.storage.local.set({ [KEY]: list });
            return { added: true, count: list.length };
        }),
        // Mutate only the entries the person reviewed. Never sweep another
        // tab's later additions into a download or a discard.
        remove: (reviewed, archive = false) => locked(async () => {
            const list = await read(KEY);
            const ids = new Set(reviewed.map(f => f.id));
            const selected = list.filter(f => ids.has(f.id));
            if (!ids.size || ids.size !== reviewed.length ||
                JSON.stringify(selected) !== JSON.stringify(reviewed)) {
                throw new Error('These findings changed. Review them again.');
            }
            const update = { [KEY]: list.filter(f => !ids.has(f.id)) };
            if (archive) update[LAST] = selected;
            await chrome.storage.local.set(update);
            return selected;
        }),
        // New words for one finding, and nothing else about it.
        edit: (reviewed, note) => locked(async () => {
            const list = await read(KEY);
            const at = list.findIndex(f => f.id === reviewed.id);
            if (at < 0 || JSON.stringify(list[at]) !== JSON.stringify(reviewed))
                throw new Error('This finding changed. Go back to All tools and open the jar again.');
            list[at] = { ...list[at], note };
            await chrome.storage.local.set({ [KEY]: list });
            return list[at];
        }),
        // Words as they are typed, for the worker. Newer words take the place of any
        // still waiting, so a full jar is not rewritten once for every key. Each
        // write starts from what this view wrote last. Settles when the newest are kept.
        type: (view, reviewed, note) => {
            let t = typed.get(reviewed.id);
            if (!t || t.view !== view) typed.set(reviewed.id, t = { view, at: reviewed, writing: null });
            t.note = note;
            return t.writing ??= (async () => {
                try {
                    let now;
                    do { now = t.note; t.at = await api.edit(t.at, now); } while (t.note !== now);
                    return t.at;
                } finally { t.writing = null; }
            })();
        },
        clearLast: expected => locked(async () => {
            if (JSON.stringify(await read(LAST)) !== JSON.stringify(expected))
                throw new Error('The last download changed. Review it again.');
            await chrome.storage.local.remove(LAST);
        }),
    };
    return api;
})();
