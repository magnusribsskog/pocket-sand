// Pocket Sand — AutoClicker · background (imported by ../background.js)
//
// Three jobs: own the context menu, route the global hotkeys, and keep
// the click-counter badge. The menu API reports WHICH item was clicked
// but not WHERE on the page the right-click happened — the content
// script remembers the last right-click position and pairs it with the
// message we send here.

chrome.runtime.onInstalled.addListener(() => {
    // Menus persist across extension reloads and updates; re-creating the
    // same ids throws "duplicate id" into runtime.lastError on every
    // update. Clear first, create inside the callback.
    chrome.contextMenus.removeAll(() => {
        chrome.contextMenus.create({
            id: "mt-place",
            title: "Place Clicker-Icon",
            contexts: ["page", "frame", "selection", "link", "image", "video"]
        });
        chrome.contextMenus.create({
            id: "mt-pick",
            title: "Pick element to auto-click",
            contexts: ["page", "frame", "selection", "link", "image", "video"]
        });
        // Grab's item, created here so it is never raced by the removeAll above.
        chrome.contextMenus.create({
            id: "mt-grab",
            title: "Image under the pointer…",
            contexts: ["page", "frame", "selection", "link", "image", "video"]
        });
        chrome.contextMenus.create({
            id: "mt-cleanlink",
            title: "Copy clean link",
            contexts: ["link"],
            targetUrlPatterns: ["http://*/*", "https://*/*"]
        });
    });
});

// ── Delivery, and saying so when it fails (v0.5.9) ──────────────────────────
// This used to be one sendMessage with `.catch(() => {})`. The comment even
// named the case it was swallowing — "orphaned script after a reload" — and
// then swallowed it: you reload the extension, right-click an already-open
// tab, pick a menu item, and NOTHING happens. No icon, no panel, no error.
// Both menu items fail identically and invisibly, which reads as "the tool is
// broken" rather than "this tab is stale". Found in the field 2026-08-21 by
// Magnus, on the first card of the first field test, which is exactly where a
// silent failure does the most damage.
//
// content.js:11 has forbidden this since v0.1: "a silent fallback is
// indistinguishable from correct operation and is therefore unacceptable."
// The rule was written about the clicking engine and it applies here too.
//
// Three outcomes, three different truths, and they must not be conflated:
//   - no script yet (tab predates the install) → inject it, carry on silently,
//     because nothing went wrong from the user's side;
//   - script present but orphaned → we CANNOT fix it. The old isolated world
//     still holds window.__MT_LOADED, so re-injecting hits the guard and does
//     nothing, while the orphan's listener belongs to a dead extension
//     context. Only a page reload clears it. So say that, on the page;
//   - cannot inject at all (chrome://, the Web Store, the PDF viewer) → say
//     that instead, because it is a different fact and a permanent one.

function toast(tabId, frameId, text) {
    // Injected fresh from the LIVE extension context, so it runs even when the
    // page's own Pocket Sand is orphaned — which is the whole point.
    chrome.scripting.executeScript({
        target: { tabId, frameIds: [frameId] },
        args: [text],
        func: (text) => {
            document.getElementById("mt-toast")?.remove();
            const d = document.createElement("div");
            d.id = "mt-toast";
            d.setAttribute("role", "status");
            d.textContent = text;
            d.style.cssText =
                "position:fixed;top:12px;left:50%;transform:translateX(-50%);" +
                "z-index:2147483647;background:#191c26;color:#f6f6fa;" +
                "border:1px solid #555969;border-left:4px solid #ffda65;border-radius:10px;padding:10px 16px;" +
                "font:600 14px/1.45 system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.5);" +
                "max-width:80vw;text-align:center";
            document.documentElement.appendChild(d);
            setTimeout(() => d.remove(), 6000);
        }
    }).catch(() => {
        // Even the toast could not land. Nothing is left but the badge.
        chrome.action.setBadgeText({ tabId, text: "✕" }).catch(() => {});
        chrome.action.setTitle({ tabId, title: "Pocket Sand cannot run on this page." })
            .catch(() => {});
    });
}

