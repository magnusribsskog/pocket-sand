(() => {
/*
 * Bug Jar: the hand-over from the page side to its card, in memory only.
 * ========================================================================
 *
 * The page side (report-card.js) offers a finding; the worker keeps it in
 * memory under a fresh token, bound to the tab that offered it. The card,
 * an extension page framed into that same tab, claims it once. A finding
 * nobody claims (the page removed the card, the tab closed) is forgotten
 * after 30 seconds, and all of it goes when the worker stops. Nothing here
 * is ever written to storage: a private address must not outlive the card.
 *
 * The card says it is done through here too, and only its own tab hears it.
 */
'use strict';

const TTL = 30000;
const pending = new Map();   // token -> { tabId, payload, expires }

function sweep(now = Date.now()) {
    for (const [token, p] of pending) if (p.expires <= now) pending.delete(token);
}

function newToken() {
    return [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
}

// Only the card page may claim; content scripts send from the page's address.
const fromCard = sender => !!sender.tab && /^chrome-extension:\/\/[^/]+\/bug-jar\/card\.html(\?[^#]*)?(#|$)/.test(sender.url || '');

// The jar is the popup's. A page's own script has the page's address, and is not let in.
const fromPopup = sender => (sender.url || '').split(/[?#]/)[0] === chrome.runtime.getURL('popup.html');

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    sweep();
    const tabId = sender.tab && sender.tab.id;
    switch (msg && msg.type) {
        case 'report-offer': {
            if (tabId == null || fromCard(sender)) return;
            const token = newToken();
            pending.set(token, { tabId, payload: msg.payload, expires: Date.now() + TTL });
            setTimeout(sweep, TTL + 1000);
            reply({ token });
            return;
        }
        case 'report-claim': {
            const p = pending.get(msg.token);
            if (!p || !fromCard(sender) || p.tabId !== tabId) { reply(null); return; }
            pending.delete(msg.token);   // once
            reply(p.payload);
            return;
        }
        case 'report-drop': {
            const p = pending.get(msg.token);
            if (p && p.tabId === tabId) pending.delete(msg.token);
            return;
        }
        // Words typed in the popup, which may be gone before they are written.
        case 'report-type': {
            if (!fromPopup(sender) || typeof msg.note !== 'string' || !msg.finding?.id) return;
            Basket.type(msg.view, msg.finding, msg.note)
                .then(kept => reply({ kept }), e => reply({ error: e.message }));
            return true;   // the answer comes later
        }
        case 'report-scale': {
            if (tabId == null || !fromCard(sender)) return;
            const scale = Number(msg.scale);
            if (!(scale > 0)) return;
            chrome.tabs.sendMessage(tabId, { type: 'report-scale', token: msg.token, scale }, { frameId: 0 }).catch(() => {});
            return;
        }
        // AutoClicker's pause, between the top frame and the others.
        case 'report-pointing':
        case 'report-restart': {
            if (tabId == null) return;
            chrome.tabs.sendMessage(tabId, msg.type === 'report-restart' ? { type: 'MT_JAR_RESTART' }
                : { type: 'MT_JAR', on: !!msg.on }).catch(() => {});
            return;
        }
        // The top frame has the one notice for the whole tab. The others say
        // when they start or stop having paused clickers; it asks them all,
        // so that a frame that has gone away is not counted.
        case 'report-paused': {
            if (tabId == null) return;
            chrome.tabs.sendMessage(tabId, { type: 'MT_JAR_NOTE', on: !!msg.on }, { frameId: 0 }).catch(() => {});
            return;
        }
        case 'report-any-paused': {
            if (tabId == null) return;
            chrome.scripting.executeScript({ target: { tabId, allFrames: true }, injectImmediately: true,
                func: () => window !== window.top && !!window.__MT_PAUSED && window.__MT_PAUSED() })
                .then(rs => reply(rs.some(r => r.result === true)), () => reply(null));
            return true;   // the answer comes later
        }
        case 'report-waiting': {
            if (tabId == null) return;
            chrome.tabs.sendMessage(tabId, { type: 'MT_WAITING' }, { frameId: 0 })
                .then(r => reply(!!(r && r.waiting)), () => reply(false));
            return true;   // the answer comes later
        }
        case 'report-done': {
            if (tabId == null || !fromCard(sender)) return;
            chrome.tabs.sendMessage(tabId, { type: 'report-done', token: msg.token }, { frameId: 0 }).catch(() => {});
            return;
        }
    }
});

// Version 0.2.0 handed findings over through storage; take away anything it left.
chrome.runtime.onInstalled.addListener(async () => {
    const all = await chrome.storage.local.get(null);
    const stale = Object.keys(all).filter(k => k.startsWith('reportPending:') || k === 'reportCardDone');
    if (stale.length) await chrome.storage.local.remove(stale);
});
})();
