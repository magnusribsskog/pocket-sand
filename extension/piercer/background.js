// Pocket Sand — Piercer · background (imported by ../background.js)
//
// One job: own per-tab on/off and broadcast it to every frame, so an
// iframe pierces together with the page around it.
//
// The switch arrives two ways: the popup (MTP_SETTAB, an absolute on/off)
// and Esc on the page (MTP_EXITED). The Alt+Shift+P command was removed in
// Piercer 0.8.0: Chrome and other extensions want that chord too, and a shortcut
// that only sometimes reaches us is worse than none.
//
// STICKY PER TAB (Piercer 0.8.0, Magnus, 2026-12-08). Piercer used to die with the
// page: every navigation turned it off, so a site that reloads on each step
// made you switch it on again at every step. Now the mode belongs to the
// TAB and survives navigation in it. It does not spread to other tabs: a
// tool that moves where clicks land should not follow you somewhere you have
// forgotten it is on. Each new document asks for its tab's mode (MTP_ASK)
// and starts if the answer is on, announcing itself exactly as before.
//
// The mode lives in chrome.storage.session, not in a Map: MV3 workers idle
// out and lose their memory, and a page loading while the worker sleeps must
// still get the right answer. Session storage dies with the browser, which
// is the right lifetime: nothing about piercing survives a restart.

const MTP_KEY = (tabId) => "mtp:tab:" + tabId;

async function modeOf(tabId) {
    const got = await chrome.storage.session.get(MTP_KEY(tabId));
    return got[MTP_KEY(tabId)] === true;
}

async function setMode(tabId, on) {
    if (on) {
        await chrome.storage.session.set({ [MTP_KEY(tabId)]: true });
        try {
            const seen = await chrome.scripting.executeScript({
                target: { tabId, allFrames: true },
                func: () => !window.__MTP_LOADED
            });
            const documentIds = seen.filter(r => r.result === true).map(r => r.documentId);
            if (documentIds.length)
                await chrome.scripting.executeScript({ target: { tabId, documentIds }, files: ["piercer/content.js"] });
        } catch (_) {}
    } else {
        await chrome.storage.session.remove(MTP_KEY(tabId));
    }
    await chrome.tabs.sendMessage(tabId, { type: "MTP_SET", on }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (!msg) return;
    // Esc in any frame stops the whole tab — the frame reports, we broadcast.
    if (msg.type === "MTP_EXITED" && sender.tab && sender.tab.id)
        setMode(sender.tab.id, false);
    if (msg.type === "MTP_SETTAB" && msg.tabId) {
        setMode(msg.tabId, !!msg.on).then(() => reply(true), () => reply(false));
        return true;
    }
    // A fresh document asking whether its tab is piercing.
    if (msg.type === "MTP_ASK" && sender.tab && sender.tab.id) {
        modeOf(sender.tab.id).then(on => reply({ on }), () => reply({ on: false }));
        return true;   // reply arrives asynchronously
    }
});

chrome.tabs.onRemoved.addListener((tabId) => {
    chrome.storage.session.remove(MTP_KEY(tabId)).catch(() => {});
});