async function deliver(tabId, frameId, type) {
    try {
        const res = await chrome.tabs.sendMessage(tabId, { type }, { frameId });
        if (res && typeof res === "object") return;
    } catch (_) { /* no receiver — find out which kind */ }

    let loaded;
    try {
        // An old copy may still sit in this page from before a reload of the
        // extension. Ask it to check whether it has been cut off, and retire
        // if so, before deciding whether to inject (0.5.19, see content.js
        // "Orphans").
        const [r] = await chrome.scripting.executeScript({
            target: { tabId, frameIds: [frameId] },
            func: () => {
                try { if (window.__MT_SWEEP) window.__MT_SWEEP(); } catch (_) {}
                return !!window.__MT_LOADED;
            }
        });
        loaded = !!(r && r.result);
    } catch (_) {
        // Cannot reach the page at all. Injecting a toast will fail for the
        // same reason, and its own catch drops to the badge.
        return toast(tabId, frameId, "Pocket Sand cannot run on this page.");
    }

    if (loaded) {
        return toast(tabId, frameId,
            "Pocket Sand was reloaded — refresh this page (F5) to use it here.");
    }

    try {
        await chrome.scripting.executeScript({
            target: { tabId, frameIds: [frameId] },
            files: ["autoclicker/plain-address.js", "autoclicker/content.js"]   // path from the merged root (0.6.0)
        });
        await chrome.tabs.sendMessage(tabId, { type }, { frameId });
    } catch (_) {
        toast(tabId, frameId,
            "Pocket Sand could not start here — refresh the page (F5) and try again.");
    }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (!tab || !tab.id) return;
    // Only our two items: since 0.7.0 the menu is shared ("Image under the
    // pointer" is grab/background.js's), and anything else used to fall
    // through to MT_PICK.
    if (info.menuItemId !== "mt-place" && info.menuItemId !== "mt-pick") return;
    const type = info.menuItemId === "mt-place" ? "MT_PLACE" : "MT_PICK";
    // Every frame runs its own content script (all_frames) with frame-local
    // coordinates — iframe-embedded games are the headline use case. Route
    // the message to the exact frame the user right-clicked in.
    deliver(tab.id, info.frameId || 0, type);
});

// ── Hotkeys: start-all / stop-all on the active tab (v0.4) ──────────────────
// Two commands, not a toggle: a toggle evaluated per frame could stop one
// frame's clickers while starting another's. Start and stop are unambiguous
// in every frame. No frameId → the message reaches all frames.
// executeScript, NOT sendMessage (v0.5.9). An orphaned content script — one
// left behind by an extension reload — keeps its setTimeout chain running, so
// its clickers are still clicking, but its onMessage listener belongs to a
// dead extension context and hears nothing. sendMessage therefore fails
// exactly when the panic button matters most: things are wrong and something
// is still clicking. executeScript runs in the same isolated world the orphan
// lives in, so it reaches window.__MT and can stop it. The popup already
// worked for this reason; the hotkey did not, and nobody had noticed because
// both failure and success are silent.
chrome.commands.onCommand.addListener(async (command, tab) => {
    const op = command === "mt-start-all" ? "startAll"
             : command === "mt-stop-all"  ? "stopAll" : null;
    if (!op) return;
    if (!tab || tab.id == null)
        [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || tab.id == null) return;
    try {
        await chrome.scripting.executeScript({
            target: { tabId: tab.id, allFrames: true },
            args: [op],
            func: (op) => {
                const MT = window.__MT;
                if (!MT) return false;
                if (op === "stopAll") MT.stopAll();
                else MT.startAll("started by hotkey");
                return true;
            }
        });
    } catch (_) { /* chrome:// and friends: nothing there to start or stop */ }
});

// ── Click-counter badge (v0.4) ──────────────────────────────────────────────
// Frames report their ABSOLUTE click totals (throttled); the badge shows
// the per-tab sum. Absolute totals mean service-worker amnesia self-heals:
// after a SW restart the map refills from the next report of each frame.
const tabCounts = new Map();    // tabId → Map(frameId → total clicks)

