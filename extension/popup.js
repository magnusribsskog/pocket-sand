// Pocket Sand · popup (AutoClicker's circuit breaker, plus Piercer's and Keep Awake's switches, and the QR door)
//
// Two halves, and the split is the point (v0.5.6). The top half talks to the
// page you are on and needs it to answer. The bottom half — the arm switch
// and the saved-pages list — talks only to storage, so it works when the page
// does not: on a chrome:// tab, on a tab that has not refreshed, and above
// all on a page that auto-clicks a link and takes itself away before you can
// reach anything on it. Every previous escape route ran through the page.
// These two do not.

const ARM_KEY  = "mtcfg:armed";
const PAGE_PFX = "mt:";

(async () => {
    const countEl   = document.getElementById("count");
    const runningEl = document.getElementById("running");
    const framesEl  = document.getElementById("frames");
    const mainEl    = document.getElementById("main");
    const offlineEl = document.getElementById("offline");
    const armEl     = document.getElementById("arm");
    const armNoteEl = document.getElementById("arm-note");
    const pagesEl   = document.getElementById("pages");

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    // ── The page half ───────────────────────────────────────────────────────
    // With all_frames, every frame runs its own Pocket Sand. tabs.sendMessage
    // broadcast returns only the FIRST frame's response — counts would lie
    // on framed pages. executeScript(allFrames) runs in the same isolated
    // world as the content scripts and reports per frame, honestly.
    async function frames(op) {
        try {
            const results = await chrome.scripting.executeScript({
                target: { tabId: tab.id, allFrames: true },
                func: (op) => {
                    const MT = window.__MT;
                    if (!MT) return null;
                    if (op === "stopAll")   MT.stopAll();
                    if (op === "removeAll") MT.removeAll();
                    return {
                        count: MT.clickers.size,
                        running: [...MT.clickers.values()].filter(c => c.running).length
                    };
                },
                args: [op]
            });
            const live = results.map(r => r.result).filter(Boolean);
            if (!live.length) return { count: 0, running: 0, frames: 0 };
            return live.reduce((a, r) => ({
                count: a.count + r.count,
                running: a.running + r.running,
                frames: a.frames + 1
            }), { count: 0, running: 0, frames: 0 });
        } catch (_) {
            // chrome:// pages, the Web Store, or a tab needing refresh after
            // an extension reload. Say so — silence is worse. The arm switch
            // and the page list below stay up regardless.
            mainEl.style.display = "none";
            offlineEl.style.display = "block";
            return null;
        }
    }

    function render(s) {
        if (!s) return;
        mainEl.classList.toggle("empty", s.count === 0);
        mainEl.classList.toggle("live", s.running > 0);
        countEl.textContent = s.count;
        runningEl.textContent = s.running;
        framesEl.textContent = s.frames > 1 ? ` · across ${s.frames} frames` : "";
    }

    document.getElementById("stop-all").addEventListener("click", async () => {
        render(await frames("stopAll"));
    });

    // The escape hatch for a clicker whose own controls became unreachable:
    // removal must never depend on reaching the icon.
    document.getElementById("remove-all").addEventListener("click", async () => {
        render(await frames("removeAll"));
        drawPages();
    });

    // ── The storage half: works with no page at all ─────────────────────────
    async function drawArm() {
        const got = await chrome.storage.local.get(ARM_KEY);
        // Absent means armed. Disarming is an explicit act, so an empty or
        // damaged store can never leave the tool silently switched off.
        const armed = got[ARM_KEY] !== false;
        armEl.textContent = armed ? "Auto-start allowed" : "Auto-start blocked";
        armEl.classList.toggle("off", !armed);
        armNoteEl.textContent = armed
            ? "Restart-on-load clickers will start themselves."
            : "No clicker will start itself on any page. Saved clickers are "
              + "untouched — they just wait for you.";
        armNoteEl.classList.toggle("warn", !armed);
    }

    armEl.addEventListener("click", async () => {
        const got = await chrome.storage.local.get(ARM_KEY);
        const armed = got[ARM_KEY] !== false;
        await chrome.storage.local.set({ [ARM_KEY]: !armed });
        drawArm();
    });

    // Sound (0.5.21): a clicker's clicks play the page's own sounds. The
    // content script mutes its tab while clickers run out of view, or always
    // while they run when this is off. Storage only, like the arm switch.
    const SOUND_KEY = "mtcfg:sound";
    const soundEl = document.getElementById("sound");
    const soundNoteEl = document.getElementById("sound-note");
    async function drawSound() {
        const off = (await chrome.storage.local.get(SOUND_KEY))[SOUND_KEY] === "off";
        soundEl.textContent = off ? "Sound off while clicking" : "Sound on";
        soundEl.classList.toggle("off", off);
        soundNoteEl.textContent = off
            ? "Tabs are muted whenever their clickers run."
            : "Tabs are muted only while their clickers run out of view.";
    }
    soundEl.addEventListener("click", async () => {
        const off = (await chrome.storage.local.get(SOUND_KEY))[SOUND_KEY] === "off";
        await chrome.storage.local.set({ [SOUND_KEY]: off ? "on" : "off" });
        drawSound();
    });
    drawSound();

    // Every page that has clickers saved, listed and forgettable from here —
    // which is the answer to "the page won't let me stay on it long enough to
    // remove the clicker." You do not have to be on a page to clear it.
    async function drawPages() {
        const all = await chrome.storage.local.get(null);
        const keys = Object.keys(all).filter(k => k.startsWith(PAGE_PFX)).sort();
        pagesEl.textContent = "";
        if (!keys.length) {
            const d = document.createElement("div");
            d.className = "empty";
            d.textContent = "No saved clickers.";
            pagesEl.appendChild(d);
            return;
        }
        for (const k of keys) {
            const n = Array.isArray(all[k]) ? all[k].length : 0;
            if (!n) continue;
            const row = document.createElement("div");
            row.className = "prow";

            const url = document.createElement("span");
            url.className = "purl";
            // textContent, never innerHTML: this string comes from a page the
            // user visited and is not ours to trust.
            url.textContent = k.slice(PAGE_PFX.length);
            url.title = url.textContent;

            const num = document.createElement("span");
            num.className = "pn";
            num.textContent = n;

            const del = document.createElement("button");
            del.textContent = "forget";
            del.addEventListener("click", async () => {
                const res = await chrome.runtime.sendMessage({
                    type: "MT_MUTATE", key: k, ops: [{ op: "removePage" }]
                }).catch(() => null);
                if (!res) await chrome.storage.local.remove(k);
                drawPages();
                render(await frames("state"));
            });

            row.append(url, num, del);
            pagesEl.appendChild(row);
        }
    }

    // The popup stays a circuit breaker on purpose (CONSULTATIONS #12). The
    // management surface — per-clicker removal, import, export — is a full
    // tab, because it is where you go to FIND something, not to kill it.
    document.getElementById("manage").addEventListener("click", () => {
        chrome.runtime.openOptionsPage();
        window.close();
    });

    // ── Piercer (merged 2026-09-23) ─────────────────────────────────────────
    // The page is the truth about whether Piercer is on: the worker's memory
    // dies whenever MV3 idles it out, the content script's does not. So read
    // the top frame, and send an ABSOLUTE on/off for the worker to broadcast
    // to every frame.
    const pierceEl = document.getElementById("pierce");
    async function pierceState() {
        try {
            const [r] = await chrome.scripting.executeScript({
                target: { tabId: tab.id, frameIds: [0] },
                func: () => window.__MTP ? window.__MTP.active : false
            });
            return r ? r.result : null;
        } catch (_) { return null; }
    }
    function showSwitch(button, on, unavailable = "Unavailable on this page") {
        button.disabled = on === null;
        button.classList.toggle("on", on === true);
        button.setAttribute("aria-checked", String(on === true));
        button.title = button.disabled ? unavailable : on ? "Turn off" : "Turn on";
        const hint = button.previousElementSibling.querySelector("small");
        hint.dataset.original ??= hint.textContent;
        hint.textContent = button.disabled ? unavailable : hint.dataset.original;
    }
    async function drawPierce() {
        const on = await pierceState();
        showSwitch(pierceEl, on ?? null);
    }
    pierceEl.addEventListener("click", async () => {
        const on = await pierceState();
        if (on === null) return;
        await chrome.runtime.sendMessage({ type: "MTP_SETTAB", tabId: tab.id, on: !on });
        await drawPierce();
        setTimeout(drawPierce, 80);
    });

    // ── Keep Awake (Pocket Sand 0.7.0) ──────────────────────────────────────────────────
    // The worker owns the state (storage.session) and the power request; the
    // popup only asks and tells. Works on any tab, chrome:// pages included,
    // except that a page we cannot script cannot be nudged.
    const awakeEl = document.getElementById("awake");
    const nudgeEl = document.getElementById("nudge");
    const awakeNoteEl = document.getElementById("awake-note");
    const scriptable = /^(https?|file):/.test(tab.url || "");
    // A worker that does not answer is an old one: Chrome rereads an unpacked
    // extension's popup from disk, but runs the new worker (and grants new
    // permissions) only after a reload. Say that instead of drawing nothing.
    const STALE = "reload Pocket Sand in chrome://extensions";
    const ask = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);
    async function drawAwake() {
        const s = await ask({ type: "AWAKE_GET" });
        if (!s) {
            showSwitch(awakeEl, null, STALE);
            nudgeEl.disabled = true;
            nudgeEl.textContent = "—";
            awakeNoteEl.textContent = "This part of Pocket Sand was updated but not yet reloaded.";
            return;
        }
        const nudging = s.tabs.includes(tab.id);
        showSwitch(awakeEl, s.on);
        document.querySelector("#extras summary").textContent = s.tabs.length
            ? "Tab nudging & tool details · " + s.tabs.length + " active"
            : "Tab nudging & tool details";
        nudgeEl.classList.toggle("on", nudging);
        nudgeEl.disabled = !scriptable;
        nudgeEl.textContent = !scriptable ? "this page can't be nudged"
            : nudging ? "◉ nudging this tab — stop" : "○ also nudge this tab";
        const others = s.tabs.filter(t => t !== tab.id).length;
        awakeNoteEl.textContent = "Asks Chrome to keep the display and computer awake while idle. "
            + "Nudging sends a synthetic mouse movement to the tab about every 30 s. "
            + "Sites can ignore it. It can't move your real pointer or override screen-lock policy."
            + (others ? ` Also nudging ${others} other tab${others > 1 ? "s" : ""}.` : "");
    }
    awakeEl.addEventListener("click", async () => {
        const s = await chrome.runtime.sendMessage({ type: "AWAKE_GET" });
        await chrome.runtime.sendMessage({ type: "AWAKE_SET", on: !(s && s.on) });
        drawAwake();
    });
    nudgeEl.addEventListener("click", async () => {
        const s = await chrome.runtime.sendMessage({ type: "AWAKE_GET" });
        const nudging = !!(s && s.tabs.includes(tab.id));
        await chrome.runtime.sendMessage({ type: "AWAKE_NUDGE", tabId: tab.id, on: !nudging });
        drawAwake();
    });

    // ── QR code (Pocket Sand 0.7.0) ──────────────────────────────────────────
    // Opens the generator in a tab, with this page's address already in it.
    document.getElementById("qr").addEventListener("click", () => {
        const url = chrome.runtime.getURL("qr/qr.html") +
            (tab.url ? "?text=" + encodeURIComponent(tab.url) : "");
        chrome.tabs.create({ url, index: tab.index + 1 });
        window.close();
    });

    // ── Unlock (Pocket Sand 0.7.0) ───────────────────────────────────────────
    // Per site, remembered in storage.local; every page of the site reads the
    // list itself, so this only writes it. The site is the tab's origin, the
    // same value every frame of the page computes for itself.
    const UNLOCK_KEY = "unlock:sites";
    const unlockEl = document.getElementById("unlock");
    let site = null;
    try { const u = new URL(tab.url); site = /^(https?|file):$/.test(u.protocol) ? u.origin : null; } catch (_) {}
    if (site === "null") site = "file://";
    const unlockedSites = async () => (await chrome.storage.local.get(UNLOCK_KEY))[UNLOCK_KEY] || [];
    async function drawUnlock() {
        if (!site) return showSwitch(unlockEl, null);
        const on = (await unlockedSites()).includes(site);
        showSwitch(unlockEl, on);
    }
    unlockEl.addEventListener("click", async () => {
        if (!site) return;
        const sites = new Set(await unlockedSites());
        const turningOn = !sites.has(site);
        if (turningOn) {
            const targets = new Set(tab?.id != null ? [tab.id] : []);
            try {
                const pat = site === "file://" ? "file:///*" : site + "/*";
                for (const t of await chrome.tabs.query({ url: pat })) if (t.id != null) targets.add(t.id);
            } catch (_) {}
            for (const tid of targets) {
                try {
                    const seen = await chrome.scripting.executeScript({
                        target: { tabId: tid, allFrames: true },
                        func: () => !window.__MTU_LOADED
                    });
                    const documentIds = seen.filter(r => r.result === true).map(r => r.documentId);
                    if (documentIds.length)
                        await chrome.scripting.executeScript({ target: { tabId: tid, documentIds }, files: ["unlock/content.js"] });
                } catch (_) {}
            }
            sites.add(site);
        } else {
            sites.delete(site);
        }
        await chrome.storage.local.set({ [UNLOCK_KEY]: [...sites].sort() });
        drawUnlock();
    });

    // ── GrammarFixer ─────────────────────────────────────────────────────────
    // Per site, like Unlock, and this only writes the list. The worker loads the
    // tool on that site, in open tabs too; a page that has it follows the list itself.
    const GRAMMAR_KEY = "grammar:sites";
    const grammarEl = document.getElementById("grammar");
    const grammarSites = async () => (await chrome.storage.local.get(GRAMMAR_KEY))[GRAMMAR_KEY] || [];
    async function drawGrammar() {
        showSwitch(grammarEl, site ? (await grammarSites()).includes(site) : null);
    }
    grammarEl.addEventListener("click", async () => {
        if (!site) return;
        const sites = new Set(await grammarSites());
        if (sites.has(site)) sites.delete(site); else sites.add(site);
        await chrome.storage.local.set({ [GRAMMAR_KEY]: [...sites].sort() });
        drawGrammar();
    });

    render(await frames("state"));
    drawAwake();
    drawUnlock();
    drawGrammar();
    drawPierce();
    drawArm();
    drawPages();
    chrome.storage.onChanged?.addListener((ch, area) => {
        if (area === "local" && Object.keys(ch).some(k => k.startsWith(PAGE_PFX))) drawPages();
    });

    const live = setInterval(async () => {
        const s = await frames("state");
        if (!s) { clearInterval(live); return; }
        render(s);
    }, 1000);
})();
