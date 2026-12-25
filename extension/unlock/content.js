// Pocket Sand — Unlock · content script (document_start, every frame)
//
// Gives back right-click, text selection, copy and paste on a page that
// takes them away. Switched on from the popup, per SITE, and remembered:
// every tab of that site, now and after a restart, until you switch it off
// (popup) or forget it (options page). Per site, not everywhere, so it never
// follows you into a web editor whose own right-click and paste you need.
// (Per tab and per session until later on 2026-12-08: Magnus hit a paper that
// blocks selection and wanted it on there for good.)
//
// HOW. Pages block these by listening for the event and cancelling it
// (contextmenu, selectstart, copy, cut, paste, dragstart), or with
// `user-select: none`. This script runs before any of the page's own
// scripts, so its listener on window, capture phase, is the first listener
// the event meets anywhere. When the tab is unlocked it stops the event
// there: the page's handlers never run, so nothing can cancel it, and the
// browser does its normal thing. A stylesheet puts selection back.
//
// WHAT IT DOES NOT DO. It gives you the browser's ordinary right-click,
// selection and clipboard on what the page already shows. It does not
// reveal hidden content, and it is not a way past a paywall: see "What
// Pocket Sand will not do" in the README.
//
// THE COST, said up front: while it is on, the page's own right-click menu,
// copy handling and paste handling are off too. A web editor (a document or
// spreadsheet app) can misbehave. That is why it is a switch, per tab.
//
// It always does one other small thing, on or off: it remembers where the
// last right-click happened (window.__MT_LAST_CTX), which "Image under the
// pointer" needs, because the menu API reports which item was chosen but not
// where.

(() => {
    "use strict";
    if (window.__MTU_LOADED) return;
    window.__MTU_LOADED = true;

    const canStore = typeof chrome !== "undefined" && chrome.storage && chrome.storage.local;
    const SITES_KEY = "unlock:sites";   // chrome.storage.local: the unlocked sites, as origins
    const EVENTS = ["contextmenu", "selectstart", "copy", "cut", "paste", "dragstart"];
    const OUR_HOSTS = new Set(["pocket-sand-root", "pocket-sand-piercer-root", "pocket-sand-grab-root",
                               "pocket-sand-unlock-note"]);
    let on = false;
    // The site this frame belongs to: the top-level page's origin.
    const anc = location.ancestorOrigins;
    let SITE = anc && anc.length ? anc[anc.length - 1] : location.origin;
    if (SITE === "null" && location.protocol === "file:") SITE = "file://";

    // Our own UI (AutoClicker icons are configured by right-click) must keep
    // its events: never stop one whose path runs through a Pocket Sand host.
    const ours = (e) => e.composedPath().some(n => n && n.id && OUR_HOSTS.has(n.id));

    function guard(e) {
        if (e.type === "contextmenu" && e.isTrusted)
            window.__MT_LAST_CTX = { clientX: e.clientX, clientY: e.clientY, pageX: e.pageX, pageY: e.pageY };
        if (!on || ours(e)) return;
        // AutoClicker records the right-click point in its own document-level
        // listener, which this stop would hide from it. Feed it directly.
        if (e.type === "contextmenu" && typeof window.__MT_CTX_FEED === "function") {
            try { window.__MT_CTX_FEED(e); } catch (_) {}
        }
        e.stopImmediatePropagation();
    }
    for (const t of EVENTS) addEventListener(t, guard, true);

    const css = document.createElement("style");
    css.id = "pocket-sand-unlock-css";
    css.textContent =
        "*, *::before, *::after { -webkit-user-select: text !important; user-select: text !important;" +
        " -webkit-touch-callout: default !important; }";

    // A short, plain notice when you switch it on, in the top frame only: a
    // tool that changes how the page behaves says so (nothing silent). Not
    // on every page load of a remembered site: on a paper read daily that is
    // noise (Magnus, 2026-12-08). Then the popup's purple switch and the
    // options page's list are the standing record.
    function announce() {
        if (window !== window.top) return;
        const put = () => {
            const host = document.createElement("div");
            host.id = "pocket-sand-unlock-note";
            (window.__PS_HOSTS ||= new WeakSet()).add(host);
            host.style.cssText = "position:fixed;left:12px;bottom:12px;max-width:calc(100vw - 24px);z-index:2147483647;pointer-events:none;";
            const r = host.attachShadow({ mode: "open" });
            r.innerHTML = `<style>
                div { font: 14px/1.5 system-ui,sans-serif; color: #f6f6fa; background: #191c26; border: 1px solid #555969; border-left: 4px solid #bbaaff;
                      border-radius: 10px; padding: 10px 14px; box-shadow: 0 8px 32px #0005;
                      text-wrap: balance; transition: opacity .4s; }
                b { color: #bbaaff; font-weight: 700; }</style>
                <div role="status"><b>Pocket Sand</b> · Right-click, select and copy unlocked for this site</div>`;
            document.documentElement.appendChild(host);
            setTimeout(() => { r.querySelector("div").style.opacity = "0"; }, 3500);
            setTimeout(() => host.remove(), 4000);
        };
        if (document.documentElement) put();
        else addEventListener("DOMContentLoaded", put, { once: true });
    }

    function set(want, live) {
        if (want === on) return;
        on = want;
        if (on) {
            (document.head || document.documentElement).appendChild(css);
            if (live) announce();
        } else css.remove();
    }

    // Read the list ourselves, and follow it: switching a site on or off in
    // the popup reaches every open tab of that site through onChanged.
    if (canStore) {
        try {
            chrome.storage.local.get(SITES_KEY)
                .then((v) => set((v[SITES_KEY] || []).includes(SITE)), () => {});
            chrome.storage.onChanged.addListener((ch, area) => {
                if (area === "local" && ch[SITES_KEY])
                    set((ch[SITES_KEY].newValue || []).includes(SITE), true);
            });
        } catch (_) { /* extension reloaded under us: stay as we are */ }
    }

    window.__MTU = { set, site: SITE, get on() { return on; } };   // read by the popup and the tests
})();