function fmtBadge(n) {
    if (!n) return "";
    if (n < 10000) return String(n);
    if (n < 1e6) return Math.round(n / 1000) + "k";
    return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
}

// The content script's lifeline (0.5.19). Nothing is said on it; its job is to
// drop. When this extension unloads, orphaned copies in open pages can tell
// they have been cut off. And when a frame is removed from its page, this end
// can tell: the frame's own goodbye message is often lost, because the frame
// is gone before it is delivered, and its tab would stay muted.
chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== "mt-life") return;
    port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        setMuteHold(port.sender, false);
    });
});

chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!msg || msg.type !== "MT_BADGE" || !sender.tab || sender.tab.id == null) return;
    const tabId = sender.tab.id;
    if (!tabCounts.has(tabId)) tabCounts.set(tabId, new Map());
    tabCounts.get(tabId).set(sender.frameId || 0, msg.count | 0);
    let sum = 0;
    for (const v of tabCounts.get(tabId).values()) sum += v;
    chrome.action.setBadgeText({ tabId, text: fmtBadge(sum) }).catch(() => {});
});

// Badge colors: Chrome honors these; Safari styles badges itself and may
// leave these methods undefined — so optional-chain both (a bare call would
// throw at service-worker eval and take the whole worker down). Cosmetic on
// Chrome, no-op on Safari, crash-safe on both.
chrome.action.setBadgeBackgroundColor?.({ color: "#ffd700" });
chrome.action.setBadgeTextColor?.({ color: "#0f0f0f" });

chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === "loading") {
        tabCounts.delete(tabId);
        chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
    }
});
chrome.tabs.onRemoved.addListener((tabId) => tabCounts.delete(tabId));

