// Grab starts only from the browser's context menu. The worker opens the card
// in that document; it does not fetch, open URLs or capture pixels for it.
async function grabAt(tabId, frameId) {
    try {
        const [injected] = await chrome.scripting.executeScript({
            target: { tabId, frameIds: [frameId] }, files: ["grab/content.js"]
        });
        if (!injected?.documentId) return "unreachable";
        const [opened] = await chrome.scripting.executeScript({
            target: { tabId, documentIds: [injected.documentId] },
            func: () => window.__MTG?.openAtLast()
        });
        if (opened?.result === "no-point") {
            const [hasUnlock] = await chrome.scripting.executeScript({
                target: { tabId, documentIds: [injected.documentId] },
                func: () => !!window.__MTU_LOADED
            });
            if (hasUnlock?.result) {
                toast(tabId, frameId, "Pocket Sand was reloaded. Refresh this page (F5) to use it here.");
            } else {
                await chrome.scripting.executeScript({
                    target: { tabId, documentIds: [injected.documentId] },
                    files: ["unlock/content.js"]
                });
                toast(tabId, frameId, "Pocket Sand just loaded on this tab — right-click the image again.");
            }
        }
        return opened?.result;
    } catch (_) {
        toast(tabId, frameId, "Pocket Sand cannot run on this page.");
        return "unreachable";
    }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== "mt-grab" || !tab || tab.id == null) return;
    grabAt(tab.id, info.frameId || 0);
});
