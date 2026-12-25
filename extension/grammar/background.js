// Pocket Sand — GrammarFixer · worker part
//
// Off everywhere until switched on for a site in the popup. No GrammarFixer code is
// loaded on any other page: the manifest does not list these files. Instead, each site
// on the list gets its own registration here, which Chrome keeps while this worker sleeps.
// One registration per site, so that an address Chrome refuses cannot take the others down.
//
// Shared surfaces: storage.local "grammar:sites" (written by the popup and the settings page),
// and registered content scripts whose id starts with "grammar:".
const GRAMMAR_KEY = "grammar:sites";
const GRAMMAR_FILES = ["grammar/engine.js", "grammar/content.js"];
const grammarPattern = (site) => site === "file://" ? "file:///*" : site + "/*";

function grammarScripts(site) {
    const matches = [grammarPattern(site)];
    return [
        { id: "grammar:hook:" + site, matches, js: ["grammar/shadow-hook.js"], runAt: "document_start",
          world: "MAIN", allFrames: true, persistAcrossSessions: true },
        { id: "grammar:fix:" + site, matches, js: GRAMMAR_FILES, runAt: "document_idle",
          allFrames: true, persistAcrossSessions: true },
    ];
}

let grammarQueue = Promise.resolve();
function grammarSync() {
    // One at a time, and the list is read inside the queue, so after quick switching the last choice wins.
    grammarQueue = grammarQueue.catch(() => {}).then(async () => {
        const sites = (await chrome.storage.local.get(GRAMMAR_KEY))[GRAMMAR_KEY] || [];
        const want = sites.flatMap(grammarScripts);
        const have = (await chrome.scripting.getRegisteredContentScripts()).map(s => s.id).filter(i => i.startsWith("grammar:"));
        const gone = have.filter(i => !want.some(s => s.id === i));
        if (gone.length) await chrome.scripting.unregisterContentScripts({ ids: gone });
        for (const s of want.filter(s => !have.includes(s.id))) {
            try { await chrome.scripting.registerContentScripts([s]); }
            catch (err) { console.warn("[GrammarFixer] could not register", s.id, err); }
        }
    });
    return grammarQueue;
}

// A page that was already open when its site was switched on has no script yet. Give it one,
// but never twice: the engine declares globals, and a second copy would throw. Only the site's own
// frames get it, and by document, so a frame that moves on in the meantime isn't given it by mistake.
async function grammarOpenTabs(site) {
    let tabs = [];
    try { tabs = await chrome.tabs.query({ url: grammarPattern(site) }); } catch (_) { return; }
    for (const tab of tabs) {
        try {
            const seen = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, args: [site], func: (site) => {
                const anc = location.ancestorOrigins, name = (o) => o === "null" && location.protocol === "file:" ? "file://" : o;
                return !window.__MTGF && name(location.origin) === site && (!anc || !anc.length || name(anc[anc.length - 1]) === site);
            } });
            const documentIds = seen.filter(r => r.result === true).map(r => r.documentId);
            if (documentIds.length) await chrome.scripting.executeScript({ target: { tabId: tab.id, documentIds }, files: GRAMMAR_FILES });
        } catch (_) { /* a page Chrome keeps extensions out of, or a tab that just closed */ }
    }
}

const grammarFail = (err) => console.warn("[GrammarFixer]", err);
chrome.runtime.onInstalled.addListener(() => { grammarSync().catch(grammarFail); });   // an update clears registrations
chrome.runtime.onStartup.addListener(() => { grammarSync().catch(grammarFail); });
chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local" || !ch[GRAMMAR_KEY]) return;
    const before = ch[GRAMMAR_KEY].oldValue || [], now = ch[GRAMMAR_KEY].newValue || [];
    grammarSync().then(() => Promise.all(now.filter(s => !before.includes(s)).map(grammarOpenTabs))).catch(grammarFail);
});