// ── Sound (0.5.21) ──────────────────────────────────────────────────────────
// Frames ask for their tab to be muted while their clickers run out of view
// (or at all, with sound off). Which frames are asking is kept in session
// storage, so a worker nap does not forget a muted tab. Chrome records WHO
// muted a tab, and that record is the whole safety: only a tab muted by this
// extension is ever unmuted by it. A tab the user muted stays muted.
function mutedByUs(tab) {
    const m = tab && tab.mutedInfo;
    return !!(m && m.muted && m.reason === "extension" && m.extensionId === chrome.runtime.id);
}
async function applyMute(tabId) {
    const key = "mute:" + tabId;
    const frames = (await chrome.storage.session.get(key))[key] || [];
    let tab; try { tab = await chrome.tabs.get(tabId); } catch (_) { return; }
    if (frames.length && !tab.mutedInfo.muted) await chrome.tabs.update(tabId, { muted: true }).catch(() => {});
    else if (!frames.length && mutedByUs(tab)) await chrome.tabs.update(tabId, { muted: false }).catch(() => {});
}
async function forgetMute(tabId) {
    await chrome.storage.session.remove("mute:" + tabId).catch(() => {});
}
let muteQueue = Promise.resolve();
function enqueueMute(fn) {
    muteQueue = muteQueue.then(fn).catch(() => {});
}
function setMuteHold(sender, on) {
    if (!sender || !sender.tab || sender.tab.id == null) return;
    // By document, not by frame: a page that is on its way out must not
    // release the hold of the page that takes its place in the same frame.
    const tabId = sender.tab.id, who = sender.documentId || sender.frameId || 0, key = "mute:" + tabId;
    // One at a time: two frames reporting together would each read the old
    // set and one of them would be lost.
    enqueueMute(async () => {
        const holds = new Set((await chrome.storage.session.get(key))[key] || []);
        if (holds.has(who) === on) return;
        on ? holds.add(who) : holds.delete(who);
        await chrome.storage.session.set({ [key]: [...holds] });
        await applyMute(tabId);
    });
}
chrome.runtime.onMessage.addListener((msg, sender) => {
    if (msg && msg.type === "MT_MUTE") setMuteHold(sender, !!msg.on);
});
// A page that navigates away takes its clickers with it: release the tab.
chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === "loading") enqueueMute(async () => { await forgetMute(tabId); await applyMute(tabId); });
});
chrome.tabs.onRemoved.addListener((tabId) => { enqueueMute(() => forgetMute(tabId)); });
// Every time the worker starts. A frame removed while it slept had nobody to say goodbye to, so ask
// each document that holds a mute whether it is still there. Only Chrome's own word that this document
// is missing releases its hold. No answer in time, no permission or any other error keeps it: a refusal
// is not a goodbye. (test/subframe-mute-loadtest.mjs pins the sentence Chrome uses.)
// And a reload of the extension drops every page's copy mid-mute. Session storage is cleared with it,
// so give back every tab still muted by us.
async function documentGone(tabId, documentId) {
    let timer;
    const late = new Promise(r => { timer = setTimeout(() => r(false), 2000); });
    const asked = chrome.scripting.executeScript({ target: { tabId, documentIds: [documentId] }, func: () => true })
        .then(() => false, (err) => !!err && (err.message === `No document with id ${documentId} in tab with id ${tabId}`
            || /^No tab with id:?\s/.test(err.message)));
    try { return await Promise.race([asked, late]); } finally { clearTimeout(timer); }
}
enqueueMute(async () => {
    const all = await chrome.storage.session.get(null);
    for (const key of Object.keys(all).filter(k => k.startsWith("mute:"))) {
        const tabId = Number(key.slice(5));
        const gone = await Promise.all(all[key].map(who => typeof who === "string" ? documentGone(tabId, who) : false));
        if (!gone.includes(true)) continue;
        await chrome.storage.session.set({ [key]: all[key].filter((_, i) => !gone[i]) });
        await applyMute(tabId);
    }
    const tabs = await chrome.tabs.query({ muted: true }).catch(() => []);
    for (const tab of tabs) {
        const key = "mute:" + tab.id;
        const frames = (await chrome.storage.session.get(key))[key] || [];
        if (!frames.length && mutedByUs(tab)) await chrome.tabs.update(tab.id, { muted: false }).catch(() => {});
    }
});

// ── Serialized page store & per-document counter folder ─────────────────────
// Only this worker writes mt:* keys in the extension, serialized through one
// queue so edits, deletes, imports, and counter folds never race or resurrect
// deleted clickers. Documents write clicks, exit-time trap marks, and unsent
// pagehide ops only to mtn:<page>:<docId>, folded back atomically here.
//
// An unclosed mtn:* key is never folded during the browser session that wrote
// it — live readers already include its clicks — so "closed" is strictly the
// last word of a docId. Anything a crashed tab or whole-browser shutdown left
// unclosed is folded at the next browser start (when storage.session is empty
// and no earlier writer can return), at which point the prior session's
// mtw:folded and mtw:deleted lists are cleared.
const PAGE_PFX = "mt:", MTN_PFX = "mtn:", FOLDED_KEY = "mtw:folded", DELETED_KEY = "mtw:deleted", SESSION_KEY = "mtw:sid";
let storeQueue = Promise.resolve();
const enqueueStore = (fn) => { const r = storeQueue.then(fn, fn); storeQueue = r.then(() => {}, () => {}); return r; };
const foldedMem = new Set();

async function listMtnKeys(pageKey = null) {
    const keys = typeof chrome.storage.local.getKeys === "function"
        ? await chrome.storage.local.getKeys() : Object.keys(await chrome.storage.local.get(null));
    return keys.filter(k => k.startsWith(MTN_PFX) && (!pageKey || PocketSandPlain.isMtnFor(k, pageKey))).sort();
}

async function ensureSession() {
    const got = await chrome.storage.session.get(SESSION_KEY);
    if (typeof got[SESSION_KEY] === "string" && got[SESSION_KEY]) return got[SESSION_KEY];
    const sid = PocketSandPlain.newUid();
    const keepFolded = [], keepDeleted = [];
    const allMtn = await listMtnKeys();
    if (allMtn.length) {
        const vals = await chrome.storage.local.get(allMtn);
        const earlyClosed = new Set();
        for (const k of allMtn) {
            const v = vals[k];
            if (v && typeof v === "object" && v.closed && !v.sid) {
                const p = PocketSandPlain.parseMtnKey(k);
                if (p) earlyClosed.add(p.docId);
            }
        }
        const meta = await foldMtnKeys(allMtn, earlyClosed);
        keepFolded.push(...meta.earlyFolded);
        keepDeleted.push(...meta.earlyDeleted);
    }
    const toSet = {}, toDel = [];
    if (keepFolded.length) toSet[FOLDED_KEY] = keepFolded; else toDel.push(FOLDED_KEY);
    if (keepDeleted.length) toSet[DELETED_KEY] = keepDeleted; else toDel.push(DELETED_KEY);
    if (Object.keys(toSet).length) await chrome.storage.local.set(toSet);
    if (toDel.length) await chrome.storage.local.remove(toDel);
    foldedMem.clear();
    for (const d of keepFolded) foldedMem.add(d);
    await chrome.storage.session.set({ [SESSION_KEY]: sid });
    return sid;
}

async function mutatePage(key, ops) {
    if (typeof key !== "string" || !key.startsWith(PAGE_PFX) || key.length <= PAGE_PFX.length)
        return { ok: false, err: "invalid page key" };
    const sid = await ensureSession();
    await sweepMtn(key, sid);
    const got = await chrome.storage.local.get([key, DELETED_KEY]);
    const present = Object.prototype.hasOwnProperty.call(got, key) && got[key] !== undefined;
    const deletedArr = Array.isArray(got[DELETED_KEY]) ? got[DELETED_KEY] : [];
    const res = PocketSandPlain.applyOps(present, got[key], ops, deletedArr);
    if (!res.ok) return { ok: false, corrupt: !!res.corrupt, err: "unexpected data format in storage (not a list)" };
    const nextDeleted = res.deleted.length ? deletedArr.concat(res.deleted) : null;
    if (res.list.length) {
        if (res.changed || nextDeleted) {
            const batch = {};
            if (res.changed) batch[key] = res.list;
            if (nextDeleted) batch[DELETED_KEY] = nextDeleted;
            await chrome.storage.local.set(batch);
        }
    } else {
        if (nextDeleted) await chrome.storage.local.set({ [DELETED_KEY]: nextDeleted });
        if (present || res.changed) await chrome.storage.local.remove(key);
    }
    return { ok: true, list: res.list, idMap: res.idMap, droppedCreates: res.droppedCreates, sid };
}

async function foldMtnKeys(mtnKeys, earlyClosed = null) {
    const byPage = new Map(), stray = [], earlyFolded = [], earlyDeleted = [];
    for (const mk of mtnKeys) {
        const p = PocketSandPlain.parseMtnKey(mk);
        if (!p) { stray.push(mk); continue; }
        (byPage.get(p.pageKey) || byPage.set(p.pageKey, []).get(p.pageKey)).push(mk);
    }
    if (stray.length) await chrome.storage.local.remove(stray).catch(() => {});
    for (const [pageKey, keys] of byPage) {
        const got = await chrome.storage.local.get([pageKey, FOLDED_KEY, DELETED_KEY, ...keys]);
        const present = Object.prototype.hasOwnProperty.call(got, pageKey) && got[pageKey] !== undefined;
        const foldedArr = Array.isArray(got[FOLDED_KEY]) ? got[FOLDED_KEY] : [], foldedSet = new Set(foldedArr);
        const deletedArr = Array.isArray(got[DELETED_KEY]) ? got[DELETED_KEY] : [];
        const ops = [], toZero = {}, toRemove = [], newlyFolded = [];
        let pageHasEarly = false;
        for (const mk of keys) {
            if (!Object.prototype.hasOwnProperty.call(got, mk)) continue;
            const v = got[mk], docId = PocketSandPlain.parseMtnKey(mk).docId;
            if (v === null || typeof v !== "object" || foldedSet.has(docId)) { toRemove.push(mk); continue; }
            if (Array.isArray(v.ops)) ops.push(...v.ops);
            if (v.c || v.t) ops.push({ op: "fold", clicks: v.c, traps: v.t });
            toZero[mk] = null; toRemove.push(mk); newlyFolded.push(docId); foldedSet.add(docId);
            if (earlyClosed && earlyClosed.has(docId)) { earlyFolded.push(docId); pageHasEarly = true; }
        }
        if (newlyFolded.length) {
            const res = PocketSandPlain.applyOps(present, got[pageKey], ops, deletedArr);
            if (!res.ok) { await chrome.storage.local.remove(toRemove).catch(() => {}); continue; }
            if (pageHasEarly && res.deleted.length) earlyDeleted.push(...res.deleted);
            const nextFolded = foldedArr.concat(newlyFolded);
            const nextDeleted = res.deleted.length ? deletedArr.concat(res.deleted) : null;
            const dirty = res.changed || !!nextDeleted || ops.length > 0 || (!res.list.length && present);
            if (res.list.length) {
                if (dirty) {
                    const batch = Object.assign({ [FOLDED_KEY]: nextFolded }, toZero);
                    if (res.changed) batch[pageKey] = res.list;
                    if (nextDeleted) batch[DELETED_KEY] = nextDeleted;
                    await chrome.storage.local.set(batch);
                    for (const d of newlyFolded) foldedMem.add(d);
                }
            } else {
                if (nextDeleted) await chrome.storage.local.set({ [DELETED_KEY]: nextDeleted });
                if (present || res.changed) await chrome.storage.local.remove(pageKey);
                if (dirty) {
                    await chrome.storage.local.set(Object.assign({ [FOLDED_KEY]: nextFolded }, toZero));
                    for (const d of newlyFolded) foldedMem.add(d);
                }
            }
        }
        if (toRemove.length) await chrome.storage.local.remove(toRemove).catch(() => {});
    }
    return { earlyFolded, earlyDeleted };
}

async function sweepMtn(pageKey = null, sid = null) {
    const curSid = sid || await ensureSession();
    const keys = await listMtnKeys(pageKey);
    if (!keys.length) return;
    const got = await chrome.storage.local.get(keys), ready = [];
    for (const k of keys) {
        const v = got[k];
        if (v === null || typeof v !== "object" || v.closed || v.sid !== curSid) ready.push(k);
    }
    if (ready.length) await foldMtnKeys(ready);
}

chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local") return;
    const toFold = Object.entries(ch).filter(([k, v]) => {
        if (!k.startsWith(MTN_PFX) || !Object.prototype.hasOwnProperty.call(v, "newValue")) return false;
        const nv = v.newValue;
        if (nv === null || typeof nv !== "object" || nv.closed) return true;
        const p = PocketSandPlain.parseMtnKey(k);
        return !!(p && foldedMem.has(p.docId));
    }).map(([k]) => k);
    if (toFold.length) enqueueStore(async () => { await ensureSession(); await foldMtnKeys(toFold); }).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === "MT_SESSION" || msg.type === "MT_MUTATE" || msg.type === "MT_FOLD") {
        const run = msg.type === "MT_SESSION"
            ? () => ensureSession().then(sid => ({ ok: true, sid }))
            : msg.type === "MT_MUTATE"
                ? () => mutatePage(msg.key, msg.ops)
                : () => ensureSession().then(sid => sweepMtn(msg.key || null, sid)).then(() => ({ ok: true }));
        enqueueStore(run).then(sendResponse, err => sendResponse({ ok: false, err: (err && err.message) || String(err) }));
        return true;
    }
});

async function initWorker() {
    const sid = await ensureSession();
    await sweepMtn(null, sid);
}
chrome.runtime.onStartup.addListener(() => { enqueueStore(initWorker); });
enqueueStore(initWorker);
