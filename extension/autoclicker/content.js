// ============================================================================
// Pocket Sand — AutoClicker · content script (the whole product, really)
//
// DESIGN CONSTRAINTS — read before touching:
//  - The clicker icon IS the interface. Every clicker is a visible object
//    on the page, configured in place via right-click. The popup is only a
//    global view + panic button.
//  - Anchor to elements, not coordinates, whenever possible. Fingerprint =
//    CSS path + tag + id + text snippet; re-find on loss. Coordinates are
//    the freehand fallback, not the default.
//  - A silent fallback is indistinguishable from correct operation and is
//    therefore unacceptable. Every stop has a reason and the reason is
//    shown on the icon and in the config panel.
//  - Safety valve default-on: stop after 10 minutes unless configured off.
//  - Visual feedback via `outline` and our own shadow-DOM overlay only —
//    never mutate the page's style attributes, never shift its layout.
//  - Synthetic clicks are isTrusted:false. That is an honest limitation,
//    documented in the README, not something to hide or hack around.
//  - Twin-node gates (v0.3): a Sensor is a SECOND fingerprinted element
//    that gates the clicks ("click collect when the counter reads ≥100").
//    Waiting-for-condition is a healthy running state — amber eye, honest
//    status, never an error. A LOST sensor is an error and says so. The
//    Finger taps when clicking actually begins, not when the engine arms.
// ============================================================================

(() => {
    "use strict";
    if (window.__MT_LOADED) return;
    window.__MT_LOADED = true;

    const VALVE_DEFAULT_MIN = 10;      // the safety valve: default stop-after
    const MIN_INTERVAL_MS   = 30;      // floor; below this is a DoS, not a tool
    const MAX_MISSES        = 20;      // consecutive failed ticks before giving up...
    // ...AND this long, because a count is not a time: at 50ms, 20 misses are
    // one second, and a fast clicker quit on a page that was merely still
    // drawing (0.5.22). An auto-started clicker waits longer still: on page
    // load its target may not exist yet — Cookie Clicker builds its cookie
    // and store in script, seconds after load on a slow machine, and every
    // auto-start there died "target element lost" (Magnus, 2026-09-24).
    const MISS_PATIENCE_MS  = 5000;
    const LOAD_PATIENCE_MS  = 30000;

    // ── The exit-loop guard (v0.5.6) ────────────────────────────────────────
    // Reported by Magnus 2026-08-21: put a restart-on-load clicker on a
    // navigation element and the page becomes unreachable. It loads, the
    // clicker auto-starts, it clicks the link, the page is gone — and you were
    // never on it long enough to remove the clicker. Every escape route the
    // tool had went THROUGH the page: the icon, the panel, the hotkeys, even
    // the popup's STOP ALL, which reaches into the tab you are no longer on.
    // A safety valve you can only reach from inside the trap is not a valve.
    //
    // Three independent outs, deliberately not one:
    //  - GRACE: an auto-start never fires instantly, so a hand always beats it.
    //  - ARM: a global switch, held outside any page, that no page can defeat.
    //  - TRAP DETECTION: a clicker that navigated away from its own page last
    //    time refuses to auto-start, and says so.
    const ARM_KEY           = "mtcfg:armed";   // NOT "mt:" — that prefix is pages
    const AUTOSTART_GRACE_MS = 3000;   // hand-beats-machine window on load
    const NAV_ATTRIBUTION_MS = 1500;   // unload this soon after our click = ours
    const TRAP_RULE = 2;               // 2 = attributed by the page's own navigate (0.5.17)
    // A guarded navigation click waits for the page to stop changing, then
    // settles, then fires exactly once. The cap exists because "stable" is not
    // reachable on a page with a spinner or a carousel, and a guard that can
    // wait forever is a hang wearing a safety jacket.
    const NAV_QUIET_MS   = 800;        // no DOM mutations for this long = stable
    const NAV_SETTLE_MS  = 2000;       // Magnus's 2s, after stability
    const NAV_CAP_MS     = 10000;      // give up waiting for quiet, say so, click
    // Mutable: SPAs change pathname without a page load, so the key follows
    // the route (see onRouteChange).
    let storeKey = "mt:" + location.origin + location.pathname;

    // Successive clickers get individual colors, assigned by id so they
    // survive reload. When The Finger lands (v0.2), the minimized icon is
    // the colorbearer.
    const PALETTE = ["#ffd700", "#4fc3f7", "#ff6ec7", "#7cfc00",
                     "#ff9f43", "#b39ddb", "#00e5cf", "#ff6b57"];

    const hasChrome = typeof chrome !== "undefined" && chrome.storage && chrome.runtime;

    // ── Shadow-DOM root (page CSS cannot touch us; we cannot leak) ──────────
    const host = document.createElement("div");
    host.id = "pocket-sand-root";
    (window.__PS_HOSTS ||= new WeakSet()).add(host);
    // Absolute at the document origin: children positioned in page
    // coordinates scroll naturally with the content.
    host.style.cssText =
        "position:absolute;top:0;left:0;width:0;height:0;overflow:visible;" +
        "z-index:2147483647;";
    const root = host.attachShadow({ mode: "open" });
    document.documentElement.appendChild(host);

    const style = document.createElement("style");
    style.textContent = `
        * { box-sizing: border-box; margin: 0; padding: 0; }
        .clicker { position: absolute; width: 0; height: 0; overflow: visible;
                   font-family: monospace; }
        .dot {
            position: absolute; left: -4px; top: -4px; width: 8px; height: 8px;
            border-radius: 50%; background: #ffd700; border: 1px solid #0f0f0f;
            box-shadow: 0 0 4px rgba(0,0,0,.6); pointer-events: none;
        }
        .icon {
            position: absolute; left: -14px; top: -46px; width: 28px; height: 28px;
            border-radius: 50%; background: #0f0f0f;
            border: 2px solid var(--mtc, #ffd700);
            color: #ccc; display: flex; align-items: center; justify-content:
            center; font-size: 12px; cursor: pointer; user-select: none;
            box-shadow: 0 2px 6px rgba(0,0,0,.5);
            transition: width .25s, height .25s, left .25s, top .25s,
                        font-size .25s, opacity .25s, background .25s;
        }
        .icon.running { color: #2ed573; }
        .icon.stopped-sad { color: #ff4757; }
        /* Trust ring (v0.5.2): a fuel gauge for identity debt. It appears
           ONLY once the target has drifted from the original anchor — a
           clicker still on what you picked shows nothing, so the ring's
           presence is itself the signal. The arc empties as agreement with
           fp0 decays; at the floor the clicker stops itself. */
        .icon::after {
            content: ""; position: absolute; inset: -5px; border-radius: 50%;
            pointer-events: none; opacity: 0; transition: opacity .25s;
            background: conic-gradient(var(--mtc, #ffd700)
                calc(var(--mt-trust, 1) * 360deg), transparent 0);
            -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 3px));
                    mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 3px));
        }
        .icon.debt::after { opacity: .95; }
        /* Gated (v0.3): running but waiting on the sensor. Amber, not
           green — the truth is "armed and watching", not "clicking".
           The eye does not tap: no hover tap animation while gated. */
        .icon.gated { color: #ffa502; }
        /* The mini dot is the clicker's own colour, which is how you tell two
           clickers apart — but font-size:0 hides the glyph, so a gated dot
           dropped the one distinction that matters more: waiting vs working.
           At full size .icon.gated already overrides the per-clicker colour
           for exactly this reason; the dot now agrees with it. Found while
           writing the field test's icon legend and discovering the legend
           would have been false (2026-08-21). */
        .icon.gated.mini { background: #ffa502; }
        .icon.gated.mini:hover { animation: none; }
        /* The Finger (v0.2): tap animation is state, not spectacle —
           three taps on start, an unhurried loop on hover. Deliberately
           NOT tied to click rate: a 30ms interval would strobe. */
        @keyframes mt-tap {
            0%, 100% { transform: translateY(0); }
            50%      { transform: translateY(3px) scale(.92); }
        }
        .icon.tapping { animation: mt-tap .3s ease-in-out 3; }
        /* After the taps: fade to a small static dot — the colorbearer —
           so a running clicker never becomes page noise. Bottom edge
           stays put (stem contact at -18px). */
        .icon.mini {
            width: 14px; height: 14px; left: -7px; top: -32px;
            font-size: 0; opacity: .85;
            background: var(--mtc, #ffd700);
        }
        .icon.mini:hover {
            width: 28px; height: 28px; left: -14px; top: -46px;
            font-size: 12px; opacity: 1; background: #0f0f0f;
            animation: mt-tap .5s ease-in-out infinite;
        }
        .icon:focus-visible, .sensorb:focus-visible {
            outline: none;
            box-shadow: 0 0 0 3px #ffd700, 0 2px 6px rgba(0,0,0,.8);
        }
        .stem {
            position: absolute; left: -1px; top: -18px; width: 2px; height: 18px;
            background: linear-gradient(#ffd700, transparent); pointer-events: none;
        }
        /* The sensor badge: the second node made visible — a small eye in
           the owning clicker's color, pinned to the watched element. */
        .sensorb {
            position: absolute; width: 16px; height: 16px; border-radius: 50%;
            background: #0f0f0f; border: 2px solid var(--mtc, #ffd700);
            display: flex; align-items: center; justify-content: center;
            font-size: 8px; cursor: pointer; user-select: none;
            box-shadow: 0 2px 6px rgba(0,0,0,.5);
        }
        .panel {
            position: absolute; width: min(284px, 96vw); max-height: calc(100vh - 16px); overflow: auto; color-scheme: dark; background: #191c26; color: #ccc;
            border: 1px solid #555969; border-radius: 14px; padding: 14px;
            font-family: "Segoe UI", Lato, system-ui, sans-serif; font-size: 13px;
            box-shadow: 0 4px 16px rgba(0,0,0,.6);
        }
        .panel h3 { color: #ffda65; font-size: 17px; margin-bottom: 10px; }
        .panel .frow { display: flex; justify-content: space-between;
                       align-items: center; margin-bottom: 6px; gap: 8px; }
        /* Labels may wrap; the fields beside them keep their size. With
           nowrap, "stop after (clicks, 0=∞)" plus its 70px box was wider
           than the panel, and the box hung outside it (Magnus, 2026-12-08). */
        .panel label { color: #c5cada; min-width: 0; line-height: 1.3; }
        .panel .frow > input, .panel .frow > select { flex: none; }
        .panel input[type=checkbox] { width: auto; accent-color: #ffda65; }
        .panel select {
            background: #101219; border: 1px solid #555969; border-radius: 7px;
            color: #ccc; font-family: "Segoe UI", Lato, system-ui, sans-serif; font-size: 13px; padding: 2px 4px;
        }
        .panel input {
            width: 70px; background: #101219; border: 1px solid #555969;
            border-radius: 7px; color: #ccc; font-family: "Segoe UI", Lato, system-ui, sans-serif;
            font-size: 13px; padding: 2px 6px; outline: none; text-align: right;
        }
        /* The navigation warning. Amber, not red: it is not an error, it is
           the tool telling you what the thing you picked actually does. */
        .panel .navwarn {
            border: 1px solid #664; border-radius: 7px; padding: 6px 7px;
            margin-bottom: 6px; color: #ffa502; line-height: 1.45;
            white-space: normal; overflow-wrap: anywhere;  /* a long URL has no spaces to wrap at */
        }
        .panel .navwarn .navopt {
            display: flex; align-items: center; gap: 5px; margin-top: 5px;
            color: #aa8; white-space: normal;
        }
        .panel .navwarn input { width: auto; accent-color: #ffa502; }
        /* What this clicker is aimed at, and by which of the two rules.
           The panel never said, and the two modes answer "is my target
           reachable?" differently — element mode refuses a covered target
           (F7), point mode clicks whatever now sits at the coordinate,
           because that is what a hand at that coordinate would hit. Same
           picture on screen, opposite behaviour, and nothing on the panel
           distinguished them. Found in the field 2026-08-21 (card 02). */
        .panel .anchor { color: #b4b4bc; margin: -4px 0 8px; line-height: 1.4;
                         word-break: break-word; }
        .panel .anchor b { color: #fff; font-weight: 400; }
        /* The aim switch ("bind to what is under it" / "click the spot
           instead"). It had no colour of its own, so it fell back to the
           browser's default black button text on the dark panel (Magnus,
           2026-12-08). */
        .panel .p-aim { display: block; width: 100%; text-align: center; color: #ffda65;
                        border-color: #ffda65; padding: 4px 8px; line-height: 1.3; }
        .panel .status { color: #b3b8ca; font-style: italic; margin: 6px 0;
                         min-height: 14px; }
        .panel .status.bad { color: #ff9995; }
        /* A draft. The line has its room at all times, so nothing moves. */
        .panel .unsaved { color: #ffda65; font-weight: 700; line-height: 16px;
                          height: 16px; pointer-events: none; }
        .panel .frow[data-unsaved] { position: relative; }
        .panel .frow[data-unsaved]::before {
            content: "✎"; position: absolute; left: -13px; color: #ffda65; pointer-events: none;
        }
        .panel .frow[data-unsaved] > input { border: 1px dashed #ffda65; }
        .panel .sread { color: #94ccff; font-style: italic; margin: 4px 0; }
        .panel .p-spick {
            cursor: pointer; font-family: "Segoe UI", Lato, system-ui, sans-serif; font-size: 13px;
            padding: 2px 8px; border-radius: 7px; background: none;
            color: #94ccff; border: 1px solid #94ccff;
        }
        .panel .btns { display: flex; gap: 6px; margin-top: 8px; }
        .panel button {
            flex: 1; cursor: pointer; font-family: "Segoe UI", Lato, system-ui, sans-serif; font-size: 13px;
            font-weight: 700; padding: 7px 0; border-radius: 7px;
            background: none; border: 1px solid;
        }
        .panel .b-start  { color: #15171f; background: #ffda65; border-color: #ffda65; }
        .panel .b-stop   { color: #15171f; background: #ff9995; border-color: #ff9995; }
        .panel .b-remove { color: #ff9995; border-color: #ff9995; }
        .panel .b-close  { color: #b3b8ca;    border-color: #606679;    }
        .panel button:hover { filter: brightness(1.2); }
        .panel :focus-visible { outline: 2px solid #ffda65; outline-offset: 2px; }
        .panel .frow { flex-wrap: wrap; }
        .panel .frow label { flex: 1 0 60px; }
        .hibox {
            position: absolute; pointer-events: none;
            border: 2px solid #ffd700; background: rgba(255,215,0,.12);
            border-radius: 2px; display: none;
        }
        /* The pick card (v0.5.18): what the clicker WILL be, said while you
           are still choosing. Never interactive — it must not steal the
           hover it describes. */
        .pickcard {
            position: fixed; pointer-events: none; display: none;
            max-width: 340px; background: #0f0f0f; color: #cfcfd6;
            border: 1px solid #ffd700; border-radius: 6px; padding: 7px 10px;
            font-family: monospace; font-size: 12px; line-height: 1.45;
            box-shadow: 0 2px 10px rgba(0,0,0,.5); z-index: 2;
        }
        .pickcard .h { display: flex; gap: 10px; align-items: baseline; }
        .pickcard .h b { color: #fff; font-weight: 700; overflow: hidden;
                         text-overflow: ellipsis; white-space: nowrap; }
        .pickcard .sel { margin-left: auto; color: #7a7a86; white-space: nowrap; }
        .pickcard .l { padding-left: 1.6em; overflow-wrap: anywhere; }
        .pickcard .warn { color: #ffa502; }
        .pickcard .ok { color: #2ed573; }
        .pickcard .foot { color: #55555f; font-size: 11px; margin-top: 3px; padding-left: 1.6em; }
        .pickhint {
            position: fixed; top: 12px; left: 50%; transform: translateX(-50%);
            background: #0f0f0f; color: #ffd700; border: 1px solid #ffd700;
            border-radius: 6px; padding: 6px 14px; font-family: monospace;
            font-size: 12px; display: none; box-shadow: 0 2px 10px rgba(0,0,0,.5);
        }
        /* Storage / restore notice: surfaces skipped clickers and unsaved
           edits directly on the page, with explicit recovery actions. */
        .notes {
            position: fixed; right: 12px; bottom: 12px; display: flex;
            flex-direction: column; align-items: flex-end; gap: 8px;
        }
        .storenote {
            max-width: min(380px, 94vw);
            display: none; background: #191c26; color: #f6f6fa;
            border: 1px solid #555969; border-left: 4px solid #ffa502;
            border-radius: 10px; padding: 9px 12px;
            font: 12px/1.45 "Segoe UI", system-ui, sans-serif;
            box-shadow: 0 4px 16px rgba(0,0,0,.55);
        }
        .storenote.err { border-left-color: #ff4757; }
        .storenote .sn-msg { overflow-wrap: anywhere; }
        .storenote .sn-acts { display: flex; gap: 6px; margin-top: 7px; flex-wrap: wrap; }
        .storenote button {
            cursor: pointer; font: 600 12px "Segoe UI", system-ui, sans-serif;
            padding: 3px 9px; border-radius: 6px; background: #292d3b;
            color: #f6f6fa; border: 1px solid #555969;
        }
        .storenote .sn-retry, .storenote .jn-here { background: #ffda65; color: #15171f; border-color: #ffda65; }
        .storenote .sn-discard, .storenote .sn-reset { color: #ff9995; border-color: #ff9995; background: none; }
        .storenote .sn-hide { margin-left: auto; color: #b3b8ca; background: none; }
    `;
    root.appendChild(style);

    // Faint golden outline on EVERYTHING while picking. Outline, not border:
    // zero layout cost, one stylesheet, instantly reversible.
    const pickStyle = document.createElement("style");
    pickStyle.textContent =
        // The crosshair goes on the page, not on every element (0.5.20). On
        // every element it hid the cursor:pointer that tells a control from
        // its surroundings, and reading that cursor then meant lifting the
        // crosshair — a restyle of the whole page per hovered node, 13ms
        // median and 141ms worst on the real Cookie Clicker, enough to make
        // pick mode look like it had crashed (Magnus, 2026-09-24). Now a
        // control shows its own hand while you pick, which is information,
        // and the snap reads it for free.
        "html.mt-picking, html.mt-picking body { cursor: crosshair !important; }\n" +
        "html.mt-picking body * { outline: 1px solid rgba(255,215,0,.35) !important; }";

    const hibox = document.createElement("div");
    hibox.className = "hibox";
    root.appendChild(hibox);

    const pickCard = document.createElement("div");
    pickCard.className = "pickcard";
    root.appendChild(pickCard);

    const pickHint = document.createElement("div");
    pickHint.className = "pickhint";
    pickHint.textContent = "🖱 pick an element to auto-click — Alt: the exact element · Esc to cancel";
    root.appendChild(pickHint);

    const storeNote = document.createElement("div");
    storeNote.className = "storenote";
    storeNote.setAttribute("role", "status");
    storeNote.innerHTML =
        '<div class="sn-msg"></div>' +
        '<div class="sn-acts">' +
        '<button type="button" class="sn-retry">Retry</button>' +
        '<button type="button" class="sn-discard">Remove saved</button>' +
        '<button type="button" class="sn-reset">Clear saved data</button>' +
        '<button type="button" class="sn-hide" aria-label="Hide notice">×</button>' +
        '</div>';
    // Bug Jar's pause (see jarPointing) has a notice of its own, so that the
    // two can be on screen together. It has no way to be hidden: while it is
    // up, clickers are waiting, and it is what says so.
    const jarNote = document.createElement("div");
    jarNote.className = "storenote jarnote";
    jarNote.setAttribute("role", "status");
    jarNote.innerHTML = "All clickers paused for Bug Jar. Click " +
        '<button type="button" class="jn-here">here</button> to restart clickers.';
    const notes = document.createElement("div");
    notes.className = "notes";
    notes.append(storeNote, jarNote);
    root.appendChild(notes);
    jarNote.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); });
    jarNote.querySelector(".jn-here").addEventListener("click", (e) => {
        if (!e.isTrusted) return;            // see anyPaused
        restartPaused();
        // The clickers in the page's other frames were paused with ours.
        if (hasChrome) chrome.runtime.sendMessage({ type: "report-restart" }).catch(() => {});
    });
    storeNote.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); });
    storeNote.querySelector(".sn-retry").addEventListener("click", () => { retryStorage(); });
    storeNote.querySelector(".sn-discard").addEventListener("click", (e) => {
        // A double-click's second click can land on the button after it came back for another clicker.
        if (e.detail > 1) return;
        if (!skipped.some(s => s.stored) || storeState !== "ready") return;
        // Only what is known to be in storage: an unsaved one exists nowhere else.
        const drop = skipped.filter(s => s.stored);
        queueRemoveRaw(drop);
        skipped = skipped.filter(s => !s.stored);
        syncNotice();
        save();
    });
    storeNote.querySelector(".sn-reset").addEventListener("click", () => {
        if (storeState !== "corrupt") return;
        pendingOps.push({ op: "removePage", onlyIfCorrupt: true });
        storeState = "ready";
        storeErr = null;
        editGen++;
        unsaved = true;
        saveNow();
        syncNotice();
    });
    storeNote.querySelector(".sn-hide").addEventListener("click", () => {
        noticeHidden = true;
        storeNote.style.display = "none";
    });

    // ── State ───────────────────────────────────────────────────────────────
    const clickers = new Map();     // id → clicker
    let nextId = 1;
    let lastCtx = null; // last right-click, page coords (null until seen in this document)
    let picking = false;

    // ── Orphans (v0.5.19) ───────────────────────────────────────────────────
    // Reloading or removing the extension does not unload this script from
    // pages already open. It stays, cut off: its clickers kept CLICKING, and
    // nothing could reach them — the popup's STOP ALL talks to a script that
    // no longer exists — while every save threw "Extension context
    // invalidated" (Magnus, 2026-09-24: errors on Load unpacked, clickers
    // cleared by hand one by one; reproduced over CDP, 15 → 17 clicks after
    // the reload). A clicker nobody can stop is the one failure this tool
    // exists to never have.
    //
    // So an orphan retires itself: timers stop, widgets go, and the world is
    // released so a fresh copy can load. Three ways it finds out:
    //  - every tick and every click asks, so a running orphan stops within
    //    one interval whatever else happens;
    //  - every touch of its UI asks, so nothing stale can be operated;
    //  - a held port (Magnus: "forcing connector purges?"), opened only once
    //    there are clickers. Its drop means "the extension is gone" OR "the
    //    worker went idle" — MV3 workers nap — so a drop only retires when
    //    the extension id is gone too, and is otherwise just forgotten.
    let retired = false, lifePort = null;
    function alive() {
        if (!hasChrome) return true;
        try { return !!chrome.runtime.id; } catch (_) { return false; }
    }
    function retire() {
        if (retired) return;
        retired = true;
        for (const c of clickers.values()) {
            c.running = false;
            clearTimeout(c.timer); c.timer = null;
            if (c.graceTimer) { clearInterval(c.graceTimer); c.graceTimer = null; }
        }
        clickers.clear();
        pendingByRoute.clear();
        clearTimeout(saveTimer); clearTimeout(badgeTimer);
        if (picking) exitPickMode();
        host.remove();
        pickStyle.remove();
        window.__MT_LOADED = false;     // a fresh copy may load in this world
    }
    function stillHere() {
        if (retired) return false;
        if (alive()) return true;
        retire();
        return false;
    }
    function holdLife() {
        if (lifePort || !hasChrome || retired || !chrome.runtime.connect) return;
        try {
            lifePort = chrome.runtime.connect({ name: "mt-life" });
            lifePort.onDisconnect.addListener(() => {
                void chrome.runtime.lastError;
                lifePort = null;
                if (!alive()) retire();
                else if (muteSent) { holdLife(); sayMute(); }   // the worker napped, or took this for a goodbye
            });
        } catch (_) { stillHere(); }
    }
    // The new copy's delivery asks the old one first (background deliver()).
    window.__MT_SWEEP = () => { stillHere(); return retired; };

    const noteCtx = (e) => {
        if (!stillHere()) return;
        if (e.target === host) return;
        lastCtx = { x: e.pageX, y: e.pageY };
    };
    document.addEventListener("contextmenu", noteCtx, true);
    // Unlock (Pocket Sand 0.7.0) stops page right-clicks before they reach the
    // document, so it hands each one here instead.
    window.__MT_CTX_FEED = noteCtx;

    // ── Element fingerprinting & re-finding (self-healing, v0.5) ────────────
    // Doctrine ported from the YT-Tuner self-healing module:
    //  - corrections are COMMITTED: when the stored selector dies and a
    //    successor is proven, the fingerprint is rewritten and persisted —
    //    the next session starts healed instead of re-deriving (or
    //    failing) the same drift;
    //  - the original anchor survives as fp0 — corrections overlay the
    //    baseline, they never destroy it; if the page A/B-flips back, the
    //    baseline is tried and the live fingerprint reverts;
    //  - rebinding demands INDEPENDENT AGREEMENT: score ≥ 2 across the
    //    id / link-path / text (unique text is decisive) / classes / position
    //    facets, no ties. First-match text search alone could grab the
    //    wrong twin — no rebinding on a guess.
    //
    // A standing caveat on the last two facets, written down 2026-08-16 after
    // reading a Facebook X-ray: classes and position are the WEAK facets, and
    // on a compiled DOM they are not merely weak but non-identifying. Atomic
    // CSS (StyleX, Emotion, CSS Modules) makes a class a style property shared
    // by thousands of elements; an infinite feed makes a position a slot that
    // gets refilled. Both then read as agreement while carrying no identity,
    // and 1 + 1 reaches the threshold. The tie check is what stands between
    // that and a silent retarget, and it holds only while more than one
    // candidate is nearby. This is why the link-path facet was added: it puts
    // a real identifier back on pages that otherwise offer none.
    // Ids nobody wrote. A framework mints these per render: React useId,
    // Ember's counter, UUIDs, numbered mount points. After a re-render the
    // same id can sit on a DIFFERENT element, so trusting one as a name is a
    // silent retarget (found 2026-09-23, test/generated-id-harness.html: a
    // picked "Save" clicked "Delete" once React handed its :r3: to the next
    // button). Shapes carried over from the Inspector, which knew them first,
    // as step 1 of its retirement (ROADMAP). Unlike classes (see F6 below),
    // shape IS the right instrument here: an id is always unique in the
    // document, so counting can't tell a declared name from a minted one.
    const GENERATED_ID = [
        /^:r[0-9a-z]+:?$/i,                     // React useId
        /^ember\d+$/i,                          // Ember
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i, // a UUID
        /_\d+_\d+/,                             // a numbered mount point
        /^[0-9a-f]{12,}$/i,                     // a long hex hash
        /\d{5,}/,                               // a counter or timestamp
    ];
    function authorId(id) {
        return id && !GENERATED_ID.some(re => re.test(id)) ? id : null;
    }

    // The nearest minted id at or above el, below the first author id (the
    // path is rooted there, so nothing above it matters). cssPath skips it,
    // but it is not thrown away: it is the fingerprint's reload tripwire. A
    // mount id that changed means a new render, and across a render a
    // structural path that still resolves proves only that SOMETHING sits in
    // that slot. Before 2026-09-23 the path itself died with the mount id and
    // forced the strict heal rules (F6) by accident; this keeps that on purpose.
    function mintedAnchor(el) {
        for (let n = el; n && n.nodeType === 1 && n !== document.body; n = n.parentElement) {
            if (!n.id) continue;
            if (authorId(n.id)) return null;
            return n.id;
        }
        return null;
    }
    function tripped(fp, el) {
        if (!fp.gen || !el) return false;
        const root = el.getRootNode ? el.getRootNode() : document;
        const g = root && typeof root.getElementById === "function"
            ? root.getElementById(fp.gen) : null;
        return !g || !g.contains(el);
    }

    function cssPath(el) {
        const parts = [];
        let node = el;
        while (node && node.nodeType === 1 && node !== document.body) {
            let part = node.tagName.toLowerCase();
            if (authorId(node.id)) { parts.unshift(part + "#" + CSS.escape(node.id)); break; }
            const parent = node.parentElement
                || (node.parentNode && node.parentNode.nodeType === 11 ? node.parentNode : null);
            if (parent) {
                const same = [...parent.children].filter(c => c.tagName === node.tagName);
                if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
            }
            parts.unshift(part);
            node = node.parentElement;
        }
        return parts.join(" > ");
    }

    // The shadow roots an element sits inside, outermost first, each named by
    // its host's path within the tree that holds it. cssPath stops at a root's
    // edge, so without this an element behind a shadow root had a path that
    // resolved in no tree we searched, and a rebuilt control there could never
    // be found again (museum exhibit 03, 2026-09-24). null in the document.
    function hostsOf(el) {
        const hosts = [];
        let root = el.getRootNode();
        while (root instanceof ShadowRoot) {
            hosts.unshift(cssPath(root.host));
            root = root.host.getRootNode();
        }
        return hosts.length ? hosts : null;
    }
    // The tree to search for fp: the document, or the open root its hosts
    // lead to. null when the way in is gone or closed, and then nothing is
    // found, which is the truth: the room is shut, not empty.
    function scopeOf(fp) {
        let root = document;
        for (const css of fp.hosts || []) {
            let host = null;
            try { host = root.querySelector(css); } catch (_) { /* stale path */ }
            if (!host || !host.shadowRoot) return null;
            root = host.shadowRoot;
        }
        return root;
    }

    // An explicitly stable token: something the page author wrote down as
    // this element's name. Not text, not classes, not position — those are
    // state, and state changing is not identity changing.
    function tokenOf(el) {
        return authorId(el.id) || el.getAttribute("data-testid") || null;
    }
    function tokenOfFp(fp) { return authorId(fp.id) || fp.tid || null; }

    // The link this element sits inside, reduced to origin + path (v0.5.3).
    //
    // Why this facet exists: on an app that compiles its DOM there is often
    // NOTHING else. Facebook gives a clicked name no id, no data-testid, a
    // css path 53 levels deep rooted on a per-load mount id, and classes that
    // are StyleX atoms — one CSS property each, shared by thousands of
    // unrelated elements, so stable and completely non-identifying. What it
    // does give is the profile path in the href, and that survives everything,
    // because a URL is the one part of the page the site does not control
    // unilaterally: it is a contract with the open web.
    //
    // The query string is dropped on purpose. Facebook hangs __cft__ and
    // __tn__ blobs off every feed link and they are regenerated per render;
    // keeping them would make the facet never match. Same for utm_* and click
    // ids anywhere else. The path is the identity; the query is the occasion.
    function hrefPathOf(el) {
        const a = el && el.closest ? el.closest("a[href]") : null;
        if (!a) return null;
        try {
            const u = new URL(a.href);
            if (!/^https?:$/.test(u.protocol)) return null;   // mailto:, blob: — not identity
            return u.origin + u.pathname.replace(/\/+$/, "");
        } catch (_) { return null; }
    }

    // ── Navigation intent (v0.5.8) ──────────────────────────────────────────
    // Magnus, 2026-08-21, after the exit-loop trap: warn at PICK time about an
    // element whose click takes the page away, and treat it differently when
    // it does. The trap detector added in 0.5.6 is the cure — it catches a
    // loop after it has sprung once. This is the prevention, and the two are
    // complementary rather than redundant: this one reads the DOM and is
    // therefore certain but partial; that one reads behaviour and is therefore
    // total but retrospective.
    //
    // What is NOT detectable here, and why the runtime detector stays: a plain
    // <div onclick="location.href=…">, an SPA router bound to a listener, any
    // handler at all. There is no way to ask an element what its listeners do.
    // So this is a warning system that catches the common shapes, never a
    // guarantee, and it must not be described as one anywhere in the UI.
    //
    // `guard` is the question that actually matters, and it is not "does this
    // navigate" but "is REPEATING this click destructive". A same-document
    // fragment jump navigates and is harmless at 10Hz. A mailto: opens a mail
    // composer and is catastrophic at 10Hz without navigating anywhere at all.
    // Only the host and the path are kept. The address is there for one sentence
    // in the panel, and it is saved with the clicker: see plain-address.js.
    const plain = globalThis.PocketSandPlain, plainAddress = plain.address;

    function navIntent(el) {
        if (!el || !el.closest) return null;

        const a = el.closest("a[href]");
        if (a) {
            const raw = a.getAttribute("href") || "";
            // Runs script, goes nowhere. `download` saves the target instead
            // of visiting it, so the document survives.
            if (/^javascript:/i.test(raw)) return null;
            if (a.hasAttribute("download")) return null;
            const target = (a.getAttribute("target") || "").toLowerCase();
            // Fragment-only, decided from the RAW attribute and decided
            // FIRST. Resolving it and comparing URLs looks tidier and is
            // wrong twice: the scheme gate below claims it on file:// and
            // about: pages, and href="#" resolves to a URL indistinguishable
            // from href="" — which is a RELOAD, and does leave. The attribute
            // still knows the difference; the resolved URL has forgotten it.
            if (raw.startsWith("#") && (!target || target === "_self"))
                return { kind: "anchor", to: "", guard: false };
            let u;
            try { u = new URL(a.href, location.href); } catch (_) { return null; }
            if (!/^https?:$/.test(u.protocol))
                return { kind: "handler", to: u.protocol.replace(":", ""), guard: true };
            if (target && target !== "_self")
                return { kind: "newtab", to: plainAddress(u.href), guard: true };
            return { kind: "link", to: plainAddress(u.href), guard: true };
        }

        // A <button> with NO type attribute inside a form is a SUBMIT button.
        // That default is the one everyone forgets, and it navigates.
        const ctl = el.closest("button, input");
        const form = ctl && ctl.form;      // its own, also when form="id" ties it to one elsewhere
        if (ctl && form) {
            const t = (ctl.getAttribute("type") || "").toLowerCase();
            const submits = (ctl.tagName === "BUTTON" && (t === "submit" || t === ""))
                         || (ctl.tagName === "INPUT" && (t === "submit" || t === "image"));
            if (submits) {
                const ft = (form.getAttribute("target") || "").toLowerCase();
                let to = location.href;
                try {
                    to = new URL(form.getAttribute("action") || location.href,
                                 location.href).href;
                } catch (_) { /* keep the current URL as the honest default */ }
                return { kind: ft && ft !== "_self" ? "newtab" : "submit", to: plainAddress(to), guard: true };
            }
        }
        return null;
    }

    // Said the way it will be read, not the way it is stored.
    function navSentence(n) {
        if (!n) return "";
        if (n.kind === "anchor") return "jumps to another place on this page";
        if (n.kind === "handler") return `hands off to your ${n.to}: handler`;
        if (n.kind === "newtab")  return `opens ${n.to} in a new tab`;
        if (n.kind === "submit")  return `submits this form to ${n.to}`;
        return `navigates to ${n.to}`;
    }

    // ── Aim: what a dropped pin binds to (v0.5.16) ──────────────────────────
    // Until 0.5.16 "Place Clicker-Icon" always meant a page coordinate, and
    // a page coordinate is wrong the moment the window is resized: the game
    // moves, the pin does not (Magnus, Cookie Clicker, 2026-09-24). His rule:
    // if what you are placing it on is an element, anchor to the element; if
    // not, to the location. Every point is on SOME element, so the working
    // question is whether that element names anything. Three answers:
    //
    //   a control  → an element clicker, with everything that carries: it is
    //                re-found, it knows its row, it refuses strangers;
    //   a surface  → still a point, but pinned to the surface under it, so a
    //                canvas that is rescaled or moved keeps the pin on the
    //                same spot of the game;
    //   the page   → the plain coordinate it always was.
    //
    // Never silently: the panel says which it chose and offers the other.
    const CONTROL_SEL = "a[href], button, input, select, textarea, label, summary, " +
        "[role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], " +
        "[role=switch], [role=option], [onclick]";
    // These scale their content with their box, so a spot on them is a
    // FRACTION of the box. A layout box does not — text flows from its top
    // left — so a spot on one is an offset in pixels from that corner.
    const MEDIA = /^(CANVAS|VIDEO|IFRAME|SVG|IMG|EMBED|OBJECT)$/;

    // A "control" a quarter of the viewport in area is a region with a
    // handler, and binding to it says nothing a pin on it would not.
    function tooBig(el) {
        const r = el.getBoundingClientRect();
        return r.width < 1 || r.height < 1 || r.width * r.height > innerWidth * innerHeight / 4;
    }
    function controlAt(el) {
        if (!el || !el.closest || el === document.body || el === document.documentElement) return null;
        // 1. Declared controls: a tag or role that says "I am clickable".
        const ctl = el.closest(CONTROL_SEL);
        if (ctl && ctl !== document.body && !tooBig(ctl)) return ctl;
        // 2. Undeclared ones, which is most of an idle game: a <div> with a
        //    listener. There is no asking an element for its listeners, but
        //    the author who made it clickable nearly always gave it
        //    cursor:pointer, and cursor is INHERITED — so the element that
        //    set it is the top of the run, and that is the control.
        let n = el, top = null;
        while (n && n.nodeType === 1 && n !== document.body &&
               getComputedStyle(n).cursor === "pointer") { top = n; n = n.parentElement; }
        if (top && !tooBig(top)) return top;
        // Deliberately NOT: "something the author named". A first cut took an
        // id nearby as a control, and the harness showed the cost at once — a
        // canvas#game became an element clicker, and element clickers click
        // the CENTRE, so a pin dropped a quarter of the way across the game
        // clicked the middle of it. A name says an element can be found
        // again, not that it can be clicked. Named surfaces are still pinned
        // to, and still followed, just as surfaces.
        return null;
    }
    // The smallest box around the spot that is not the control itself: the
    // nearest media element if there is one, else the nearest box big enough
    // to aim inside. body and html are the page, not a surface.
    function surfaceAt(el) {
        const ctl = controlAt(el);
        const from = ctl ? ctl.parentElement : el;
        const page = n => !n || n.nodeType !== 1 || n === document.body || n === document.documentElement;
        for (let n = from; !page(n); n = n.parentElement)
            if (MEDIA.test(n.tagName.toUpperCase())) return n;
        for (let n = from; !page(n); n = n.parentElement) {
            const r = n.getBoundingClientRect();
            if (r.width >= 40 && r.height >= 40) return n;
        }
        return null;
    }
    function relOf(el, px, py) {
        const r = el.getBoundingClientRect();
        const x0 = r.left + window.scrollX, y0 = r.top + window.scrollY;
        if (MEDIA.test(el.tagName.toUpperCase()) && r.width && r.height)
            return { fx: (px - x0) / r.width, fy: (py - y0) / r.height };
        return { dx: px - x0, dy: py - y0 };
    }
    function absOf(el, rel) {
        const r = el.getBoundingClientRect();
        const x0 = r.left + window.scrollX, y0 = r.top + window.scrollY;
        return rel.fx != null
            ? { x: x0 + rel.fx * r.width, y: y0 + rel.fy * r.height }
            : { x: x0 + rel.dx, y: y0 + rel.dy };
    }
    // prefer "thing" (the default) or "spot" (the panel's switch).
    function aimAt(x, y, prefer) {
        const hit = resolvePointTarget({ x, y });
        const el = hit && hit.el;
        if (el && prefer !== "spot") {
            const ctl = controlAt(el);
            if (ctl) return { mode: "element", el: ctl, fp: fingerprint(ctl),
                              rel: relOf(ctl, x, y), nav: navIntent(ctl) };
        }
        const nav = el ? navIntent(el) : null;
        const sf = el && surfaceAt(el);
        if (sf) return { mode: "point", pinEl: sf, pin: fingerprint(sf), rel: relOf(sf, x, y), nav };
        return { mode: "point", nav };
    }
    // What the icon (and, for a pinned point, the click) is carried by.
    function carrier(c) {
        if (c.mode === "element") {
            if (c.el && c.el.isConnected) return c.el;
            // A paused clicker has not resolved its element yet — every one
            // restored after a reload is paused — and until 0.5.19 its icon
            // therefore never moved: a resize left it at its old page
            // coordinates, and shrinking the window pushed the store-column
            // ones off-screen, where they looked despawned (Magnus,
            // 2026-09-24; reproduced on the real game). Look it up for
            // POSITION only: nothing is committed, no heal is counted, and
            // the click path still re-proves it (reanchor) before acting.
            // The acts-on veto applies here too — an icon must not walk
            // over to a row it would refuse to click.
            //
            // And only a CONFIRMED lookup counts (0.5.20): the stored path
            // still resolves to it, or its own name does. A heal is a guess,
            // and guesses by old, weak fingerprints put several restored
            // icons on the same element, stacked at the left of the page
            // (Magnus, 2026-09-24). A guessed icon moves nothing; it waits
            // for the click path, which proves or refuses properly.
            return c.fp ? confirmedEl(c.fp) : null;
        }
        if (!c.pin) return null;
        if (!c.pinEl || !c.pinEl.isConnected) c.pinEl = confirmedEl(c.pin);
        return c.pinEl;
    }
    function confirmedEl(fp) {
        const r = refindScored(fp);
        return r.el && !r.healed && ctxVerdict(fp, r.el) >= 0 &&
               nameVerdict(fp, r.el) >= 0 ? r.el : null;
    }
    // Move the pin with what carries it. Cheap when nothing moved.
    function follow(c) {
        const k = c.rel && carrier(c);
        if (!k) return;
        const p = absOf(k, c.rel);
        if (Math.abs(p.x - c.x) < 0.5 && Math.abs(p.y - c.y) < 0.5) return;
        c.x = p.x; c.y = p.y;
        if (c.widget) { c.widget.style.left = c.x + "px"; c.widget.style.top = c.y + "px"; }
    }
    // Apply an aim to a clicker, replacing what it was aimed at. Identity
    // history belongs to the old target, so it goes with it.
    function applyAim(c, a) {
        c.mode = a.mode;
        c.fp = a.fp || null;
        c.fp0 = a.fp ? JSON.parse(JSON.stringify(a.fp)) : null;
        c.el = a.el || null;
        c.pin = a.pin || null; c.pinEl = a.pinEl || null;
        c.rel = a.rel || null;
        c.nav = a.nav || null; c.navGuard = !!(a.nav && a.nav.guard);
        c.heals = 0; c.trust = null; c.ring = null; c.ringFull = null;
        setBaseline(c, c.el);
    }
    // Plain words for the surface a pin sits on.
    function describeSurface(c) {
        const f = c.pin || {};
        const name = f.id ? `#${f.id}` : f.text ? `"${f.text}"` : "";
        const tag = (f.tag || "box").toLowerCase();
        const where = c.rel && c.rel.fx != null
            ? `${Math.round(c.rel.fx * 100)}% across, ${Math.round(c.rel.fy * 100)}% down`
            : c.rel ? `${Math.round(c.rel.dx)}px in, ${Math.round(c.rel.dy)}px down` : "";
        return `${where} the ${tag}${name ? " " + name : ""}`;
    }

    // ── What a control acts on (M1–M3, v0.5.15) ─────────────────────────────
    // Every other facet describes the control's FACE: its id, its words, its
    // classes, its link, its seat. None of them notices when the face stays
    // and the thing behind it changes, and the museum found three ways that
    // happens: a virtual list repaints Alpha's row as Delta around the same
    // button (M1), a route change renders another post's identical Reply
    // (M2), and the one remaining Delete after its twin's row is removed is
    // "unique" only by subtraction (M3). In all three the user did not pick a
    // Delete button. They picked Alpha's.
    //
    // The item is the nearest ancestor that says something the control does
    // not. What it says is read from its TITLE SLOT: the first letter-bearing
    // text outside the control and outside any other control. First, not
    // all, because rows mix a name with state ("Carrots · Harvest ready!"),
    // and state changing is not the item changing; name-first is the common
    // layout. Digits are dropped, because on an idle game the row IS its
    // counts, and a clicker that stopped every time "owned: 5" became 6 would
    // be worse than none. That costs one thing, said plainly: rows named only
    // by a number ("Invoice 1041" / "Invoice 1042") look alike to this facet.
    //
    // Found too far up, it is a page region rather than an item, and a region
    // says nothing about which item — so a large ancestor yields no context,
    // and no context is neutral: the facet then neither helps nor vetoes.
    //
    // A title is never the text of a PEER. When the control is a link, other
    // links' words are other controls, not its item's name: without this, a
    // row of bare links climbs to the list and names every link after
    // whichever sits first in it (the identity harness's property test found
    // that on the second run — every lineage agreed with the original about
    // an "item" that was the whole arena, and trust stopped decaying).
    const CTX_LEVELS = 5, CTX_REGION_CHARS = 600;
    const NUMBER_WORDS = new RegExp("\\d[\\d.,\\s]*(?:" + [
        "thousand", "million", "billion", "trillion", "quadrillion", "quintillion",
        "sextillion", "septillion", "octillion", "nonillion", "decillion",
        "undecillion", "duodecillion", "tredecillion", "quattuordecillion",
        "quindecillion", "sexdecillion", "septendecillion", "octodecillion",
        "novemdecillion", "vigintillion",
        "k", "m", "b", "t", "qa", "qi", "sx", "sp", "oc", "no", "dc", "mn", "bn", "tn"
    ].join("|") + ")(?![\\p{L}])", "giu");
    const CTX_SKIP = "button, select, textarea, option, script, style, [role=button]";
    // What an element says, as one string per meaning: "Café" typed
    // precomposed and "Cafe" + U+0301 are one label in two spellings
    // (canonical equivalence). Look-alikes from other scripts stay distinct;
    // no normalisation form joins them, and none should.
    const words = (s) => String(s).normalize("NFC");
    const wordsOf = (el) => words((el.textContent || "").trim()).slice(0, 60);

    // A direct aria-label says which action a control claims to be. It is
    // not proof the page will honour that claim, and it never earns a re-find
    // on its own. But "Preview invoice" changing to "Send invoice" vetoes
    // even a unique visible "Continue" (Museum 13). Follow only the DIRECT
    // attribute here: aria-labelledby can point at a live counter (Cookie
    // Clicker's big cookie), and freezing its words would stop a good clicker
    // as the count changes. Keep the full claim, not a shared prefix.
    function ariaLabelOf(el) {
        const label = el.getAttribute("aria-label");
        return label && label.trim() ? words(label.trim().replace(/\s+/g, " ")) : null;
    }
    function nameVerdict(fp, el) {
        const now = ariaLabelOf(el);
        // An old stored fingerprint has no evidence about a direct label.
        // If the current button has one, require a fresh pick instead of
        // blessing a possible Send as the old Preview. Unlabelled controls
        // keep working; new fingerprints record null explicitly.
        if (!Object.prototype.hasOwnProperty.call(fp, "ariaLabel"))
            return now ? -1 : 0;
        const was = fp.ariaLabel ? words(fp.ariaLabel) : null;
        return was === now ? (was ? 1 : 0) : -1;
    }
    function needsNameRepick(fp) {
        if (!fp || Object.prototype.hasOwnProperty.call(fp, "ariaLabel")) return false;
        try {
            const root = scopeOf(fp);
            const slot = root && root.querySelector(fp.css);
            return !!slot && slot.tagName === fp.tag && !!ariaLabelOf(slot);
        } catch (_) { return false; }
    }

    function contextOf(el) {
        if (!el || !el.parentElement) return null;
        const peers = /^(A|INPUT)$/.test(el.tagName)
            ? CTX_SKIP + ", " + el.tagName.toLowerCase() : CTX_SKIP;
        let a = el.parentElement;
        for (let i = 0; i < CTX_LEVELS && a && a !== document.body &&
                        a !== document.documentElement; i++, a = a.parentElement) {
            if (a === host) return null;
            const w = document.createTreeWalker(a, NodeFilter.SHOW_TEXT);
            let prev = "";
            for (let t = w.nextNode(); t; t = w.nextNode()) {
                if (el.contains(t)) continue;
                const p = t.parentElement;
                const skip = p && p.closest(peers);
                if (skip && skip !== a && a.contains(skip)) continue;
                const own = t.nodeValue.normalize("NFC").trim();
                if (!own) continue;
                // A number is often split across elements —
                // Cookie Clicker writes <span>10.000</span> million cookies —
                // so a leaf that follows a digit is read together with it.
                const raw = /\d$/.test(prev) ? prev + " " + own : own;
                prev = own;
                if (!/\p{L}/u.test(raw)) continue;
                if ((a.textContent || "").length > CTX_REGION_CHARS) return null;
                // Letters only: digits and punctuation go in the same stroke.
                // But a number is not only its digits. Cookie Clicker's big
                // cookie sits under the counter "10 million cookies", which
                // becomes "1.2 billion cookies": strip digits alone and the
                // magnitude word is left behind to change, so the cookie read
                // as a new item at every order of magnitude and the clicker
                // stopped (Magnus, 2026-09-24; reproduced on the real game).
                // A magnitude word counts as part of the number only when a
                // digit comes right before it — "Million Dollar Baby" keeps
                // its name.
                const key = raw.toLowerCase().replace(NUMBER_WORDS, " ")
                               .replace(/[^\p{L}]+/gu, " ").trim().slice(0, 60);
                // Nothing left but a number: that leaf was state, not a
                // name. Keep looking.
                if (!key) continue;
                return { key, said: raw.slice(0, 60) };
            }
        }
        return null;
    }
    // -1 disagrees, 0 cannot say, 1 agrees. Disagreement is a veto wherever
    // it is asked: no facet of the face outvotes a changed item.
    function ctxVerdict(fp, el) {
        if (!fp.ctx) return 0;
        const now = contextOf(el);
        if (!now) return 0;
        return now.key === fp.ctx ? 1 : -1;
    }

    function fingerprint(el) {
        const r = el.getBoundingClientRect();
        const ctx = contextOf(el);
        return {
            css: cssPath(el),
            hosts: hostsOf(el),
            gen: mintedAnchor(el),
            ctx: ctx ? ctx.key : null,
            ctxSaid: ctx ? ctx.said : null,
            tag: el.tagName,
            id: authorId(el.id),
            tid: el.getAttribute("data-testid") || null,
            hpath: hrefPathOf(el),
            text: wordsOf(el),
            ariaLabel: ariaLabelOf(el),
            classes: [...el.classList].slice(0, 6).sort(),
            cx: Math.round(r.left + r.width / 2 + window.scrollX),
            cy: Math.round(r.top + r.height / 2 + window.scrollY)
        };
    }

    const HEAL_NEAR_PX = 160;   // "same place" radius for the position facet

    // ── Class selectivity (F6, v0.5.4) ──────────────────────────────────────
    // A class used to be worth a flat 1 point. That silently assumed class
    // names are NAMES. Under atomic CSS they are style declarations — one
    // property each, shared by every element that happens to have it — so the
    // facet awarded its point to hundreds of candidates at once and stopped
    // distinguishing anything. Paired with position, which on a feed is a slot
    // rather than an identity, two non-identifying facets summed to the accept
    // threshold and the scorer retargeted onto strangers.
    //
    // The first fix drafted for this matched class names against a table of
    // compiler signatures (StyleX, Emotion, CSS Modules). That was the wrong
    // instrument, and testing it said so: Facebook's own `html-span` is not a
    // hash, it is a perfectly ordinary name — worn by thousands of elements.
    // Shape does not tell you whether a class identifies anything.
    //
    // COUNTING DOES. How many elements a class set actually matches is one
    // querySelectorAll, exact, and framework-agnostic — it needs no table and
    // will still be right for whatever compiles the DOM in five years.
    const CLASS_CROWD = 25;     // beyond this the set is a style, not a name

    function classSelectivity(fp) {
        if (!fp.classes || !fp.classes.length) return { n: 0, pts: 0 };
        let n;
        try {
            const sel = fp.tag + fp.classes.map(cl => "." + CSS.escape(cl)).join("");
            n = (scopeOf(fp) || document).querySelectorAll(sel).length;
        } catch (_) { return { n: 0, pts: 0 }; }
        // Never worth more than corroboration, however selective it looks.
        // A first cut awarded 2 for a set matching exactly one element, on the
        // reasoning that picking out one thing is what an id does. The harness
        // killed it in two places, and the distinction it was missing is the
        // whole point: an id is DECLARED unique by the author, a class set is
        // merely OBSERVED unique in this document at this moment — true until
        // a second save button ships. Coincidence is not a name.
        if (n === 0 || n > CLASS_CROWD) return { n, pts: 0 };
        return { n, pts: 1 };
    }

    function refindScored(fp, { allowTextChange = false } = {}) {
        // The fast path is a privilege earned by explicit identity, not a
        // right of structural coincidence (F1, resolved 2026-07-23). A CSS
        // path resolving to the right TAG proves only that some element
        // occupies that slot — when a page swaps a different button into the
        // same position, trusting it is a silent retarget, which doctrine 1
        // forbids. So: token match may short-circuit; nothing else may.
        const root = scopeOf(fp);
        if (!root) return { el: null, healed: false, unproven: false };
        let resolved = null;
        try {
            const el = root.querySelector(fp.css);
            if (el && el.tagName === fp.tag) resolved = el;
        } catch (_) { /* stale path with invalid syntax — fall through */ }
        // The minted id it was taken under has gone or moved: a new render.
        // The path may still resolve, but only to a slot, so it earns no
        // confirmation. The strict heal rules decide.
        if (tripped(fp, resolved)) resolved = null;
        // The slot's occupant now belongs to a different item (M1): it earns
        // no confirmation, and — below — no candidacy either.
        if (resolved && (ctxVerdict(fp, resolved) < 0 || nameVerdict(fp, resolved) < 0))
            resolved = null;
        const want = tokenOfFp(fp);
        if (resolved && want && tokenOf(resolved) === want)
            return { el: resolved, healed: false };
        // No token, or the token disagrees: the element is a ROLE, and a role
        // is re-proven every time it is resolved, never assumed.

        // The selector is dead. Gather candidates and score them by facets
        // that fail independently. Older stored fingerprints may lack
        // classes/cx (pre-v0.5) or hpath (pre-v0.5.3) — a missing facet simply
        // contributes nothing, and the next reanchor writes it in.
        const score = new Map();
        const add = (el, pts) => {
            if (el && el.tagName === fp.tag)
                score.set(el, (score.get(el) || 0) + pts);
        };
        // Facets divide into two kinds, and the split is the whole of F6.
        // IDENTIFYING facets say something about WHICH element this is — an
        // id, the link it sits in, the words it carries, a class set that
        // picks out exactly one thing. PLACEMENT facets say only where it sits
        // or what it looks like: position, and a class set worn by a crowd.
        // Placement corroborates; it must never carry an accept by itself.
        const identified = new Set();
        const addNamed = (el, pts) => {
            if (el && el.tagName === fp.tag) { identified.add(el); add(el, pts); }
        };
        if (allowTextChange && resolved) add(resolved, 0);
        if (authorId(fp.id)) addNamed(root.getElementById(fp.id), 2);   // ids are strong
        if (fp.text) {
            const tmatch = [];
            for (const el of root.querySelectorAll(fp.tag))
                if (wordsOf(el) === words(fp.text)) {
                    // Identifying even when duplicated: text is what the
                    // element SAYS. Two buttons reading "Save" are still two
                    // Save buttons, and the tie check handles the ambiguity.
                    addNamed(el, 1);
                    tmatch.push(el);
                }
            // A UNIQUE text match is decisive (3 total): "the only button
            // saying Pay now" is what the user meant by picking it, and
            // v0.1's re-find promise (same tag+text, new identity, new
            // location) rests on it. It must OUTRANK the circumstantial
            // pair — a same-class sibling sitting nearby scores 2, and a
            // tie there would strand the true successor. Duplicated text
            // stays weak: twins need another facet to break the tie.
            if (tmatch.length === 1) add(tmatch[0], 2);
        }
        if (fp.classes && fp.classes.length) {
            try {
                const sel = fp.tag + fp.classes.map(cl => "." + CSS.escape(cl)).join("");
                for (const el of root.querySelectorAll(sel)) add(el, 0);
            } catch (_) { /* unusable class names */ }
        }
        // Candidates from the link path: the element we want may have moved
        // anywhere in the document, but it is still inside the link to the
        // same place. Registered at 0 — being in the right link makes you a
        // candidate; the award comes in the scoring pass below.
        if (fp.hpath) {
            for (const a of root.querySelectorAll("a[href]")) {
                if (hrefPathOf(a) !== fp.hpath) continue;
                add(a, 0);
                for (const el of a.querySelectorAll(fp.tag)) add(el, 0);
            }
        }
        const csel = classSelectivity(fp);
        for (const el of [...score.keys()]) {
            // What it acts on comes first, because it can end the question.
            // Disagreement removes the candidate outright — the sole surviving
            // Delete of M3 is not Draft's, however unique its text has become.
            // Agreement is worth 1 and is NOT identifying, and the harness
            // said why on the first run (compiled-dom F): the item names WHOSE
            // control, never WHICH. A post's second icon agrees about the post
            // exactly as well as its first. So the item breaks ties between
            // twins that the face already names — among ten Deletes, the one
            // in Alpha's row — and it can never carry a heal by itself.
            const cv = ctxVerdict(fp, el);
            if (cv < 0 || nameVerdict(fp, el) < 0) {
                score.delete(el); identified.delete(el); continue;
            }
            if (cv > 0) add(el, 1);
            // Worth the same 2 as an id, and for the same reason: both are
            // identifiers the author WROTE DOWN, not properties we inferred
            // from how the element currently looks or where it currently
            // sits. That it can carry the threshold alone is not a break with
            // "independent agreement ≥ 2" — fp.id already does exactly that
            // above. What keeps it honest is the tie check: a link wrapping
            // several same-tag elements scores them all equally and the whole
            // match is rejected, so this heals only when the link path picks
            // out exactly one candidate.
            //
            // Deliberately NOT part of tokenOf/the fast path. A token names
            // THIS element; a link path names the link, and the fingerprinted
            // element is only somewhere inside it. That is enough to re-find
            // by, and not enough to skip re-proving with (F1, 2026-07-23).
            if (fp.hpath && hrefPathOf(el) === fp.hpath) addNamed(el, 2);
            // Classes corroborate. They never identify, and they never enter
            // `identified` — a set worn by a crowd says nothing, and a set
            // worn by one element says only "nothing else looks like this
            // right now". A set beyond CLASS_CROWD scores nothing at all;
            // csel.pts is 0 and we never get here.
            if (csel.pts) {
                const have = new Set(el.classList);
                const hits = fp.classes.filter(cl => have.has(cl)).length;
                if (hits >= Math.ceil(fp.classes.length / 2)) add(el, csel.pts);
            }
            if (fp.cx != null) {
                const r = el.getBoundingClientRect();
                const d = Math.hypot(
                    r.left + r.width / 2 + window.scrollX - fp.cx,
                    r.top  + r.height / 2 + window.scrollY - fp.cy);
                if (d <= HEAL_NEAR_PX) add(el, 1);
            }
        }
        let best = null, bestPts = 0, tie = false;
        for (const [el, pts] of score) {
            if (pts > bestPts)        { best = el; bestPts = pts; tie = false; }
            else if (pts === bestPts) tie = true;
        }
        if (!best || bestPts < 2 || tie)
            return { el: null, healed: false, unproven: !!resolved };
        // F6: a HEAL must rest on at least one IDENTIFYING facet. Classes (1)
        // plus position (1) reach the threshold while saying only "something
        // that looks like it, near where it was" — which is exactly what a page
        // swapping a different control into the same slot looks like.
        //
        // The rule is scoped to heals, and the scoping is the whole of it. A
        // first cut applied it to every accept and the harness showed what that
        // costs: an unlabelled icon button — no id, no text, no link — could no
        // longer be re-found AT ALL, moved or not, because a tokenless element
        // is re-proven on every single resolve and it had nothing to prove
        // itself with. That is not a hardening, it is deleting a feature.
        //
        // The distinction the first cut was missing: when the stored path still
        // resolves, we have not gone looking for a stranger. The structure is
        // unchanged and the facets are confirming the occupant of the same slot
        // — placement evidence is worth something there precisely because the
        // placement was never in question. It is when the path is DEAD and we
        // are scanning the document for a successor that "looks similar, sits
        // nearby" stops being evidence and starts being a coincidence.
        //
        // Refusing a heal is the safe failure: the clicker stops and says
        // identity is exhausted, which is recoverable in a way a wrong click
        // repeated at 20Hz is not.
        if (best !== resolved && !identified.has(best))
            return { el: null, healed: false, unproven: !!resolved };
        // Winning candidate IS what the selector resolved to: the facets
        // independently confirm the slot's occupant. That is confirmation,
        // not a heal — counting it would inflate the heal tally and rewrite
        // a fingerprint that never drifted.
        const tokenDrifted = !!want && tokenOf(best) !== want;
        return { el: best, healed: best !== resolved || tokenDrifted, score: bestPts };
    }

    // Facet agreement between a stored fingerprint and a live element, on the
    // same scale refindScored uses. Unlike re-finding, this asks "is this
    // still the thing I was pointed at" of one specific element (F4).
    function agreement(fp, el, withPlace = true) {
        if (!fp || !el || el.tagName !== fp.tag) return 0;
        let pts = 0;
        // Same rule as re-finding: a changed item is not drift, it is a
        // different target, and nothing else about the face can make it up.
        const cv = ctxVerdict(fp, el);
        if (cv < 0 || nameVerdict(fp, el) < 0) return 0;
        if (cv > 0) pts += 1;
        const want = tokenOfFp(fp);
        if (want) pts += (tokenOf(el) === want) ? 2 : 0;
        // Still inside the link to the same place. This is the facet most
        // worth having in the F4 check: an element can be restyled, remeasured
        // and moved across the page and still be the link to the same place.
        // Trust should not decay for that, and before this facet existed it
        // did —
        // on a compiled DOM the baseline had only text and position to hold
        // on to, and a feed reflow spends both.
        if (fp.hpath && hrefPathOf(el) === fp.hpath) pts += 2;
        if (fp.text && wordsOf(el) === words(fp.text)) {
            pts += 1;
            // Unique text is decisive here for the same reason it is decisive
            // in refindScored: "the only button saying Pay now" is what the
            // user meant. A baseline check held to a STRICTER standard than
            // re-finding would veto the v0.1 promise — same tag+text, new
            // identity, new location — which is a feature, not drift.
            let n = 0;
            for (const o of (scopeOf(fp) || document).querySelectorAll(fp.tag))
                if (wordsOf(o) === words(fp.text)) n++;
            if (n === 1) pts += 2;
        }
        // Same selectivity rule as re-finding, and it must stay the same: a
        // baseline held to a different standard than the re-finder either
        // vetoes good heals or blesses ones the re-finder would refuse. The
        // v0.5.2 lesson about unique text applies verbatim to this facet.
        const csel = classSelectivity(fp);
        if (csel.pts) {
            const have = new Set(el.classList);
            const hits = fp.classes.filter(cl => have.has(cl)).length;
            if (hits >= Math.ceil(fp.classes.length / 2)) pts += csel.pts;
        }
        if (withPlace && fp.cx != null) {
            const r = el.getBoundingClientRect();
            const d = Math.hypot(
                r.left + r.width / 2 + window.scrollX - fp.cx,
                r.top  + r.height / 2 + window.scrollY - fp.cy);
            if (d <= HEAL_NEAR_PX) pts += 1;
        }
        return pts;
    }

    // Identity debt (F4). Every heal is scored against fp0 — the ORIGINAL
    // anchor — not against the fingerprint the last heal left behind. N heals
    // that each clear threshold against their immediate predecessor can walk
    // arbitrarily far from what the user picked; measuring against the
    // baseline is the only thing that notices. TRUST_FLOOR is the point where
    // the clicker has to admit it is no longer clicking what it was told to.
    const TRUST_FULL = 5, TRUST_FLOOR = 2;
    function trustOf(c, fp0, el) {
        if (!fp0 || !el) return TRUST_FULL;
        return agreement(fp0, el);
    }

    // The RING is not the floor. The floor above is a safety stop on an
    // absolute score and stays one. The ring is a picture of drift, and until
    // 0.5.17 it drew the absolute score too, out of TRUST_FULL: an element
    // with few facets — the big cookie has an id and a seat, no words, no
    // link — scored 3 of 5 against ITSELF and wore a 60% ring from the first
    // reload, a gold disc with a bite out of it (Magnus, 2026-09-24). Drift
    // is measured from where the element started, so the ring is now the
    // identity score over the element's own score when first confirmed, and
    // leaves position out: a resize moves an element without making it any
    // less itself.
    function setBaseline(c, el) {
        const fp = c.fp0 || c.fp;
        if (c.ringFull == null && el && fp) c.ringFull = Math.max(1, agreement(fp, el, false));
    }
    function ringOf(c, el) {
        const fp = c.fp0 || c.fp;
        if (c.ringFull == null || !el || !fp) return null;
        return Math.min(1, agreement(fp, el, false) / c.ringFull);
    }

    function refind(fp) { return refindScored(fp).el; }

    // Re-find with commitment: on a heal the fingerprint is rewritten in
    // place from the found element, the heal is counted and persisted, and
    // the status says so. fp0 is the untouched baseline, tried when the
    // live fingerprint fails outright.
    function reanchor(c, fp, fp0, what) {
        if (!fp) return null;
        const isTarget = what === "target";
        const opts = { allowTextChange: what === "sensor" };
        let r = refindScored(fp, opts);
        let why = r.healed ? `${r.score} facets agree` : null;
        if (!r.el && fp0 && fp0.css !== fp.css) {
            const r0 = refindScored(fp0, opts);
            if (r0.el) {
                why = r0.healed ? `${r0.score} facets agree via the original anchor`
                                : "original anchor works again";
                r = { el: r0.el, healed: true };
            }
        }
        if (r.el && r.healed) {
            // Score the successor against the BASELINE before committing, so
            // the drift is measured from where the user pointed rather than
            // from the last place we drifted to (F4).
            const trust = trustOf(c, fp0 || fp, r.el);
            if (trust < TRUST_FLOOR) {
                if (isTarget) { c.trust = trust; save(); }
                c.exhausted = `identity exhausted — ${what} no longer resembles ` +
                              `what you picked (${trust}/${TRUST_FULL} against the original)`;
                return null;      // tick() stops on this, and says why
            }
            if (isTarget) {
                c.trust = trust;
                c.ring = ringOf(c, r.el);
            }
            c.exhausted = null;
            Object.assign(fp, fingerprint(r.el));
            c.heals = (c.heals || 0) + 1;
            c.status = `re-anchored ${what} — fingerprint healed (${why})` +
                       (trust < TRUST_FULL ? ` · trust ${trust}/${TRUST_FULL}` : "");
            save();
        } else if (r.el) {
            // Trust, baseline and drift ring belong to the click target, not
            // to a watched sensor element: scoring a sensor against c.fp0
            // clobbered element clickers' rings and threw on point clickers.
            if (isTarget) {
                c.trust = trustOf(c, fp0 || fp, r.el);
                // Confirmed, not healed: this is the element as it was picked,
                // as far as anything can tell. First time seen, it sets the mark.
                setBaseline(c, r.el);
                c.ring = ringOf(c, r.el);
            }
            c.exhausted = null;
        } else {
            // A saved pre-0.5.24 fingerprint cannot know whether a newly
            // labelled occupant is still the picked action. Say why the
            // familiar slot is being refused, rather than just "lost".
            if (needsNameRepick(fp))
                c.status = `${what} needs a fresh pick to record its aria-label`;
            else if (r.unproven)
                c.status = `${what} could not be re-proven — the slot resolves, ` +
                           `but nothing about the element still agrees`;
        }
        return r.el;
    }

    // ── Twin-node gates: the Sensor (v0.3) ──────────────────────────────────
    // A sensor is a second fingerprinted node: watch THIS element, click
    // THAT one when the condition holds. Both nodes ride the same
    // fingerprint/re-find machinery; the sensor badge (an eye in the
    // clicker's color) makes the second node visible on the page.

    // First number in the text wins, thousands-commas stripped, K/M/B/T
    // suffix honored only when it touches the number and isn't the start
    // of a word ("1.2K" scales; "5 Minutes" is 5; "100ms" is 100).
    function parseNum(text) {
        const m = String(text).match(/(-?\d[\d,]*(?:\.\d+)?)(?:([kKmMbBtT])(?![a-zA-Z]))?/);
        if (!m) return null;
        let n = parseFloat(m[1].replace(/,/g, ""));
        if (m[2]) n *= { k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[m[2].toLowerCase()];
        return isNaN(n) ? null : n;
    }

    function sensorReading(el) {
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return String(el.value);
        return (el.textContent || "").trim();
    }

    function readSensorEl(c) {
        // Mirror resolveTarget(): a connected watched node is not proven — a
        // virtualized or re-sorted table/list can reuse the row in place for
        // another item, or change the cell's aria-label.
        let moved = null, renamed = false, newName = null;
        if (c.sensorEl && c.sensorEl.isConnected) {
            if (ctxVerdict(c.sensor.fp, c.sensorEl) < 0) {
                moved = contextOf(c.sensorEl); c.sensorEl = null;
            } else if (nameVerdict(c.sensor.fp, c.sensorEl) < 0) {
                renamed = true; newName = ariaLabelOf(c.sensorEl); c.sensorEl = null;
            }
        }
        if (!c.sensorEl || !c.sensorEl.isConnected)
            c.sensorEl = reanchor(c, c.sensor.fp, c.sensor.fp0, "sensor");
        if (!c.sensorEl && !moved && !renamed) {
            try {
                const root = scopeOf(c.sensor.fp);
                const slot = root && root.querySelector(c.sensor.fp.css);
                if (slot && slot.tagName === c.sensor.fp.tag) {
                    if (ctxVerdict(c.sensor.fp, slot) < 0) moved = contextOf(slot);
                    else if (nameVerdict(c.sensor.fp, slot) < 0) {
                        renamed = true; newName = ariaLabelOf(slot);
                    }
                }
            } catch (_) {}
        }
        const repick = !c.sensorEl && needsNameRepick(c.sensor.fp);
        c.sensorGone = !c.sensorEl && moved ? `the watched row changed — picked in ` +
            `"${c.sensor.fp.ctxSaid}", now "${moved.said}"` : !c.sensorEl && renamed ?
            (!Object.prototype.hasOwnProperty.call(c.sensor.fp, "ariaLabel") ?
                `its old sensor fingerprint did not record the aria-label — re-pick the watched element` :
                `the watched element's aria-label changed — picked "${c.sensor.fp.ariaLabel || "nothing"}", now "${newName || "nothing"}"`) :
            repick ? `the watched element needs a fresh pick to record its aria-label` : null;
        return c.sensorEl;
    }

    const SENSOR_CONDS = new Set(["gte", "lte", "eq", "changes", "contains"]);

    function validSensorValue(v) {
        if (v === undefined || v === null || typeof v === "string") return true;
        return typeof v === "number" && Number.isFinite(v);
    }

    // → {lost:true} | {invalid:true, pass:false, why} | {pass, why, reading}.
    // `why` is the honest waiting status, always naming what the sensor reads.
    function evalSensor(c) {
        const s = c.sensor;
        if (!s || typeof s.cond !== "string" || !SENSOR_CONDS.has(s.cond))
            return { pass: false, invalid: true, why: `watch condition damaged — unknown operator "${String(s && s.cond)}"` };
        if (!validSensorValue(s.value))
            return { pass: false, invalid: true, why: "watch condition damaged — invalid value" };
        const el = readSensorEl(c);
        if (!el) return { lost: true };
        const reading = sensorReading(el);
        const disp = reading.length > 24 ? reading.slice(0, 21) + "…" : reading;
        let pass = false, why = "";
        switch (s.cond) {
            case "changes":
                // Baseline on first look; every subsequent difference opens
                // the gate for exactly one tick.
                if (c._sensorLast === undefined) c._sensorLast = reading;
                else if (reading !== c._sensorLast) { c._sensorLast = reading; pass = true; }
                why = `waiting for change — reads “${disp}”`;
                break;
            case "contains":
                if (String(s.value).trim() === "") { why = "sensor needs a value"; break; }
                pass = reading.toLowerCase().includes(String(s.value).toLowerCase());
                why = `waiting — reads “${disp}”, needs “${s.value}”`;
                break;
            case "gte":
            case "lte":
            case "eq": {
                if (String(s.value).trim() === "") { why = "sensor needs a value"; break; }
                const rv = parseNum(reading), tv = parseNum(String(s.value));
                const sym = { gte: "≥", lte: "≤", eq: "=" }[s.cond];
                if (s.cond === "eq" && (rv === null || tv === null)) {
                    pass = reading === String(s.value).trim();   // string equality fallback
                    why = `waiting — reads “${disp}”, needs ${sym} ${s.value}`;
                } else if (rv === null || tv === null) {
                    why = `waiting — no number in “${disp}”`;
                } else {
                    pass = s.cond === "gte" ? rv >= tv
                         : s.cond === "lte" ? rv <= tv : rv === tv;
                    why = `waiting — reads “${disp}”, needs ${sym} ${s.value}`;
                }
                break;
            }
            default:
                return { pass: false, invalid: true, why: `watch condition damaged — unknown operator "${String(s.cond)}"` };
        }
        return { pass, why, reading, el };
    }

    function syncSensorBadge(c, preEl) {
        if (!c.sensor) {
            if (c.sensorBadge) { c.sensorBadge.remove(); c.sensorBadge = null; }
            return;
        }
        if (!c.sensorBadge) {
            const b = document.createElement("div");
            b.className = "sensorb";
            b.textContent = "👁";
            b.style.setProperty("--mtc", c.color);
            b.title = `Pocket Sand sensor for clicker #${c.id} — click to configure`;
            
            b.tabIndex = 0;
            b.setAttribute("role", "button");
            b.setAttribute("aria-label", `Sensor for clicker #${c.id}`);
            b.addEventListener("keydown", (e) => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault(); e.stopPropagation();
                    openPanel(c);
                }
            });

            b.addEventListener("click", (e) => {
                e.preventDefault(); e.stopPropagation(); openPanel(c);
            });
            b.addEventListener("contextmenu", (e) => {
                e.preventDefault(); e.stopPropagation(); openPanel(c);
            });
            root.appendChild(b);
            c.sensorBadge = b;
        }
        const el = preEl !== undefined ? preEl : readSensorEl(c);
        if (!el) { c.sensorBadge.style.display = "none"; return; }
        const r = el.getBoundingClientRect();
        c.sensorBadge.style.display = "flex";
        c.sensorBadge.style.left = (r.right + window.scrollX - 8) + "px";
        c.sensorBadge.style.top  = (r.top  + window.scrollY - 8) + "px";
    }

    // ── The click itself (split into press/release so hold mode exists) ─────
    function evOpts(clientX, clientY) {
        const base = { bubbles: true, cancelable: true, composed: true,
                       view: window, clientX, clientY,
                       // Not derived by Chrome for synthetic events — unset
                       // means 0, and coordinate-checking widgets miss.
                       screenX: clientX + (window.screenX || 0),
                       screenY: clientY + (window.screenY || 0),
                       button: 0,
                       // The click count. A real single click carries 1 on
                       // mousedown, mouseup and click; unset it is 0, which
                       // is what a keyboard- or script-made click carries,
                       // and pages read it. Cookie Clicker limits detail-0
                       // clicks to 3 a second and silently drops the rest,
                       // so a fast clicker's count ran on while the cookie
                       // stood still (Magnus, 2026-09-24; its main.js,
                       // Game.ClickCookie). Pointer events carry 0 natively.
                       detail: 1 };
        return { base, ptr: { ...base, detail: 0, pointerId: 1, pointerType: "mouse", isPrimary: true } };
    }

    // Chrome computes pageX/pageY for SYNTHETIC events as clientX/clientY —
    // scroll is IGNORED (verified empirically 2026-07-19: clientY 110 at
    // scrollY 1400 gave pageY 110, not 1510). They are readonly, so the init
    // dict can't set them; pin the true values onto the instance instead.
    function fixPage(ev, clientX, clientY) {
        Object.defineProperty(ev, "pageX", { value: clientX + window.scrollX });
        Object.defineProperty(ev, "pageY", { value: clientY + window.scrollY });
        return ev;
    }

    function fireDown(el, clientX, clientY) {
        const { base, ptr } = evOpts(clientX, clientY);
        el.dispatchEvent(fixPage(new PointerEvent("pointerdown", ptr), clientX, clientY));
        el.dispatchEvent(fixPage(new MouseEvent("mousedown", base), clientX, clientY));
    }

    // The page's handlers run at every one of these, so the click is not one
    // moment with the press: `still` is asked right before it, and its no
    // leaves the click out. False then.
    function fireUp(el, clientX, clientY, still) {
        const { base, ptr } = evOpts(clientX, clientY);
        el.dispatchEvent(fixPage(new PointerEvent("pointerup", ptr), clientX, clientY));
        el.dispatchEvent(fixPage(new MouseEvent("mouseup", base), clientX, clientY));
        if (still && !still()) return false;
        el.dispatchEvent(fixPage(new MouseEvent("click", base), clientX, clientY));
        // native order: a press released on the same element yields a click
        return true;
    }

    function fireClick(el, clientX, clientY, still) {
        fireDown(el, clientX, clientY);
        return fireUp(el, clientX, clientY, still);
    }

    // document.elementFromPoint stops at a shadow HOST; the button inside a
    // web component would never get the event. Pierce open shadow roots.
    //
    // Our own UI, and Bug Jar's, must never swallow the click, so they are
    // skipped in the list: by reference, or a page could pass its own cover
    // off as ours. (Bug Jar is in the top frame only; so is its UI.) At every
    // level: a shadow root's hit test also names what lies over it from
    // outside. The list is only for that, since it has an image map's <img>
    // and not its <area>. They used to be hidden for the length of the hit
    // test instead, and that broke the open panel on every tick: hiding a
    // field ends a press on its arrows without the "change" that commits it,
    // and closes an open dropdown (Magnus, 2026-12-22).
    const ownUI = (e) => e === host || (typeof ReportKit === "object" && ReportKit.owns(e));
    function deepElementFromPoint(x, y) {
        let el = null;
        for (let scope = document; scope; scope = el.shadowRoot) {
            let inner = scope.elementFromPoint(x, y);
            if (ownUI(inner)) inner = scope.elementsFromPoint(x, y).find(e => !ownUI(e));
            if (!inner || inner === el) break;
            el = inner;
        }
        return el;
    }

    // ── F7: reachability. Element mode dispatches straight at c.el; point
    // mode hit-tests via deepElementFromPoint. So the two ways of clicking
    // disagreed about what is REACHABLE, exactly as the two ways of picking
    // once disagreed about what is SELECTABLE (F2). Element mode would click
    // through a modal shade, a loading overlay or a cookie wall — things a
    // hand cannot reach, which is the one class of click this tool has the
    // least business making.
    //
    // A covered target is a WAIT, not a fault: the page is saying "not now",
    // and modals close. The valves are checked before the gate in tick(), so
    // a permanent cover still cannot hang a clicker forever.
    function composedContains(anc, node) {
        // Node.contains() stops at shadow boundaries, so a host would look
        // occluded by its own content. Walk the COMPOSED tree instead.
        for (let n = node; n; n = n.parentNode || n.host)
            if (n === anc) return true;
        return false;
    }

    function occluder(el, cx, cy) {
        // Off-viewport is a different condition with its own handling; do not
        // report it as occlusion or the stop reason lies.
        if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight)
            return null;
        const hit = deepElementFromPoint(cx, cy);
        if (!hit || hit === el || composedContains(el, hit)) return null;
        // hit CONTAINING el also counts as covered: that is el with
        // pointer-events:none, which no real click reaches either.
        return hit;
    }

    function briefly(el) {
        const id = el.id ? "#" + el.id : "";
        const cls = !id && el.classList && el.classList[0] ? "." + el.classList[0] : "";
        return el.tagName.toLowerCase() + id + cls;
    }

    // F2: e.target retargets to the shadow HOST for an open shadow root, so
    // pick mode saw a wrapper where point mode saw the control. The composed
    // path names the true inner element and, unlike a coordinate hit-test,
    // works for events that carry no coordinates. Our own overlay keeps the
    // old behaviour: a click inside it reports the host, as the callers expect.
    function pickTarget(e) {
        const path = e.composedPath ? e.composedPath() : [];
        if (path.includes(host)) return e.target;
        return path[0] || e.target;
    }

    function resolvePointTarget(c) {
        const cx = c.x - window.scrollX, cy = c.y - window.scrollY;
        if (cx < 0 || cy < 0 || cx >= innerWidth || cy >= innerHeight) return null;
        const el = deepElementFromPoint(cx, cy);
        return el ? { el, cx, cy } : null;
    }

    function resolveTarget(c) {
        if (c.mode === "point") {
            c.pinGone = null;
            if (c.pin) {
                if (!carrier(c)) {
                    c.pinGone = `the ${(c.pin.tag || "surface").toLowerCase()} this pin ` +
                                `is on is gone`;
                    c.status = c.pinGone + " — waiting";
                    return null;
                }
                follow(c);
            }
            return resolvePointTarget(c);
        }
        // element mode
        // Clear the cover BEFORE anything can return early. Set on one tick
        // and left standing on the next, it outranks the miss counter in
        // tick() — so a target that was covered and then genuinely lost
        // would wait forever on a stale reason instead of stopping with a
        // true one. A flag that gates a stop must not survive its own check.
        c.covered = null;
        // A connected node is not a proven one. Before this it was clicked on
        // sight, which is how a repainted row (M1) kept its old clicker: the
        // node never left, only the item around it did. Asking costs one walk
        // over a row per tick, and only when the pick recorded an item.
        let moved = null, renamed = false, newName = null;
        if (c.el && c.el.isConnected) {
            if (ctxVerdict(c.fp, c.el) < 0) {
                moved = contextOf(c.el); c.el = null;
            } else if (nameVerdict(c.fp, c.el) < 0) {
                renamed = true; newName = ariaLabelOf(c.el); c.el = null;
            }
        }
        if (!c.el || !c.el.isConnected)
            c.el = reanchor(c, c.fp, c.fp0, "target");
        const repick = !c.el && needsNameRepick(c.fp);
        c.itemGone = !c.el && moved ? `the row it acts on changed — picked in ` +
            `"${c.fp.ctxSaid}", now "${moved.said}"` : !c.el && renamed ?
            (!Object.prototype.hasOwnProperty.call(c.fp, "ariaLabel") ?
                `its old fingerprint did not record the aria-label — re-pick this control` :
                `its aria-label changed — picked "${c.fp.ariaLabel || "nothing"}", now "${newName || "nothing"}"`) :
            repick ? `the target needs a fresh pick to record its aria-label` : null;
        if (c.itemGone) c.status = c.itemGone + (repick ? "" : " — waiting for it");
        if (!c.el) return null;
        follow(c);
        const r = c.el.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const cov = occluder(c.el, cx, cy);       // F7
        if (cov) { c.covered = briefly(cov); return null; }
        return { el: c.el, cx, cy };
    }

    function doClick(c, still) {
        if (!stillHere()) return false;
        const t = resolveTarget(c);
        if (!t) return false;
        let clicked = false;
        keepingFocus(() => { clicked = fireClick(t.el, t.cx, t.cy, still); });
        return clicked;
    }

    // One miss more. True when it is time to give up: enough misses, over
    // enough time. Until an auto-started clicker has found its target once,
    // the time is the page's load, and the status says what it is waiting on.
    function missed(c) {
        const now = Date.now();
        if (!c.misses) c.missSince = now;
        c.misses++;
        const patience = c.awaitingPage ? LOAD_PATIENCE_MS : MISS_PATIENCE_MS;
        if (c.awaitingPage && now - c.missSince < patience)
            c.status = "auto-started — waiting for the page to build its target";
        return c.misses >= MAX_MISSES && now - c.missSince >= patience;
    }

    // ── Paused for Bug Jar ──────────────────────────────────────────────────
    // Arming Bug Jar pauses every running clicker, so the report is about a
    // page that holds still, and only the user starts them again: from the
    // notice, or one by one (Magnus, 2026-12-22). A pause is not a stop. The
    // clicker is still running, with its count and what was left of its
    // interval, and nothing about the pause is saved. A held press stays held.
    //
    // A step that is due later goes through here, so a pause knows what it
    // interrupted and how long that still had to go.
    function later(c, ms, go) {
        c.go = go; c.dueAt = Date.now() + ms;
        c.timer = setTimeout(go, ms);
    }
    const halted = (c) => !!c.paused && !c.held;
    function statusOf(c) {
        return !c.paused ? c.status
            : c.held ? "still holding — its timer is paused for Bug Jar"
            : "paused for Bug Jar — click its icon to restart it";
    }
    function pause(c) {
        if (!c.running || c.paused) return;
        clearTimeout(c.timer);
        if (c.navCancel) { c.navCancel(); c.navCancel = null; }
        c.paused = { at: Date.now(), left: Math.max(0, c.dueAt - Date.now()) };
        updateIcon(c); refreshPanel(c);
    }
    function unpause(c) {
        const { at, left } = c.paused;
        c.paused = null;
        c.startedAt += Date.now() - at;   // the time limit did not run meanwhile
        c.misses = 0;
        if (c.go) later(c, left, c.go);
        updateIcon(c); refreshPanel(c); syncJarNote();
        if (!c.gated && !c.held) tapSequence(c);
    }
    // Starts straight into the pause: its real start is what the restart runs.
    function startPaused(c, statusMsg) {
        c.running = c.unstarted = true; c.startedAt = Date.now();
        c.go = () => { c.running = c.unstarted = false; start(c, statusMsg); };
        c.paused = { at: Date.now(), left: 0 };
        updateIcon(c); refreshPanel(c); syncJarNote();
    }
    const anyPaused = () => [...clickers.values()].some(c => c.paused);
    // Our shadow root is open, so the page's scripts can reach what is in it.
    // While clickers are paused they can't use it: only the person ends a
    // pause, from the notice, an icon or the panel. It has to be the click
    // that is stopped: the "change" a scripted click makes counts as real.
    for (const type of ["click", "keydown", "change"]) root.addEventListener(type, (e) => {
        if (e.isTrusted || !anyPaused()) return;
        e.preventDefault(); e.stopImmediatePropagation();
    }, true);
    function restartPaused() {
        for (const c of clickers.values()) if (c.paused) unpause(c);
    }

    // True from arming to the pick (or its cancelling). The notice waits for
    // it to end, so it is never in the way of what is being pointed at.
    let pointing = typeof ReportKit === "object" && !!ReportKit.armed;
    let pointTimer = null;
    function jarPointing(on) {
        clearTimeout(pointTimer);
        pointing = on;
        if (on) {
            for (const c of clickers.values()) pause(c);
            // Bug Jar gives up after 60 s. If word of the end gets lost on
            // its way to a frame, the notice must still come.
            pointTimer = setTimeout(() => jarPointing(false), 61000);
        }
        syncJarNote();
    }
    // Bug Jar's page side shares this world in the top frame and calls this;
    // the other frames hear it through the worker (MT_JAR).
    window.__MT_JAR = (on) => { if (stillHere()) jarPointing(on); };
    // One notice for the whole tab, in the top frame: another frame can be too
    // small to show one. The others only say when their answer changes.
    window.__MT_PAUSED = () => !retired && anyPaused();   // the worker asks this
    const isTop = window === window.top;
    let elsewhere = false;       // top: another frame has paused clickers
    let told = false;            // other frames: what the top was last told
    let asked = 0, askTimer = null;
    // The notice also waits while Bug Jar's card is open: they would share a
    // corner, and the card says there what became of the report. The page can
    // take the card away without a word, so keep looking until it is gone.
    let cardTimer = null;
    window.__MT_CARD = () => { if (stillHere()) syncJarNote(); };
    function syncJarNote() {
        const on = anyPaused();
        if (isTop) {
            const due = !pointing && (on || elsewhere);
            const card = typeof ReportKit === "object" && ReportKit.cardUp;
            jarNote.style.display = due && !card ? "block" : "none";
            clearTimeout(cardTimer);
            if (due && card) cardTimer = setTimeout(window.__MT_CARD, 500);
        } else if (on !== told) {
            told = on;
            if (hasChrome) chrome.runtime.sendMessage({ type: "report-paused", on }).catch(() => {});
        }
    }
    function setElsewhere(on) {
        asked++;                 // an answer still on its way is out of date
        elsewhere = on;
        syncJarNote();
        // A frame that is removed says nothing, so keep asking while it matters.
        clearTimeout(askTimer);
        if (on) askTimer = setTimeout(askFrames, 1000);
    }
    async function askFrames() {
        if (!hasChrome || !stillHere()) return;
        const mine = ++asked;
        let on = null;
        try { on = await chrome.runtime.sendMessage({ type: "report-any-paused" }); } catch (_) {}
        if (mine === asked) setElsewhere(typeof on === "boolean" ? on : elsewhere);
    }
    // Bug Jar can have come and gone before this script was here to listen.
    if (isTop && typeof ReportKit === "object" && ReportKit.used) askFrames();
    // Whether a clicker that starts by itself now should wait like the rest.
    function pauseInForce() {
        return pointing || anyPaused() || elsewhere ||
               (typeof ReportKit === "object" && !!ReportKit.busy);
    }
    async function pauseInTopFrame() {
        if (!hasChrome) return false;
        try { return await chrome.runtime.sendMessage({ type: "report-waiting" }) === true; }
        catch (_) { return false; }
    }

    // ── Engine: jittered setTimeout chain with honest stop reasons ──────────
    //
    // One look at the watch, if there is one. True when it lets a click
    // through; otherwise the status says what it is waiting for, or the
    // clicker has stopped.
    function watchOpen(c) {
        if (!c.sensor) return true;
        const s = evalSensor(c);
        if (s.invalid) { stop(c, s.why, true); return false; }
        if (s.lost && c.exhausted) {
            if (c.sensorBadge) c.sensorBadge.style.display = "none";
            stop(c, c.exhausted, true);
            return false;
        }
        syncSensorBadge(c, s.lost ? null : s.el);          // watched element may have moved
        if (s.lost) {
            // A missing sensor is a fault, not a wait: the gate cannot
            // be honestly evaluated, so we don't click on a guess.
            c.gated = false;
            if (missed(c)) stop(c, c.sensorGone || "sensor element lost", true);
            else c.status = c.sensorGone
                ? c.sensorGone + (needsNameRepick(c.sensor.fp) ? "" : " — waiting for it")
                : "sensor element missing — retrying";
            return false;
        }
        const wasGated = c.gated;
        c.gated = !s.pass;
        if (c.gated) {
            c.misses = 0; c.covered = null;   // it waits for the watch now, not for a cover
            c.status = s.why;
        } else {
            c.status = "running";
            // The gate just opened: NOW clicking begins, so NOW
            // the finger taps. Arming was silent on purpose.
            if (wasGated) tapSequence(c);
        }
        return s.pass;
    }
    function timeUp(c) {
        if (typeof c.stopAfterMin !== "number" || !Number.isFinite(c.stopAfterMin) || c.stopAfterMin < 0) {
            stop(c, "stopAfterMin is not a valid number", true);
            return true;
        }
        if (!(c.stopAfterMin > 0 && Date.now() - c.startedAt >= c.stopAfterMin * 60000)) return false;
        stop(c, `time limit reached (${c.stopAfterMin}m)`);
        return true;
    }
    // Shows where it stands, and goes on one interval from now.
    function next(c, go) {
        updateIcon(c); refreshPanel(c);        // live count + sensor reading
        if (typeof c.intervalMs !== "number" || !Number.isFinite(c.intervalMs) || c.intervalMs < MIN_INTERVAL_MS)
            return stop(c, "intervalMs is not a valid number", true);
        if (typeof c.jitterMs !== "number" || !Number.isFinite(c.jitterMs) || c.jitterMs < 0)
            return stop(c, "jitterMs is not a valid number", true);
        const jitter = c.jitterMs > 0 ? (Math.random() * 2 - 1) * c.jitterMs : 0;
        later(c, Math.max(MIN_INTERVAL_MS, c.intervalMs + jitter), () => go(c));
    }

    function tick(c) {
        if (!c.running) return;
        if (!stillHere()) return;
        holdLife();
        if (typeof c.stopAfterN !== "number" || !Number.isFinite(c.stopAfterN) || c.stopAfterN < 0)
            return stop(c, "stopAfterN is not a valid number", true);
        if (c.stopAfterN > 0 && c.count >= c.stopAfterN)
            return stop(c, `click limit reached (${c.stopAfterN})`);
        // The valve outranks the gate: a clicker waiting on a sensor
        // still stops when its time is up. A valve that a gate could
        // hold open forever wouldn't be a valve.
        if (timeUp(c)) return;

        const act = watchOpen(c);
        if (!c.running) return;

        // The status is about this tick. Whatever a click has to say about
        // itself it writes here; a reason for an earlier wait does not stay.
        const said = c.status, waited = c.waited;
        c.waited = true;
        if (act) {
            c.status = "";
            if (doClick(c)) {
                c.waited = false;
                if (!c.status) c.status = waited ? "running" : said;
                recordClick(c); c.misses = 0; c.awaitingPage = false;
                c.lastClickAt = Date.now();   // the trap detector's evidence
                reportBadge();
            } else if (c.exhausted) {
                // Not a miss to retry: the successor was FOUND and rejected.
                // Retrying would re-find the same wrong element MAX_MISSES
                // times and then lie about why it stopped.
                const why = c.exhausted; c.exhausted = null;
                return stop(c, why, true);
            } else if (c.covered) {
                // F7: the element is found and fine — the page is busy. Wait
                // like a closed gate, and do not spend a miss on it, or a
                // slow modal would stop a healthy clicker with a false
                // reason ("target element lost" would be a lie here).
                c.misses = 0;
                c.status = `target covered by ${c.covered} — waiting`;
            } else {
                if (missed(c))
                    return stop(c, c.mode === "point"
                        ? c.pinGone || "target off-screen too long"
                        : c.itemGone || "target element lost", true);
                if (!c.status) c.status = c.mode === "point"
                    ? "target off-screen — waiting" : "target element missing — retrying";
            }
        }
        next(c, tick);
    }

    // What a clicker will go after, said in one line from the fingerprint
    // alone — no live element needed, because an imported clicker has not
    // resolved one yet and the whole point is to speak before it does.
    function describeTarget(c) {
        if (c.mode === "point") return `whatever sits at ${Math.round(c.x)},${Math.round(c.y)}`;
        const fp = c.fp || {};
        if (fp.text) return `"${fp.text}"`;
        if (fp.id)   return "#" + fp.id;
        if (fp.css)  return fp.css;
        return fp.tag ? fp.tag.toLowerCase() : "an element";
    }

    // Wait until the document stops changing. Returns a canceller, because a
    // clicker can be stopped or removed while it waits and an observer that
    // outlives its clicker will fire a click for something that no longer
    // exists.
    function whenStable(cb) {
        const began = Date.now();
        let quiet = null, obs = null, done = false;
        const finish = (why) => {
            if (done) return;
            done = true;
            if (obs) obs.disconnect();
            clearTimeout(quiet);
            cb(why);
        };
        obs = new MutationObserver(() => {
            if (Date.now() - began > NAV_CAP_MS)
                return finish("the page never went quiet");
            clearTimeout(quiet);
            quiet = setTimeout(() => finish(null), NAV_QUIET_MS);
        });
        // BODY, not documentElement, and the reason is load-bearing: our own
        // overlay host is a child of <html>, and nothing about it may count as
        // page activity, or "stable" might never arrive and a guarded click
        // would land on the 10s cap instead. Our UI also lives inside a shadow root, which a
        // MutationObserver does not enter — so with the host excluded, what
        // is left is exactly the page's own changes.
        obs.observe(document.body || document.documentElement, {
            childList: true, subtree: true, attributes: true, characterData: true
        });
        quiet = setTimeout(() => finish(null), NAV_QUIET_MS);
        return () => { done = true; if (obs) obs.disconnect(); clearTimeout(quiet); };
    }

    // The guarded path for a click that takes the page away. It does NOT need
    // a global scheduler to be "last": everything else on the page repeats and
    // this waits, so by construction it fires after the others have had their
    // turn. That is the whole of what an ordering would have bought here.
    //
    // With a watch, it first waits until the watch is true, looking as often
    // as any watched clicker does. Then the page settles, and the watch is
    // looked at once more right before the click: if it is no longer true,
    // everything starts over. So a wait can be long, but no click ever rests
    // on an old reading or an unsettled page, and there is still only one.
    function startNavOnce(c, statusMsg) {
        retireRunCount(c);
        c.running = true; c.misses = 0; c.startedAt = Date.now();
        c.sad = false; c.gated = false; c.exhausted = null;
        c._sensorLast = undefined;
        // "changes" stays true for as long as the reading differs from the
        // one it started from, so the look before the click can see it too.
        const open = () => {
            const from = c._sensorLast, yes = watchOpen(c);
            if (yes) c._sensorLast = from;
            return yes;
        };
        const look = () => {
            if (!c.running || !stillHere()) return;
            holdLife();
            if (timeUp(c)) return;
            if (open()) settle();
            else if (c.running) next(c, look);
        };
        const settle = () => {
            c.misses = 0;
            c.status = statusMsg
                ? statusMsg + " — waiting for the page to settle"
                : "waiting for the page to settle, then one click";
            updateIcon(c); refreshPanel(c);
            // After a pause it starts from the beginning: the page had all
            // that time to change.
            c.dueAt = 0; c.go = look;
            c.navCancel = whenStable((why) => {
                c.navCancel = null;
                if (!c.running) return;
                c.status = (why ? why + " — " : "") + "settling, then one click";
                updateIcon(c); refreshPanel(c);
                c.timer = setTimeout(() => {
                    if (!c.running || !stillHere() || timeUp(c)) return;
                    if (!open()) { if (c.running) next(c, look); return; }
                    // The press itself can turn the watch. Then there is no
                    // click, and no second try either: the page has already
                    // had a press and may have acted on it.
                    let turned = false;
                    const still = () => {
                        const from = c._sensorLast, yes = c.running && !!evalSensor(c).pass;
                        c._sensorLast = from;
                        turned = !yes;
                        return yes;
                    };
                    if (doClick(c, c.sensor ? still : null)) {
                        recordClick(c); c.lastClickAt = Date.now(); reportBadge();
                        stop(c, "navigation click fired once");
                        c.navFired = true;
                        return;
                    }
                    if (turned) return stop(c, "the watch turned false during the press — not clicked", true);
                    // Not a miss to retry: this click was always going to be the
                    // only one, so a failure here ends it rather than looping.
                    return stop(c, c.covered
                        ? `target covered by ${c.covered} — not clicked`
                        : "target element lost — not clicked", true);
                }, NAV_SETTLE_MS);
            });
        };
        look();
    }

    function start(c, statusMsg) {
        if (c.paused) return unpause(c);
        if (c.running) return;
        cancelGrace(c);          // an explicit start supersedes a pending one
        // A damaged watch condition must never degrade into an ungated click:
        // refuse to run until the user explicitly repairs or clears it.
        if (c.sensorBroken) {
            c.sad = true;
            c.status = "watch condition damaged — clear or re-pick sensor before starting";
            updateIcon(c); refreshPanel(c);
            return;
        }
        // CONSULTATIONS #6, the import mitigation: a fingerprint is a
        // description of something to click on YOUR screen, and an imported
        // one was written against someone else's. So the first start is spent
        // showing what it will go after. The second start is the consent, and
        // it is consent to a named target rather than to a dialog.
        if (c.imported) {
            c.imported = false;
            c.status = `imported — will click ${describeTarget(c)}. `
                     + `Start again to confirm.`;
            updateIcon(c); refreshPanel(c); save();
            return;
        }
        // Starting by hand is the undo for a refused auto-start: the user has
        // seen the reason and overridden it, so the mark is spent. It will be
        // set again on the next unload if the loop is real.
        if (c.trapped) { c.trapped = false; c.trapSeq = (c.trapSeq || 0) + 1; save(); }
        const bad = plain.badNumbers(c);
        if (bad.length) {
            c.sad = true;
            c.status = `${bad[0].field} ${bad[0].why}`;
            updateIcon(c); refreshPanel(c);
            return;
        }
        c.navFired = false;
        c.exhausted = null;
        if (c.action === "hold") return press(c, statusMsg);
        // A click that takes the page away is not a rate — it is an event.
        if (c.navGuard) return startNavOnce(c, statusMsg);
        // The per-run counter is retired into the lifetime tally before it
        // is zeroed, so the badge never falls backwards on a resume (F3).
        retireRunCount(c);
        c.running = true; c.misses = 0; c.startedAt = Date.now();
        c.status = statusMsg || "running";
        c.sad = false;
        c.gated = c.waited = false;
        c._sensorLast = undefined;      // "changes" re-baselines every start
        // Stagger (v0.4): N clickers on the same interval must not fire in
        // lockstep. The first starter clicks immediately (unchanged); each
        // additional same-interval starter joins phase-offset, and its
        // status says so — a delayed first click is announced, not silent.
        // One whose start waited for a pause joins when that start runs.
        const peers = [...clickers.values()].filter(o =>
            o !== c && o.running && !o.unstarted && o.action !== "hold" &&
            o.intervalMs === c.intervalMs).length;
        if (peers > 0) {
            const phase = Math.round(c.intervalMs * peers / (peers + 1));
            c.status += ` (staggered ${phase}ms)`;
            later(c, phase, () => tick(c));
        } else {
            tick(c);
        }
        updateIcon(c); refreshPanel(c);
        // Starting straight into a closed gate: the eye watches, the
        // finger doesn't tap — it taps when the gate opens (see tick).
        if (c.running && !c.gated) tapSequence(c);
    }

    // Hold mode: press once and stay pressed. Release comes from the user,
    // from "time to press" (holdMs), or from the safety valve — whichever
    // is earliest — and always says which one it was.
    function press(c, statusMsg) {
        const t = resolveTarget(c);
        if (!t) return stop(c, "target not found", true);
        keepingFocus(() => fireDown(t.el, t.cx, t.cy));
        c.held = { el: t.el, cx: t.cx, cy: t.cy };
        c.running = true; c.startedAt = Date.now();
        c.status = statusMsg || "holding";
        c.sad = false;
        c.gated = false;    // sensors gate auto-click only; hold ignores them
        let ms = 0, why = "";
        if (c.holdMs > 0) { ms = c.holdMs; why = `released after ${c.holdMs}ms`; }
        if (c.stopAfterMin > 0) {
            const valve = c.stopAfterMin * 60000;
            if (!ms || valve < ms) { ms = valve; why = `released by safety valve (${c.stopAfterMin}m)`; }
        }
        c.go = null;
        if (ms) later(c, ms, () => stop(c, why));
        updateIcon(c); refreshPanel(c);
        tapSequence(c);   // a fist pressing down taps too, once is honest
    }

    function stop(c, reason, sad = false) {
        c.awaitingPage = false;      // load patience belongs to one auto-start
        c.running = false;
        c.navFired = false;
        c.paused = null; c.go = null; c.unstarted = false;
        if (hasChrome && mtnDirty) flushMtn();
        clearTimeout(c.timer);
        // A pending auto-start is a form of running, for every purpose that
        // matters here: STOP ALL, the panic hotkey and REMOVE must all cancel
        // it, or the panic button would be outlived by the thing it panicked
        // about.
        if (c.graceTimer) { clearInterval(c.graceTimer); c.graceTimer = null; }
        // A pending navigation click is the same kind of debt: an observer
        // that outlives its clicker would fire a click for something that has
        // been stopped, or removed.
        if (c.navCancel) { c.navCancel(); c.navCancel = null; }
        if (c.held) {
            // Release exactly what we pressed — wherever it lives now. A
            // held button must NEVER survive its clicker stopping, whatever
            // the stop path (toggle, valve, stop-all, removal).
            const { el } = c.held;
            let { cx, cy } = c.held;
            if (el && el.isConnected && c.mode === "element") {
                const r = el.getBoundingClientRect();
                cx = r.left + r.width / 2; cy = r.top + r.height / 2;
            }
            if (el) keepingFocus(() => fireUp(el, cx, cy));
            c.held = null;
        }
        c.status = reason || "stopped";
        c.sad = sad;
        c.gated = false;
        c.exhausted = null;
        updateIcon(c); refreshPanel(c); syncJarNote();
        reportBadge();
    }

    // ── Badge reporting (v0.4): this frame's absolute click total ──────────
    // Throttled, not debounced: a debounce that resets on every click would
    // never fire while clicking faster than its window. Totals are computed
    // at send time, so the last report after a stop is always final.
    let badgeTimer = null;
    function reportBadge() {
        if (!hasChrome || !chrome.runtime.sendMessage || badgeTimer || !stillHere()) return;
        badgeTimer = setTimeout(() => {
            badgeTimer = null;
            // F3: c.count is a PER-RUN counter (stop-after-N resets it on
            // every start), so summing it made the badge fall backwards when
            // a counted clicker was resumed. The badge is a lifetime tally.
            let total = 0;
            for (const c of clickers.values()) total += (c.lifetime || 0) + c.count;
            chrome.runtime.sendMessage({ type: "MT_BADGE", count: total })
                .catch(() => {});
        }, 400);
    }

    // ── Icon widget: the interface itself ───────────────────────────────────
    function buildWidget(c) {
        const w = document.createElement("div");
        w.className = "clicker";
        w.style.left = c.x + "px";
        w.style.top  = c.y + "px";

        if (c.mode === "point") {
            const dot = document.createElement("div");
            dot.className = "dot";
            dot.style.background = c.color;
            w.appendChild(dot);
            const stem = document.createElement("div");
            stem.className = "stem";
            stem.style.background = `linear-gradient(${c.color}, transparent)`;
            w.appendChild(stem);
        }

        const icon = document.createElement("div");
        icon.className = "icon";
        icon.textContent = "▶";
        w.appendChild(icon);

        // The Finger: when the three start-taps finish, fade to the mini
        // colorbearer — but only if still running (the hover loop is
        // infinite and never fires animationend).
        icon.addEventListener("animationend", () => {
            icon.classList.remove("tapping");
            if (c.running) icon.classList.add("mini");
        });

        // One job per button (Magnus's grammar, pulled forward from v0.2):
        // left-click pauses/resumes, right-drag moves (paused OR running),
        // right-click without a drag opens the config GUI.
        icon.addEventListener("contextmenu", (e) => {
            e.preventDefault(); e.stopPropagation();
        });
        icon.addEventListener("click", (e) => {
            e.preventDefault(); e.stopPropagation();
            // During the grace window the icon means HOLD, not start — the
            // status says "click the icon to hold" and it has to be true. A
            // click that started the thing three seconds early would be the
            // exact opposite of the escape it advertises.
            if (cancelGrace(c)) return;
            c.running && !halted(c)
                ? stop(c, c.action === "hold" ? "released by you" : "paused by you")
                : start(c);
        });

        // Window-level drag listeners for the pointer session: pointer
        // capture is unreliable (fast gestures, touch, synthetic pointers),
        // and without it a 28px icon loses the pointer on the first quick
        // move and the drag freezes.
        icon.addEventListener("pointerdown", (e) => {
            if (e.button !== 2) return;
            e.preventDefault(); e.stopPropagation();
            // Alt + right-drag pulls off a DUPLICATE (v0.4); plain
            // right-drag moves. Right-drag was claimed by move in the
            // v0.1.2 grammar, so duplication rides the modifier — and
            // without an actual drag, Alt or not, it's still "configure".
            const dupMode = e.altKey;
            let dup = null;
            const drag = { sx: e.pageX, sy: e.pageY, ox: c.x, oy: c.y, moved: false };
            const cleanup = () => {
                window.removeEventListener("pointermove", onMove, true);
                window.removeEventListener("pointerup", onUp, true);
                window.removeEventListener("pointercancel", onCancel, true);
            };
            const onMove = (me) => {
                const dx = me.pageX - drag.sx, dy = me.pageY - drag.sy;
                if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
                if (!drag.moved) return;
                if (dupMode) {
                    if (!dup) dup = duplicateClicker(c);
                    dup.x = drag.ox + dx; dup.y = drag.oy + dy;
                    dup.widget.style.left = dup.x + "px";
                    dup.widget.style.top  = dup.y + "px";
                } else {
                    c.x = drag.ox + dx; c.y = drag.oy + dy;
                    w.style.left = c.x + "px"; w.style.top = c.y + "px";
                }
            };
            const onUp = (ue) => {
                if (ue.button !== 2) return;
                cleanup();
                if (!drag.moved) return openPanel(c);
                reaimAfterDrag(dup || c);
                save();
            };
            const onCancel = () => {
                cleanup();
                // Aborted gesture leaves nothing behind — a half-born
                // duplicate is removed, not stranded.
                if (dup) removeClicker(dup);
            };
            window.addEventListener("pointermove", onMove, true);
            window.addEventListener("pointerup", onUp, true);
            window.addEventListener("pointercancel", onCancel, true);
        });

        icon.tabIndex = 0;
        icon.setAttribute("role", "button");
        icon.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault(); e.stopPropagation();
                if (e.repeat) return;    // a key held down: the first press held the grace, the next would start it
                if (cancelGrace(c)) return;
                c.running && !halted(c) ? stop(c, c.action === "hold" ? "released by you" : "paused by you") : start(c);
            } else if (e.key === "c" || e.key === "C") {
                e.preventDefault(); e.stopPropagation();
                openPanel(c);
            }
        });

        c.widget = w; c.iconEl = icon;
        root.appendChild(w);
        updateIcon(c);
    }

    // ── Sound (0.5.21) ──────────────────────────────────────────────────────
    // Every click we send plays the page's own click sound — Cookie Clicker
    // cannot tell us from a hand — and a clicker left running in a tab you
    // are not looking at keeps it clicking at you (Magnus, 2026-09-24). An
    // extension cannot silence one sound on an arbitrary page, only the tab,
    // so: the tab is muted while its clickers run and it is out of view, or
    // whenever they run if sound is switched off in the popup. The worker
    // does the muting and only ever unmutes a tab it muted itself.
    const SOUND_KEY = "mtcfg:sound";
    let soundOff = false, muteSent = null;
    function syncMute() {
        if (!hasChrome || retired) return;
        let running = false;
        for (const c of clickers.values()) if (c.running) { running = true; break; }
        const want = running && (document.visibilityState === "hidden" || soundOff);
        if (want === muteSent) return;
        muteSent = want;
        if (want) holdLife();
        sayMute();
    }
    function sayMute() {
        try { chrome.runtime.sendMessage({ type: "MT_MUTE", on: muteSent }).catch(() => {}); } catch (_) {}
    }
    document.addEventListener("visibilitychange", () => {
        syncMute();
        if (document.visibilityState === "hidden" && hasChrome && mtnDirty) flushMtn();
    });
    // Guarded: a setting that cannot be read must never keep the clicker
    // itself from loading (narrower chrome.* stubs found that at once).
    if (hasChrome) try {
        Promise.resolve(chrome.storage.local.get(SOUND_KEY))
            .then(g => { soundOff = !!g && g[SOUND_KEY] === "off"; syncMute(); })
            .catch(() => {});
        if (chrome.storage.onChanged) chrome.storage.onChanged.addListener((ch, area) => {
            if (syncHeld) { heldChanges.push([ch, area]); return; }
            handleStorageChanged(ch, area);
        });
    } catch (_) { /* sound follows the default: on */ }

    function updateIcon(c) {
        syncMute();          // start, stop and every state change pass through here
        if (!c.iconEl) return;
        const i = c.iconEl;
        const live = c.running && !halted(c);
        i.textContent = live
            ? (c.action === "hold" ? "✊"
               : c.covered ? "🚫"
               : c.gated   ? "👁" : "👆") : "▶";
        i.classList.toggle("running", live);
        // A covered clicker is the same KIND of state as a gated one —
        // healthy, running, deliberately not clicking — so it gets the same
        // amber. It had none, and looked identical to a clicker that was
        // happily working, which is how it read in the field as "it died
        // silently" (Magnus, card 02). content.js:13 requires the reason to
        // be on the icon, not only in the status text nobody is hovering.
        i.classList.toggle("gated", !!(live && (c.gated || c.covered)));
        i.classList.toggle("stopped-sad", c.sad && !c.running);
        i.style.setProperty("--mtc", c.sad ? "#ff4757" : c.color);
        // Identity debt is shown, not just logged: the ring is absent while
        // the target still matches what was picked, and drains once it stops.
        const ring = c.ring == null ? 1 : c.ring;
        i.classList.toggle("debt", ring < 1);
        i.style.setProperty("--mt-trust", String(Math.max(0, ring)));
        // A stopped icon must be findable; errors never miniaturize.
        if (!live) i.classList.remove("mini", "tapping");
        // Waiting is quiet: a gated clicker goes straight to the mini
        // colorbearer (no taps — nothing is being tapped). Hover still
        // expands it to the watching eye.
        if (live && c.gated) { i.classList.remove("tapping"); i.classList.add("mini"); }
        // Covered does NOT miniaturize, and the difference from gated is
        // deliberate. A gate is an expected condition the user configured and
        // is waiting on; a cover is something unexpected standing in the way,
        // and it belongs in the same class as errors — full size and findable.
        if (c.running && c.covered) i.classList.remove("mini", "tapping");
        const desc = `Pocket Sand clicker #${c.id} — ${statusOf(c)}` +
            (c.count ? ` · ${c.count} clicks` : "");
        i.title = desc +
            "\nleft-click: pause/resume · right-click: configure · " +
            "right-drag: move · alt+right-drag: duplicate";
        i.setAttribute("aria-label", desc);
    }

    function tapSequence(c) {
        if (!c.iconEl) return;
        c.iconEl.classList.remove("mini", "tapping");
        void c.iconEl.offsetWidth;      // restart the animation from zero
        c.iconEl.classList.add("tapping");
    }

    // ── Config panel (one shared instance, opened per clicker) ──────────────
    const panel = document.createElement("div");
    panel.className = "panel";
    panel.style.display = "none";
    panel.innerHTML = `
        <h3>AutoClicker <span class="p-id"></span></h3>
        <div class="anchor p-anchor"></div>
        <div class="anchor r-aim"><button class="p-aim"></button></div>
        <div class="frow"><label for="mt-p-action">action</label><select id="mt-p-action" class="p-action">
            <option value="click">auto-click</option>
            <option value="hold">hold button</option></select></div>
        <div class="frow r-interval"><label for="mt-p-interval">interval (ms)</label><input id="mt-p-interval" class="p-interval" type="number" min="30"></div>
        <div class="frow r-jitter"><label for="mt-p-jitter">jitter ± (ms)</label><input id="mt-p-jitter" class="p-jitter" type="number" min="0"></div>
        <div class="frow r-nmax"><label for="mt-p-nmax">stop after (clicks, 0=∞)</label><input id="mt-p-nmax" class="p-nmax" type="number" min="0"></div>
        <div class="frow r-hold"><label for="mt-p-hold">time to press (ms, 0=hold)</label><input id="mt-p-hold" class="p-hold" type="number" min="0"></div>
        <div class="navwarn r-nav"><span class="p-navtext"></span>
            <label class="navopt"><input type="checkbox" class="p-navguard">
            click once, after the page settles</label></div>
        <div class="frow r-sensor"><label>sensor</label><button class="p-spick">👁 watch element…</button></div>
        <div class="frow r-scond"><label for="mt-p-scond">click when it reads</label><select id="mt-p-scond" class="p-scond">
            <option value="gte">≥</option>
            <option value="lte">≤</option>
            <option value="eq">=</option>
            <option value="contains">contains</option>
            <option value="changes">changes</option></select>
            <input aria-label="Sensor value" class="p-sval" type="text"></div>
        <div class="sread r-sread"></div>
        <div class="frow"><label for="mt-p-tmax">stop after (min, 0=∞)</label><input id="mt-p-tmax" class="p-tmax" type="number" min="0"></div>
        <div class="frow"><label for="mt-p-auto">restart on page load</label><input id="mt-p-auto" class="p-auto" type="checkbox"></div>
        <div class="status"></div>
        <div class="unsaved" role="status"></div>
        <div class="btns">
            <button class="p-toggle b-start">START</button>
            <button class="b-remove">REMOVE</button>
            <button class="b-close">CLOSE</button>
        </div>`;
    root.appendChild(panel);
    // The panel must never be a click target for a clicker beneath it —
    // but it lives in our shadow root, which deepElementFromPoint skips. Fine.
    panel.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); });
    panel.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
            e.preventDefault(); e.stopPropagation();
            if (drafts.size) {                  // first the typing, then the panel
                for (const f of drafts.has(e.target) ? [e.target] : [...drafts.keys()]) {
                    drafts.delete(f); showStored(f);
                }
                return;
            }
            panel.style.display = "none";
            panelFor = null;
        }
        if (e.key === "Enter" && !e.isComposing) commit(e.target);
        if (e.key === "Tab" && e.isTrusted && !e.ctrlKey && !e.altKey && !e.metaKey) commit(e.target);
    });

    let panelFor = null;
    const $ = (sel) => panel.querySelector(sel);

    // ── The panel is a form ─────────────────────────────────────────────────
    // What is typed is a draft, held here from the first key and not in the
    // field alone: a running clicker works on the page meanwhile, and the
    // page may take the focus or the field's text (Magnus, 2026-12-22).
    // Every draft belongs to panelFor.
    const drafts = new Map();       // field -> text
    const NUMBERS = {               // field -> [setting, lowest value]
        "p-interval": ["intervalMs", MIN_INTERVAL_MS], "p-jitter": ["jitterMs", 0],
        "p-nmax": ["stopAfterN", 0], "p-tmax": ["stopAfterMin", 0], "p-hold": ["holdMs", 0]
    };
    function storedOf(f) {
        const c = panelFor, num = NUMBERS[f.className];
        return num ? c[num[0]] : c.sensor ? c.sensor.value : "";
    }
    function showStored(f) { f.value = storedOf(f); syncDrafts(); }
    function commit(f) {
        if (!panelFor || !drafts.has(f)) return;
        const c = panelFor, text = drafts.get(f), num = NUMBERS[f.className];
        drafts.delete(f);
        if (num) {
            // Empty, negative, or a fraction that would round down to 0
            // ("no limit"): not a number for this field, so nothing changes.
            const v = text.trim() ? Number(text) : NaN;
            if (v === 0 || v >= 1) c[num[0]] = Math.max(num[1], Math.trunc(v));
        } else if (c.sensor && text !== c.sensor.value) {
            c.sensor.value = text;
            c._sensorLast = undefined;   // fresh baseline for "changes"
        }
        showStored(f);
        save();
    }
    function commitAll() { for (const f of [...drafts.keys()]) commit(f); }

    // Only what the person does to the panel or to this document saves a draft:
    // Enter, Tab, a press outside the field, CLOSE, START, STOP, START ALL. (A
    // press in the pause notice is about the clickers, not about the field.) A
    // focus that is gone says nothing: the page can take it, bring up a window
    // or never let us hear of a press. So any other draft stays, and says so.
    function syncDrafts() {
        let any = false;
        for (const f of panel.querySelectorAll("input:not([type=checkbox])")) {
            const on = drafts.has(f) && drafts.get(f) !== String(storedOf(f));
            f.closest(".frow").toggleAttribute("data-unsaved", on);
            any = any || on;
        }
        const line = $(".unsaved"), text = any ? "Not saved yet: press Enter" : "";
        if (line.textContent !== text) line.textContent = text;   // once, for a screen reader
    }
    window.addEventListener("mousedown", (e) => {
        if (!e.isTrusted || !drafts.size) return;
        const at = e.composedPath();
        if (at.includes(jarNote)) return;
        for (const f of [...drafts.keys()]) if (!at.includes(f)) commit(f);
    }, true);
    panel.addEventListener("input", (e) => {
        const f = e.target;
        if (!e.isTrusted || !panelFor || !(NUMBERS[f.className] || f.className === "p-sval")) return;
        drafts.set(f, f.value);
        syncDrafts();
    });

    // Our own click can make the page call focus(), in the middle of somebody's
    // typing. Events we dispatch run to their end before any real one, so a
    // loss in here is never the person's. One attempt: a page that takes the
    // focus again keeps it. Chrome puts the caret or selection back itself,
    // in number fields too, which don't let us read or set it.
    function keepingFocus(fire) {
        const c = panelFor, f = root.activeElement;
        const ours = c && document.hasFocus() && f && panel.contains(f) && f.matches("input, select");
        fire();
        if (ours && panelFor === c && root.activeElement !== f) f.focus({ preventScroll: true });
    }

    // Click rows and hold rows are mutually exclusive; the valve row is not.
    // Sensor rows are click-only (hold ignores sensors) and the condition
    // row only exists once a sensor is picked; "changes" needs no value.
    function syncPanelRows() {
        const hold = $(".p-action").value === "hold";
        const sens = !!(panelFor && panelFor.sensor);
        const broken = !!(panelFor && panelFor.sensorBroken);
        $(".r-interval").style.display = hold ? "none" : "";
        $(".r-jitter").style.display   = hold ? "none" : "";
        $(".r-nmax").style.display     = hold ? "none" : "";
        $(".r-hold").style.display     = hold ? "" : "none";
        $(".r-sensor").style.display   = (hold && !broken) ? "none" : "";
        $(".r-scond").style.display    = (hold || !sens) ? "none" : "";
        $(".r-sread").style.display    = (!broken && (hold || !sens)) ? "none" : "";
        // Hold has no repeat to guard, so the offer would be meaningless —
        // but the warning itself still belongs on screen, because "this
        // element navigates" is true whatever the action is.
        const nav = panelFor && panelFor.nav;
        $(".r-nav").style.display = nav ? "" : "none";
        if (nav) $(".navopt").style.display = hold ? "none" : "";
        if (sens) $(".p-sval").style.display =
            $(".p-scond").value === "changes" ? "none" : "";
    }

    function openPanel(c) {
        commitAll();                 // to the clicker they were typed for
        drafts.clear();
        panelFor = c;
        $(".p-id").textContent = "#" + c.id;
        $(".p-interval").value = c.intervalMs;
        $(".p-jitter").value   = c.jitterMs;
        $(".p-nmax").value     = c.stopAfterN;
        $(".p-tmax").value     = c.stopAfterMin;
        $(".p-auto").checked   = c.autoStart;
        $(".p-action").value   = c.action;
        $(".p-hold").value     = c.holdMs;
        $(".p-scond").value    = c.sensor ? c.sensor.cond : "gte";
        $(".p-sval").value     = c.sensor ? c.sensor.value : "";
        // textContent, not innerHTML: `to` is a URL out of the page.
        // "this" is honest for an element clicker, which is aimed at the thing
        // itself. A point clicker is aimed at a coordinate and the warning
        // describes whatever was under it when you dropped the icon — say so,
        // or the sentence claims more certainty than the mode has.
        $(".p-navtext").textContent = c.nav
            ? (c.mode === "point"
                ? `⚠ what was under this point ${navSentence(c.nav)}.`
                : `⚠ this ${navSentence(c.nav)}.`)
            : "";
        $(".p-navguard").checked = !!c.navGuard;
        syncPanelRows();
        // Clamp into the viewport: a panel that renders off-screen strands
        // its own REMOVE button (field report, Magnus 2026-07-19). Measured
        // with its text in it, which is what makes it as tall as it is.
        panel.style.display = "block";
        refreshPanel(c);
        const pw = panel.offsetWidth  || 284;
        const ph = panelH = panel.offsetHeight || 240;
        const minL = window.scrollX + 8, maxL = window.scrollX + innerWidth  - pw - 8;
        const minT = window.scrollY + 8, maxT = window.scrollY + innerHeight - ph - 8;
        panel.style.left = Math.min(Math.max(c.x + 20, minL), Math.max(minL, maxL)) + "px";
        panel.style.top  = Math.min(Math.max(c.y - 20, minT), Math.max(minT, maxT)) + "px";
    }
    // Its text can grow while it is open. Then it moves up by what would
    // stick out, unless the person had already scrolled its end out of sight.
    let panelH = 0;
    new ResizeObserver(() => {
        const r = panel.getBoundingClientRect(), before = r.top + panelH;
        const grew = panel.offsetHeight > panelH;
        panelH = panel.offsetHeight;
        const over = Math.min(r.bottom + 8 - innerHeight, r.top - 8);
        if (grew && over > 0 && before <= innerHeight)
            panel.style.top = parseFloat(panel.style.top) - over + "px";
    }).observe(panel);

    function refreshPanel(c) {
        if (panelFor !== c || panel.style.display === "none") return;
        for (const [f, text] of drafts) if (f.value !== text) f.value = text;
        syncDrafts();
        const st = $(".status");
        st.textContent = statusOf(c) + (c.count ? ` · ${c.count} clicks` : "");
        st.className = "status" + (c.sad ? " bad" : "");
        // Live, not set once at open: an element clicker that re-anchors is
        // aimed at something new, and the panel should say so while you
        // are looking at it.
        const a = $(".p-anchor");
        a.textContent = "";
        a.append(c.mode === "point" ? "📍 point — clicks " : "🎯 element — clicks ");
        const b = document.createElement("b");
        b.textContent = describeTarget(c);   // textContent: page-derived text
        a.append(b);
        if (c.mode === "point" && c.pin) {
            a.textContent = "📍 pinned — clicks ";
            const p = document.createElement("b");
            p.textContent = describeSurface(c);   // textContent: page-derived
            a.append(p, ", and moves with it");
        } else if (c.mode === "point")
            a.append(", whatever that is now");
        const aim = $(".p-aim");
        aim.parentElement.style.display = c.placed ? "" : "none";
        aim.textContent = c.mode === "element" ? "📍 click the spot instead"
                                               : "🎯 bind to what is under it";
        $(".p-spick").textContent = c.sensor ? "✕ clear sensor"
            : c.sensorBroken ? "✕ clear damaged sensor" : "👁 watch element…";
        if (c.sensor) {
            const sel = readSensorEl(c);
            $(".r-sread").textContent = sel
                ? `👁 reads: “${sensorReading(sel).slice(0, 40)}”`
                : "👁 watched element not found";
        } else if (c.sensorBroken) {
            $(".r-sread").textContent = "⚠ watch condition damaged — clear it or pick a new element";
        }
        // Stable .p-toggle selector: the styling class flips between
        // .b-start/.b-stop, so it must never be used to FIND the button.
        const bs = $(".p-toggle");
        bs.textContent = c.action === "hold"
            ? (c.running ? "RELEASE" : "PRESS")
            : (c.running ? "STOP" : "START");
        bs.className = "p-toggle " + (c.running ? "b-stop" : "b-start");
    }

    // Checkboxes and dropdowns commit at once, and only themselves.
    function commitChoice(c, f) {
        if (f.className === "p-auto") c.autoStart = f.checked;
        // Turning the guard off mid-wait must not leave the pending one-shot
        // armed behind it — the checkbox would then be lying about the mode
        // the clicker is actually in.
        if (f.className === "p-navguard" && f.checked !== c.navGuard) {
            c.navGuard = f.checked;
            if (c.running) stop(c, "stopped — navigation handling changed");
        }
        if (f.className === "p-scond" && c.sensor && f.value !== c.sensor.cond) {
            c.sensor.cond = f.value;
            c._sensorLast = undefined;   // fresh baseline for "changes"
        }
        if (f.className === "p-action" && f.value !== c.action) {
            if (c.running) stop(c, "stopped — action changed");
            c.action = f.value;
            updateIcon(c); refreshPanel(c);
        }
        syncPanelRows();
        save();
    }

    panel.addEventListener("change", (e) => {
        const f = e.target;
        if (!panelFor) return;
        if (!NUMBERS[f.className] && f.className !== "p-sval") commitChoice(panelFor, f);
        // On a text field, "change" with the focus still there is the arrows.
        // Without it, the focus is on its way out, and that saves nothing.
        else if (f === root.activeElement && document.hasFocus()) commit(f);
    });
    $(".p-spick").addEventListener("click", () => {
        if (!panelFor) return;
        const c = panelFor;
        if (c.sensor || c.sensorBroken) {   // ✕ clear
            const wasBroken = c.sensorBroken;
            // Only the watch was holding the page's one-way click back.
            if (c.running && c.navGuard && c.action !== "hold") stop(c, "stopped — watch cleared");
            c.sensor = null; c.sensorEl = null; c.sensorBroken = false; c.sensorRaw = null;
            c.gated = false;
            c._sensorLast = undefined;
            drafts.delete($(".p-sval"));
            if (wasBroken) { c.sad = false; c.status = "sensor cleared"; }
            syncSensorBadge(c); syncPanelRows();
            updateIcon(c); refreshPanel(c); save();
        } else {                            // 👁 pick the element to watch
            enterPickMode((el) => {
                const sfp = fingerprint(el);
                c.sensor = { fp: sfp, fp0: JSON.parse(JSON.stringify(sfp)),
                             cond: "gte", value: "" };
                c.sensorEl = el;
                c._sensorLast = undefined;
                syncSensorBadge(c);
                openPanel(c);               // re-open: sensor rows now exist
                save();
            }, "👁 pick an element to WATCH — Esc to cancel");
        }
    });
    $(".p-toggle").addEventListener("click", () => {
        if (!panelFor) return;
        commitAll();
        panelFor.running ? stop(panelFor, "stopped by you") : start(panelFor);
    });
    // A clicker's widget is shaped by its mode (a point has a dot and a
    // stem), so a switch of mode rebuilds it in place.
    function rebuildWidget(c) {
        if (c.widget) c.widget.remove();
        buildWidget(c);
    }
    // The switch: the same spot, aimed the other way.
    function switchAim(c) {
        const wasRunning = c.running, wasPaused = !!c.paused;
        if (wasRunning) stop(c, "re-aimed");
        // Remembered, so a later drag keeps the choice instead of undoing it.
        c.preferSpot = c.mode === "element";
        applyAim(c, aimAt(c.x, c.y, c.preferSpot ? "spot" : "thing"));
        rebuildWidget(c);
        save();
        openPanel(c);
        if (wasRunning) (wasPaused ? startPaused : start)(c, "re-aimed");
    }
    $(".p-aim").addEventListener("click", () => { if (panelFor) switchAim(panelFor); });
    // A dropped pin that is dragged somewhere else has been dropped THERE:
    // aim it again, the same way it chose the first time. A picked element
    // clicker's icon is only a handle, so it keeps its target and remembers
    // where the handle now sits.
    function reaimAfterDrag(c) {
        if (c.placed) {
            const guard = c.navGuard;
            applyAim(c, aimAt(c.x, c.y, c.preferSpot ? "spot" : "thing"));
            // From a link to a button or back is another kind of clicking, as
            // when the guard is ticked in the panel: the old one must not go on.
            if (c.running && c.action !== "hold" && c.navGuard !== guard)
                stop(c, "stopped — aimed at something else, start again");
            rebuildWidget(c);
            return;
        }
        const k = carrier(c);
        if (k) c.rel = relOf(k, c.x, c.y);
    }
    // Resizing moves the page under the pins; move the pins with it.
    let followQueued = false;
    window.addEventListener("resize", () => {
        if (followQueued) return;
        followQueued = true;
        requestAnimationFrame(() => {
            followQueued = false;
            for (const c of clickers.values()) follow(c);
        });
    });

    $(".b-remove").addEventListener("click", () => {
        if (!panelFor) return;
        removeClicker(panelFor);
        panel.style.display = "none"; panelFor = null;
    });
    $(".b-close").addEventListener("click", () => {
        commitAll();
        panel.style.display = "none"; panelFor = null;
    });

    // ── Clicker lifecycle ───────────────────────────────────────────────────
    function validSensorSpec(s) {
        return !!(s && typeof s === "object" && s.fp && typeof s.fp === "object" &&
                  typeof s.fp.tag === "string" && s.fp.tag.trim().length > 0 &&
                  typeof s.cond === "string" && SENSOR_CONDS.has(s.cond) &&
                  validSensorValue(s.value));
    }
    function isSafeId(id) {
        return Number.isSafeInteger(id) && id > 0;
    }
    function idTaken(id, extraUsed) {
        return clickers.has(id) || skipped.some(s => s.id === id) ||
               (extraUsed ? extraUsed.has(id) : false);
    }
    function advanceNextId(id) {
        if (!isSafeId(id)) return;
        if (id < Number.MAX_SAFE_INTEGER) nextId = Math.max(nextId, id + 1);
    }
    function allocateId(preferred, extraUsed) {
        if (isSafeId(preferred) && !idTaken(preferred, extraUsed)) {
            advanceNextId(preferred);
            return preferred;
        }
        let cand = isSafeId(nextId) ? nextId : 1;
        while (idTaken(cand, extraUsed)) {
            cand = cand < Number.MAX_SAFE_INTEGER ? cand + 1 : 1;
        }
        nextId = cand < Number.MAX_SAFE_INTEGER ? cand + 1 : 1;
        return cand;
    }
    function makeClicker(cfg, { persist = true, slot = Infinity } = {}) {
        if (!cfg || typeof cfg !== "object")
            throw new TypeError("invalid clicker record");
        const bad = plain.badNumbers(cfg);
        if (bad.length)
            throw new TypeError("invalid " + bad.map(b => `${b.field} (${b.why})`).join(", "));
        const id = allocateId(cfg.id);
        const sensorSupplied = cfg.sensor != null;
        const sensorValid = sensorSupplied && validSensorSpec(cfg.sensor);
        const sensorBroken = sensorSupplied && !sensorValid;
        const c = {
            id,
            uid: (typeof cfg.uid === "string" && cfg.uid) ? cfg.uid : (persist ? plain.newUid() : null),
            _slot: slot,
            _baseLife: cfg.lifetime || 0,
            _docClicks: 0,
            _snap: null,
            _rawSnap: null,
            _persisted: !persist,
            _sentSigs: null,
            trapSeq: (typeof cfg.trapSeq === "number" && Number.isFinite(cfg.trapSeq) && cfg.trapSeq > 0) ? cfg.trapSeq : 0,
            mode: cfg.mode,                      // "point" | "element"
            x: cfg.x, y: cfg.y,                  // page coords (icon anchor)
            // Where the icon sits relative to what carries it, so it moves
            // with it (0.5.16): {dx,dy} px from a box's corner, or {fx,fy}
            // fractions of a media element. Absent on older clickers, whose
            // icons stay where they were put, as before.
            rel: cfg.rel || null,
            pin: cfg.pin || null,                // a pinned point's surface (fingerprint)
            pinEl: null,
            placed: cfg.placed ?? false,         // dropped as a pin: may switch spot/thing
            preferSpot: cfg.preferSpot ?? false, // the user chose the spot over the thing
            fp: cfg.fp || null,                  // element fingerprint (live, heals in place)
            fp0: cfg.fp0 ||                      // baseline anchor — never healed
                 (cfg.fp ? JSON.parse(JSON.stringify(cfg.fp)) : null),
            heals: cfg.heals || 0,               // committed corrections, persisted
            lifetime: cfg.lifetime || 0,         // clicks before the current run (F3)
            trust: cfg.trust == null ? null : cfg.trust,   // identity debt (F4)
            ringFull: cfg.ringFull ?? null,      // the element's own identity score (ring)
            ring: null,
            el: null,
            intervalMs: cfg.intervalMs ?? 1000,
            jitterMs: cfg.jitterMs ?? 0,
            stopAfterN: cfg.stopAfterN ?? 0,
            stopAfterMin: cfg.stopAfterMin ?? VALVE_DEFAULT_MIN,
            autoStart: cfg.autoStart ?? false,
            // Set when this clicker's own click was followed immediately by
            // the page unloading. Persisted, because the whole point is that
            // it survives to the next load — that is where the trap springs.
            // Before 0.5.17 the user's own reload or tab close set this, so a
            // stored `true` from then is no evidence at all — and it stuck,
            // because only a start by hand clears it: auto-start stayed dead
            // after the fix (Magnus, 2026-09-24). Flags now carry the rule
            // they were set under, and unmarked ones are dropped.
            trapped: (cfg.trapped && cfg.trapV === TRAP_RULE) || false,
            lastClickAt: 0,
            // Came in through the manager's import, from a bundle that may not
            // be ours. Spent on the first start (see start()), never persisted
            // as spent until it is.
            imported: cfg.imported ?? false,
            // What the picked element was found to do, and whether we are
            // treating it as a one-shot because of it. `nav` is a snapshot
            // taken at pick time — a note about what was true then, not a
            // live reading, which is why it is described and not re-derived.
            nav: plain.nav(cfg.nav),   // clickers saved before the rule are cut on the way in
            navGuard: cfg.navGuard ?? false,
            navCancel: null,
            action: cfg.action ?? "click",       // "click" | "hold"
            holdMs: cfg.holdMs ?? 0,             // "time to press"; 0 = hold until told
            held: null,
            // The second node: {fp, cond, value} or null. Runtime companions
            // (sensorEl, badge, gate state, changes-baseline) never persist.
            // A supplied-but-unusable sensor must NOT become "no watch": keep
            // the raw object, mark sensorBroken, and refuse to click until
            // explicitly cleared or replaced.
            sensor: sensorValid
                ? { fp: cfg.sensor.fp,
                    fp0: cfg.sensor.fp0 || JSON.parse(JSON.stringify(cfg.sensor.fp)),
                    cond: cfg.sensor.cond,
                    value: cfg.sensor.value == null ? "" : String(cfg.sensor.value) }
                : null,
            sensorBroken,
            sensorRaw: sensorBroken ? cfg.sensor : null,
            sensorEl: null, sensorBadge: null, gated: false,
            running: false, count: 0, misses: 0, waited: false,   // waited: the last tick did not click
            status: sensorBroken
                ? "watch condition damaged — clear or re-pick sensor before starting"
                : "idle",
            sad: sensorBroken,
            timer: null, dueAt: 0, go: null, paused: null, unstarted: false,   // see later() and pause()
            widget: null, iconEl: null
        };
        c.color = PALETTE[(c.id - 1) % PALETTE.length];   // stable across reloads
        const preSnap = persist ? null : plain.configOf(serializeClicker(c));
        try {
            clickers.set(c.id, c);
            buildWidget(c);
            syncSensorBadge(c);
        } catch (err) {
            if (c.widget) c.widget.remove();
            if (c.sensorBadge) c.sensorBadge.remove();
            if (clickers.get(c.id) === c) clickers.delete(c.id);
            throw err;
        }
        if (persist) {
            save();
            if (hasChrome && storeState === "ready") queueMicrotask(() => { if (saveTimer && storeState === "ready") saveNow(); });
        } else {
            c._snap = preSnap;
            c._rawSnap = plain.canonJson(plain.configOf(cfg));
            syncLifetime(c);
            if (hasChrome && stillHere()) holdLife();
        }
        if (hasChrome && stillHere()) ensureSessionId();
        return c;
    }

    function rekeyClicker(c, newId) {
        if (clickers.get(c.id) === c) clickers.delete(c.id);
        c.id = newId;
        c.color = PALETTE[(c.id - 1) % PALETTE.length];
        clickers.set(c.id, c);
        rebuildWidget(c);
        if (c.sensorBadge) { c.sensorBadge.remove(); c.sensorBadge = null; }
        syncSensorBadge(c);
    }

    function detachClicker(c) {
        stop(c, "removed");
        if (panelFor === c) { panel.style.display = "none"; panelFor = null; drafts.clear(); }
        if (c.widget) c.widget.remove();
        if (c.sensorBadge) c.sensorBadge.remove();
        clickers.delete(c.id);
    }

    function removeClicker(c) {
        const cid = plain.clickerKey(c), persisted = c._persisted;
        detachClicker(c);
        if (cid) { docClicks.delete(cid); docTraps.delete(cid); }
        if (persisted && cid) pendingOps.push({ op: "remove", cids: [cid] });
        if (hasChrome && storeState === "ready") saveNow(); else save();
        reportBadge();
    }

    // Full config copy — settings, action, even the sensor — with its own
    // id and color. Armed, not running; the status states its lineage.
    function duplicateClicker(src) {
        const d = makeClicker({
            mode: src.mode, x: src.x, y: src.y,
            rel: src.rel ? { ...src.rel } : null,
            pin: src.pin ? JSON.parse(JSON.stringify(src.pin)) : null,
            placed: src.placed, preferSpot: src.preferSpot,
            fp: src.fp ? JSON.parse(JSON.stringify(src.fp)) : null,
            fp0: src.fp0 ? JSON.parse(JSON.stringify(src.fp0)) : null,
            intervalMs: src.intervalMs, jitterMs: src.jitterMs,
            stopAfterN: src.stopAfterN, stopAfterMin: src.stopAfterMin,
            autoStart: src.autoStart, action: src.action, holdMs: src.holdMs,
            nav: src.nav ? JSON.parse(JSON.stringify(src.nav)) : null,
            navGuard: src.navGuard,
            sensor: src.sensorBroken
                ? (() => { try { return JSON.parse(JSON.stringify(src.sensorRaw)); } catch (_) { return src.sensorRaw; } })()
                : (src.sensor ? JSON.parse(JSON.stringify(src.sensor)) : null)
        });
        if (!d.sensorBroken) d.status = `duplicate of #${src.id}`;
        updateIcon(d);
        return d;
    }

    function stopAll() {
        // Reached from the popup's panic button AND the global hotkey.
        // Pending auto-starts count: stopping "all" must include the ones
        // that have not fired yet, or the panic button leaves armed timers
        // behind and the page navigates two seconds after you stopped it.
        for (const c of clickers.values()) {
            if (c.graceTimer) cancelGrace(c);
            if (c.running) stop(c, "stopped by stop-all");
        }
    }

    function startAll(why) {
        commitAll();
        for (const c of clickers.values()) if (!c.running || c.paused) start(c, why);
    }

    function removeAll() {
        const cids = [];
        for (const c of [...clickers.values()]) {
            const cid = plain.clickerKey(c);
            if (c._persisted && cid) cids.push(cid);
            detachClicker(c);
            if (cid) { docClicks.delete(cid); docTraps.delete(cid); }
        }
        if (cids.length) pendingOps.push({ op: "remove", cids });
        if (skipped.length) {
            queueRemoveRaw(skipped.filter(s => s.stored));
            skipped = [];
        }
        panel.style.display = "none"; panelFor = null;
        syncNotice(); reportBadge();
        if (hasChrome && storeState === "ready") saveNow(); else save();
    }

    // ── Pick mode ───────────────────────────────────────────────────────────
    // With a callback: the pick is delivered there instead of creating a
    // clicker (sensor picking rides the exact same golden-outline mode).
    let pickCb = null;
    function enterPickMode(cb, hintText) {
        if (picking) return;
        picking = true;
        pickCb = cb || null;
        pickHint.textContent = hintText ||
            "🖱 pick an element to auto-click — Alt: the exact element · Esc to cancel";
        document.head.appendChild(pickStyle);
        document.documentElement.classList.add("mt-picking");
        pickHint.style.display = "block";
        document.addEventListener("mousemove", pickMove, true);
        document.addEventListener("click", pickClick, true);
        document.addEventListener("keydown", pickKey, true);
        document.addEventListener("keyup", pickKey, true);
    }

    function exitPickMode() {
        picking = false;
        pickCb = null;      // Esc cancels the pick, whoever asked for it
        pickStyle.remove();
        document.documentElement.classList.remove("mt-picking");
        pickHint.style.display = "none";
        hibox.style.display = "none";
        pickCard.style.display = "none"; cardFor = null; pickRaw = null; snapFrom = snapTo = null;
        document.removeEventListener("keyup", pickKey, true);
        document.removeEventListener("mousemove", pickMove, true);
        document.removeEventListener("click", pickClick, true);
        document.removeEventListener("keydown", pickKey, true);
    }

    // ── The pick card (v0.5.18) ─────────────────────────────────────────────
    // Magnus, 2026-09-24: show the border of what the cursor points at, and
    // put the Inspector-like information there. It is the Inspector's one
    // question with a reader — "what am I about to automate?" — asked at the
    // one moment someone is asking it. The always-on narrator failed for the
    // opposite reason: it talked when nobody had asked (ROADMAP, Inspector
    // retirement, step 3). Answer first, three or four lines, warnings only
    // when true, and never "safe": silence here means nothing was SEEN.
    //
    // The border shows what the clicker will BIND to, not the innermost
    // node under the mouse: hovering a building's name in an idle game
    // outlines the whole row, because the row is what gets fingerprinted
    // and clicked. Same rule as a dropped pin (controlAt). Alt takes the
    // exact element. A sensor pick never snaps — it reads what it reads.
    let pickRaw = null, pickAlt = false, cardFor = null, cardAlt = false;
    let snapFrom = null, snapTo = null;
    function pickResolve(raw, alt) {
        if (!raw || raw === host || raw === document.documentElement || raw === document.body)
            return null;
        if (pickCb || alt) return raw;
        if (raw === snapFrom) return snapTo;
        // Cached per hovered node: mousemove fires far more often than the
        // node under it changes.
        snapTo = controlAt(raw) || raw;
        snapFrom = raw;
        return snapTo;
    }
    // The first line as RENDERED. textContent runs a row's pieces together
    // ("Grandma1,234"); innerText keeps the layout's line breaks, and the
    // first line of a row is its name. Only computed when the target changes.
    function nameOf(el) {
        const shown = (el.innerText || el.textContent || "").split("\n")
                        .map(l => l.trim()).find(Boolean) || "";
        const t = el.getAttribute("aria-label") || shown ||
                  el.getAttribute("title") || el.getAttribute("alt") || el.value || "";
        return String(t).replace(/\s+/g, " ").trim().slice(0, 40) || null;
    }
    // How the clicker will find this again after a reload, in the terms
    // refindScored actually uses — so the line is a forecast, not a vibe.
    function foundBy(fp) {
        if (authorId(fp.id)) return { how: "its id", ok: true };
        if (fp.tid) return { how: "its test id", ok: true };
        if (fp.hpath) return { how: "the link it is in", ok: true };
        if (fp.text) {
            let n = 0;
            for (const o of (scopeOf(fp) || document).querySelectorAll(fp.tag))
                if (wordsOf(o) === words(fp.text)) n++;
            if (n <= 1) return { how: "its words, unique on this page", ok: true };
            if (fp.ctx) return { how: `its words and its row (${n} alike here)`, ok: true };
            return { how: `its words, but ${n} alike here — may confuse them`, ok: false };
        }
        return { how: "its place only — fragile across reloads", ok: false };
    }
    function cardLine(text, cls) {
        const d = document.createElement("div");
        d.className = "l" + (cls ? " " + cls : "");
        d.textContent = text;          // textContent: everything here is page-derived
        return d;
    }
    function renderCard(el, raw) {
        const fp = fingerprint(el);
        pickCard.textContent = "";
        const h = document.createElement("div"); h.className = "h";
        const b = document.createElement("b");
        b.textContent = (pickCb ? "👁 " : "🎯 ") + (nameOf(el) || el.tagName.toLowerCase());
        const sel = document.createElement("span"); sel.className = "sel";
        sel.textContent = briefly(el);
        h.append(b, sel);
        pickCard.append(h);
        if (pickCb) {
            pickCard.append(cardLine(`reads “${sensorReading(el).slice(0, 40)}”`));
        } else {
            const ctx = contextOf(el);
            if (ctx) pickCard.append(cardLine(`in the row: ${ctx.said}`));
        }
        const f = foundBy(fp);
        pickCard.append(cardLine(`found again by: ${f.how}`, f.ok ? "" : "warn"));
        if (!pickCb) {
            const n = navIntent(el);
            if (n) pickCard.append(cardLine(`⚠ clicking it ${navSentence(n)}`, "warn"));
            const r = el.getBoundingClientRect();
            const cov = occluder(el, r.left + r.width / 2, r.top + r.height / 2);
            if (cov) pickCard.append(cardLine(
                `⚠ covered by ${briefly(cov)} — the clicker waits while it is`, "warn"));
            if (el !== raw) {
                const foot = document.createElement("div"); foot.className = "foot";
                foot.textContent = `Alt: just the ${briefly(raw)} under the mouse`;
                pickCard.append(foot);
            }
        }
    }
    function placeCard(r) {
        pickCard.style.display = "block";
        const w = pickCard.offsetWidth || 260, h = pickCard.offsetHeight || 80;
        const left = Math.min(Math.max(8, r.left), Math.max(8, innerWidth - w - 8));
        const top = r.bottom + 8 + h <= innerHeight ? r.bottom + 8 : Math.max(8, r.top - h - 8);
        pickCard.style.left = left + "px";
        pickCard.style.top = top + "px";
    }
    function showPick() {
        const el = pickResolve(pickRaw, pickAlt);
        if (!el) { hibox.style.display = "none"; pickCard.style.display = "none"; cardFor = null; return; }
        const r = el.getBoundingClientRect();
        hibox.style.display = "block";
        hibox.style.left   = (r.left + window.scrollX) + "px";
        hibox.style.top    = (r.top + window.scrollY) + "px";
        hibox.style.width  = r.width + "px";
        hibox.style.height = r.height + "px";
        // Fingerprinting on every mousemove would be wasteful; only a new
        // target (or Alt flipping) rebuilds the card.
        if (el !== cardFor || pickAlt !== cardAlt) { renderCard(el, pickRaw); cardFor = el; cardAlt = pickAlt; }
        placeCard(r);
    }

    function pickMove(e) {
        // F2: e.target retargets to the shadow HOST for an open shadow root,
        // so pick mode saw a wrapper where point mode saw the control. The
        // two ways of making a clicker must agree about what is selectable.
        pickRaw = pickTarget(e);
        pickAlt = e.altKey;
        showPick();
    }

    function pickClick(e) {
        e.preventDefault(); e.stopImmediatePropagation();
        const el = pickResolve(pickTarget(e), e.altKey);   // F2; snapped as shown
        const cb = pickCb;              // capture before exit clears it
        exitPickMode();
        if (!el) return;
        if (cb) return cb(el);
        const r = el.getBoundingClientRect();
        // Read the element's navigation intent NOW, while we hold the real
        // element. After this the clicker only has a fingerprint, and a
        // fingerprint cannot be asked where it goes.
        const n = navIntent(el);
        const c = makeClicker({
            mode: "element",
            fp: fingerprint(el),
            nav: n,
            // Default ON where repeating would be destructive. The user can
            // turn it off in the panel — the point is that the dangerous
            // choice is never the silent one.
            navGuard: !!(n && n.guard),
            x: r.right + window.scrollX + 6,
            y: r.top + window.scrollY + 46
        });
        c.el = el;
        c.rel = relOf(el, c.x, c.y);
        setBaseline(c, el);
        save();
        openPanel(c);
    }

    function pickKey(e) {
        if (e.type === "keydown" && e.key === "Escape") { e.preventDefault(); exitPickMode(); return; }
        // Alt flips snapped/exact without waiting for the mouse to move.
        if (e.key === "Alt" && pickRaw) { e.preventDefault(); pickAlt = e.type === "keydown"; showPick(); }
    }

    // ── Persistence: per origin+path, restored armed but NOT running ────────
    // Write safety per route: never overwrite storage until a read for the
    // active storeKey has succeeded and reconciled with any local clickers,
    // and always preserve raw records that failed during restore().
    const CLICK_FLUSH_MS = 30000;
    const FOLDED_KEY = "mtw:folded", DELETED_KEY = "mtw:deleted";
    let docId = plain.newUid();
    const docClicks = new Map(), docTraps = new Map(), otherMtn = new Map(), mtnTouched = new Set();
    const inflightClosedMtn = new Map(), failedClosedMtn = new Map(), pendingOps = [];
    let mtnWritten = false, mtnDirty = false, mtnErr = null, mtnTimer = null, lastMtnFlushAt = 0;
    let sessionId = null, sessionReq = null, mtnWaitingSession = false;
    let mtnInFlight = Promise.resolve();
    let syncHeld = false, heldChanges = [];
    let saveTimer = null;
    let storeState = hasChrome ? "pending" : "ready";   // "pending" | "ready" | "failed" | "corrupt"
    let restoreSeq = 0, editGen = 0, restoreSlots = 0;
    let unsaved = false, storeErr = null, saveErr = null, noticeHidden = false;
    // { raw, id, slot, reason, stored }. `stored` is true only once the record is
    // known to be in storage: the notice may not promise "still saved" without it.
    let skipped = [];
    let writeAttemptSeq = 0;
    const latestAttemptByRoute = new Map(); // routeKey → latest write attemptId
    const pendingByRoute = new Map();       // routeKey → { clickers } (unmerged edits created while not ready)

    const currentMtnKey = () => plain.mtnKey(storeKey, docId);
    function queueRemoveRaw(list) {
        const cids = [], rawSigs = [];
        for (const s of list) {
            const cid = plain.clickerKey(s.raw);
            if (cid) cids.push(cid); else rawSigs.push(plain.canonJson(plain.record(s.raw)));
        }
        if (cids.length || rawSigs.length) pendingOps.push({ op: "remove", cids, rawSigs });
    }
    function syncLifetime(c) {
        const cid = plain.clickerKey(c), mine = cid ? (docClicks.get(cid) || 0) : 0;
        let other = 0;
        if (cid) for (const v of otherMtn.values()) {
            const n = v?.c?.[cid];
            if (typeof n === "number" && Number.isFinite(n) && n > 0) other += n;
        }
        c._docClicks = mine;
        c.lifetime = (c._baseLife || 0) + other + Math.max(0, mine - (c.count || 0));
    }
    function isTrappedInMtn(c) {
        const cid = plain.clickerKey(c), seq = c.trapSeq || 0;
        if (!cid) return false;
        for (const v of otherMtn.values())
            if (v?.t && Object.prototype.hasOwnProperty.call(v.t, cid) && v.t[cid] === seq) return true;
        return false;
    }
    function recordClick(c) {
        c.count++; c._runClicks = (c._runClicks || 0) + 1;
        const cid = plain.clickerKey(c);
        if (cid) { const n = (docClicks.get(cid) || 0) + 1; docClicks.set(cid, n); c._docClicks = n; }
        if (hasChrome) scheduleMtnFlush();
    }
    function retireRunCount(c) {
        const extra = (c.count || 0) - (c._runClicks || 0);
        if (extra > 0) {
            const cid = plain.clickerKey(c);
            if (cid) docClicks.set(cid, (docClicks.get(cid) || 0) + extra);
            if (hasChrome) scheduleMtnFlush();
        }
        c.count = 0; c._runClicks = 0; syncLifetime(c);
    }
    function rotateDocId() {
        docId = plain.newUid();
        docClicks.clear(); docTraps.clear();
        mtnWritten = mtnDirty = mtnWaitingSession = false; lastMtnFlushAt = 0;
        for (const c of clickers.values()) { c.count = 0; c._runClicks = 0; c._docClicks = 0; }
    }
    function sealRoute() {
        clearTimeout(saveTimer); saveTimer = null;
        clearTimeout(mtnTimer); mtnTimer = null;
        const { ops, sentPending, touchedSkipped } = collectDirtyOps(true);
        if (docClicks.size || docTraps.size || ops.length || mtnWritten) {
            flushMtn({ closed: true, ops, sentPending, touchedSkipped });
            rotateDocId();
        }
    }
    function scheduleMtnFlush() {
        if (!hasChrome || !stillHere()) return;
        mtnDirty = true;
        if (storeState !== "ready") return;
        const elapsed = Date.now() - lastMtnFlushAt;
        if (elapsed >= CLICK_FLUSH_MS) { clearTimeout(mtnTimer); mtnTimer = null; flushMtn(); }
        else if (!mtnTimer) mtnTimer = setTimeout(() => { mtnTimer = null; if (mtnDirty) flushMtn(); }, CLICK_FLUSH_MS - elapsed);
    }
    function ensureSessionId() {
        if (sessionId) return Promise.resolve(sessionId);
        if (!hasChrome || !stillHere()) return Promise.resolve(null);
        if (!sessionReq) {
            sessionReq = Promise.resolve(chrome.runtime.sendMessage({ type: "MT_SESSION" }))
                .then(r => (r && typeof r.sid === "string" && r.sid) ? (sessionId = r.sid) : null, () => null)
                .finally(() => { sessionReq = null; });
        }
        return sessionReq;
    }
    function buildMtnPayload({ closed = false, ops = null } = {}) {
        const clicks = {}, traps = {};
        for (const [cid, n] of docClicks) if (n > 0) clicks[cid] = n;
        for (const [cid, seq] of docTraps) traps[cid] = seq;
        const hasC = Object.keys(clicks).length > 0, hasT = Object.keys(traps).length > 0, hasO = !!(ops && ops.length);
        if (!hasC && !hasT && !hasO && !(closed && mtnWritten)) return null;
        const payload = {};
        if (hasC) payload.c = clicks;
        if (hasT) payload.t = traps;
        if (hasO) payload.ops = ops;
        if (closed) payload.closed = true;
        if (sessionId) payload.sid = sessionId;
        return payload;
    }
    function flushMtn({ closed = false, ops = null, sentPending = null, touchedSkipped = null } = {}) {
        if (!hasChrome || !stillHere() || storeState !== "ready") return Promise.resolve();
        clearTimeout(mtnTimer); mtnTimer = null;
        const initial = buildMtnPayload({ closed, ops });
        if (!initial) return mtnInFlight;
        if (!closed && !initial.ops && !mtnDirty && !mtnErr) return mtnInFlight;
        const mk = currentMtnKey();
        const commit = (payload) => {
            if (closed) inflightClosedMtn.set(mk, payload);
            else if (mk === currentMtnKey()) mtnWritten = true;
            const ok = () => {
                inflightClosedMtn.delete(mk);
                if (!closed && mk === currentMtnKey()) mtnWritten = true;
                if (sentPending) for (const op of sentPending) { const i = pendingOps.indexOf(op); if (i !== -1) pendingOps.splice(i, 1); }
                if (touchedSkipped) for (const s of touchedSkipped) s.stored = true;
                failedClosedMtn.delete(mk);
                if (mtnErr && !failedClosedMtn.size && !mtnDirty) { mtnErr = null; syncNotice(); }
            };
            const fail = (err) => {
                inflightClosedMtn.delete(mk);
                if (closed) failedClosedMtn.set(mk, payload); else mtnDirty = true;
                mtnErr = (err && err.message) || "storage write failed"; noticeHidden = false; syncNotice();
            };
            try {
                return Promise.resolve(chrome.storage.local.set({ [mk]: payload })).then(ok, fail);
            } catch (err) { fail(err); return Promise.resolve(); }
        };
        lastMtnFlushAt = Date.now(); mtnDirty = false;
        if (closed || sessionId) {
            mtnInFlight = commit(initial);
            return mtnInFlight;
        }
        if (mtnWaitingSession) return mtnInFlight;
        mtnWaitingSession = true;
        const p = ensureSessionId().then((sid) => {
            mtnWaitingSession = false;
            if (mk !== currentMtnKey() || !stillHere() || storeState !== "ready") return;
            if (!sid) {
                mtnDirty = true; mtnErr = "could not reach Pocket Sand worker"; noticeHidden = false; syncNotice();
                return;
            }
            const latest = buildMtnPayload({ closed: false, ops });
            if (!latest) return;
            clearTimeout(mtnTimer); mtnTimer = null; lastMtnFlushAt = Date.now(); mtnDirty = false;
            return commit(latest);
        });
        mtnInFlight = p;
        return p;
    }
    function retryFailedMtn() {
        return Promise.all([...failedClosedMtn].map(([mk, payload]) =>
            Promise.resolve(chrome.storage.local.set({ [mk]: payload })).then(() => {
                failedClosedMtn.delete(mk);
                if (!failedClosedMtn.size && !mtnDirty) { mtnErr = null; syncNotice(); }
            }, (err) => { mtnErr = (err && err.message) || "storage write failed"; noticeHidden = false; syncNotice(); })));
    }

    function syncNotice() {
        const showFailed = storeState === "failed";
        const showCorrupt = storeState === "corrupt";
        const showSaveErr = !!((unsaved && saveErr) || mtnErr);
        const showSkipped = skipped.length > 0;
        if (!showFailed && !showCorrupt && !showSaveErr && !showSkipped) {
            storeNote.style.display = "none";
            noticeHidden = false;
            return;
        }
        if (noticeHidden) return;
        const parts = [];
        if (showFailed) {
            parts.push(unsaved
                ? "Pocket Sand couldn't read your saved clickers. Your changes on this page aren't saved yet."
                : "Pocket Sand couldn't read your saved clickers. Nothing saved was changed.");
        }
        if (showCorrupt) {
            parts.push(unsaved
                ? "Pocket Sand found saved clicker data it doesn't recognise, so it left it alone. Your changes on this page aren't saved yet."
                : "Pocket Sand found saved clicker data it doesn't recognise, so it left it alone.");
        }
        if (showSaveErr) {
            parts.push("Pocket Sand couldn't save your changes. They're still on this page until saving works again.");
        }
        if (showSkipped) {
            if (skipped.length === 1) {
                const { id, stored } = skipped[0];
                parts.push((id != null
                    ? `Pocket Sand couldn't load clicker #${id}. `
                    : "Pocket Sand couldn't load one of your clickers. ") +
                    (stored ? "It's still saved." : "It isn't saved yet."));
            } else {
                const numbered = skipped.filter(s => s.id != null).map(s => "#" + s.id);
                const list = numbered.length === skipped.length ? ` (${numbered.join(", ")})` : "";
                const kept = skipped.filter(s => s.stored).length;
                parts.push(`Pocket Sand couldn't load ${skipped.length} of your clickers${list}. ` +
                    (kept === skipped.length ? "They're still saved."
                        : kept ? "Some of them aren't saved yet." : "They aren't saved yet."));
            }
        }
        storeNote.querySelector(".sn-msg").textContent = parts.join(" ");
        storeNote.classList.toggle("err", showFailed || showCorrupt || showSaveErr);
        storeNote.querySelector(".sn-discard").style.display =
            (skipped.some(s => s.stored) && storeState === "ready") ? "" : "none";
        storeNote.querySelector(".sn-reset").style.display = showCorrupt ? "" : "none";
        storeNote.style.display = "block";
    }

    function serializeClicker(c) {
        const out = {
            id: c.id, mode: c.mode, x: c.x, y: c.y, fp: c.fp,
            rel: c.rel, pin: c.pin, placed: c.placed, preferSpot: c.preferSpot,
            fp0: c.fp0, heals: c.heals,
            lifetime: c._baseLife || 0,
            trust: c.trust, ringFull: c.ringFull,
            intervalMs: c.intervalMs, jitterMs: c.jitterMs,
            stopAfterN: c.stopAfterN, stopAfterMin: c.stopAfterMin,
            autoStart: c.autoStart, action: c.action, holdMs: c.holdMs,
            trapped: c.trapped, trapV: TRAP_RULE, imported: c.imported,
            nav: c.nav, navGuard: c.navGuard,
            sensor: c.sensorBroken ? c.sensorRaw : c.sensor
        };
        if (c.uid) out.uid = c.uid;
        if (c.trapSeq > 0) out.trapSeq = c.trapSeq;
        return out;
    }

    function collectDirtyOps(forExit = false) {
        const sentPending = pendingOps.slice(), ops = sentPending.slice(), touched = [], touchedSkipped = [];
        for (const c of clickers.values()) {
            const full = serializeClicker(c), cur = plain.configOf(full);
            const base = c._snap || (c._creating && !forExit ? (c._creatingSnap || {}) : null);
            if (!base) {
                ops.push({ op: "create", record: full });
                if (forExit && c._creating) ops.push({ op: "patch", cid: plain.clickerKey(c), fields: cur });
                touched.push({ c, kind: "create", snap: cur, sig: plain.canonJson(cur) });
                continue;
            }
            const fields = {};
            for (const k of new Set([...Object.keys(cur), ...Object.keys(base)]))
                if (plain.canonJson(cur[k]) !== plain.canonJson(base[k])) fields[k] = cur[k];
            if (Object.keys(fields).length) {
                if (fields.trapped === true) fields.trapV = TRAP_RULE;
                ops.push({ op: "patch", cid: plain.clickerKey(c), fields });
                touched.push({ c, kind: "patch", snap: cur, sig: plain.canonJson(cur) });
            }
        }
        for (const s of skipped) {
            if (s.stored) continue;
            if (s.raw && typeof s.raw === "object" && !Array.isArray(s.raw) && !s.raw.uid) {
                s.raw = cloneRecord(s.raw);
                s.raw.uid = plain.newUid();
            }
            ops.push({ op: "create", record: s.raw });
            touchedSkipped.push(s);
        }
        return { ops, touched, touchedSkipped, sentPending };
    }

    function writeStore() {
        if (!hasChrome || !stillHere()) return Promise.resolve();
        if (storeState !== "ready") {
            unsaved = true;
            if (storeState === "failed" || storeState === "corrupt") { noticeHidden = false; syncNotice(); }
            return Promise.resolve();
        }
        const key = storeKey, gen = editGen;
        const attemptId = ++writeAttemptSeq;
        latestAttemptByRoute.set(key, attemptId);
        const { ops, touched, touchedSkipped, sentPending } = collectDirtyOps();
        const onFail = (err) => {
            for (const t of touched) if (t.kind === "create") { t.c._creating = false; t.c._creatingSnap = null; }
            const msg = (err && err.message) || "storage write failed";
            if (storeKey === key && latestAttemptByRoute.get(key) === attemptId) {
                unsaved = true;
                saveErr = msg;
                noticeHidden = false;
                syncNotice();
            }
        };
        if (!ops.length) {
            if (storeKey === key && gen === editGen && latestAttemptByRoute.get(key) === attemptId) {
                unsaved = false; saveErr = null; syncNotice();
            }
            return Promise.resolve();
        }
        for (const t of touched) {
            if (t.kind === "create") { t.c._persisted = true; t.c._creating = true; t.c._creatingSnap = t.snap; }
            (t.c._sentSigs || (t.c._sentSigs = new Set())).add(t.sig);
        }
        try {
            return Promise.resolve(chrome.runtime.sendMessage({ type: "MT_MUTATE", key, ops })).then((res) => {
                if (!res || !res.ok) return onFail(new Error((res && res.err) || "storage write failed"));
                if (typeof res.sid === "string" && res.sid && !sessionId) sessionId = res.sid;
                if (storeKey === key) for (const op of sentPending) {
                    const i = pendingOps.indexOf(op); if (i !== -1) pendingOps.splice(i, 1);
                }
                for (const s of touchedSkipped) s.stored = true;
                const list = Array.isArray(res.list) ? res.list : [];
                const dropped = new Set(res.droppedCreates || []);
                let missingUncreated = false;
                for (const t of touched) {
                    if (t.kind === "create") { t.c._creating = false; t.c._creatingSnap = null; }
                    t.c._sentSigs?.delete(t.sig);
                    if (t.c.uid && dropped.has(t.c.uid)) {
                        if (clickers.get(t.c.id) === t.c) detachClicker(t.c);
                        docClicks.delete(t.c.uid); docTraps.delete(t.c.uid);
                        continue;
                    }
                    const assigned = t.c.uid && res.idMap?.[t.c.uid];
                    if (assigned && t.c.id !== assigned && clickers.get(t.c.id) === t.c) rekeyClicker(t.c, assigned);
                    const rec = list.find(r => plain.clickerKey(r) === plain.clickerKey(t.c));
                    if (rec && attemptId >= (t.c._snapGen || 0)) {
                        const recConf = plain.configOf(rec);
                        t.c._snapGen = attemptId; t.c._snap = recConf;
                        t.c._rawSnap = plain.canonJson(recConf);
                        t.c._baseLife = rec.lifetime || 0; syncLifetime(t.c);
                    } else if (!rec && t.c._snap === null && !t.c._creating && clickers.get(t.c.id) === t.c) {
                        missingUncreated = true;
                    }
                }
                if (!missingUncreated && storeKey === key && gen === editGen && latestAttemptByRoute.get(key) === attemptId) {
                    unsaved = false; saveErr = null;
                }
                if (storeKey === key) syncNotice();
            }, onFail);
        } catch (err) {
            onFail(err);
            return Promise.resolve();
        }
    }

    function save() {
        if (!hasChrome || !stillHere()) return;
        if (clickers.size) holdLife();
        editGen++;
        unsaved = true;
        clearTimeout(saveTimer);
        if (storeState !== "ready") {
            if (storeState === "failed" || storeState === "corrupt") { noticeHidden = false; syncNotice(); }
            return;
        }
        saveTimer = setTimeout(() => { saveTimer = null; writeStore(); }, 200);
    }

    function saveNow() {
        if (!hasChrome) return Promise.resolve();
        clearTimeout(saveTimer);
        saveTimer = null;
        return writeStore();
    }
    // Tab close / navigation destroys the context with debounced saves still
    // queued — the last 200ms of edits would silently vanish. Flush.
    //
    // And catch the exit loop on its way out. If a running auto-start clicker
    // clicked within NAV_ATTRIBUTION_MS of the PAGE starting a navigation,
    // its click is the most likely cause, so mark it. The attribution is a
    // heuristic and it is allowed to lean: a false positive costs one refused
    // auto-start with a stated reason, a false negative costs the user their
    // page.
    //
    // Leaning is not the same as blind, though, and until 0.5.17 it was. The
    // evidence was the unload itself, so the user's OWN reload or tab close
    // counted: any clicker faster than 1.5s is always inside the window, and
    // every one of them was branded trapped and refused on the next load.
    // Magnus, 2026-09-24: "the autostart toggle does nothing, and all
    // clickers pause on reload". The toggle saved fine; this overrode it.
    //
    // The Navigation API tells the two apart. Its `navigate` event fires for
    // navigations the PAGE starts — a link click, a form submit, a script's
    // location.reload() — and not for the reload button, the address bar,
    // or closing the tab (measured in headless Chromium over CDP,
    // 2026-09-24). So the evidence is now "the page navigated right after we
    // clicked", which is what a trap is. Without the API (Chrome < 102) the
    // old, blunter rule stands.
    let pageNavAt = 0;
    if (self.navigation)
        navigation.addEventListener("navigate", () => { pageNavAt = Date.now(); });
    window.addEventListener("pagehide", () => {
        const led = self.navigation ? pageNavAt : Date.now();
        pageNavAt = 0;
        let trapHit = false;
        for (const c of clickers.values()) {
            if ((c.running || c.navFired) && c.autoStart && c.lastClickAt && led) {
                // A link click navigates DURING our click, before lastClickAt is
                // stamped, so the page can lead by a few ms.
                const gap = led - c.lastClickAt;
                if (gap > -100 && gap < NAV_ATTRIBUTION_MS) {
                    c.trapped = true; trapHit = true;
                    const cid = plain.clickerKey(c);
                    if (cid) docTraps.set(cid, c.trapSeq || 0);
                }
            }
            c.navFired = false;
            // Stop running clickers, grace countdowns and held presses before
            // the page enters bfcache so nothing fires immediately on Back.
            if (c.running || c.graceTimer) stop(c, "stopped on page leave");
        }
        if (storeState === "ready") sealRoute();
        if (muteSent && hasChrome && !retired) {
            muteSent = false;
            try { chrome.runtime.sendMessage({ type: "MT_MUTE", on: false }).catch(() => {}); } catch (_) {}
        }
    });
    window.addEventListener("pageshow", (e) => {
        pageNavAt = 0;
        if (!e.persisted) { syncMute(); return; }
        if (!hasChrome) {
            for (const c of clickers.values()) if (!c.running && !c.graceTimer) applyAutoStart(c, true);
            syncMute();
            return;
        }
        const key = storeKey;
        retryFailedMtn();
        readPageAndMtn(key).then(({ armed, present, value }) => {
            if (storeKey !== key) return;
            if (storeState === "ready" || storeState === "corrupt") {
                syncFromStorage(present ? value : undefined);
            }
            for (const c of clickers.values()) {
                if (isTrappedInMtn(c)) c.trapped = true;
                if (!c.running && !c.graceTimer) applyAutoStart(c, armed);
            }
            syncMute();
        }, () => { syncMute(); });
    });

    function rawIdOf(cfg) {
        try {
            return cfg && typeof cfg === "object" && isSafeId(cfg.id) ? cfg.id : null;
        } catch (_) { return null; }
    }

    function applyAutoStart(c, armed) {
        // Opt-in only, and the safety valve still applies: restarting
        // on load is not immortality. The status says what happened.
        if (!c.autoStart) return;
        if (c.sensorBroken) {
            c.sad = true;
            c.status = "auto-start refused — watch condition damaged; clear or re-pick sensor";
            updateIcon(c);
            return;
        }
        if (!armed) {
            c.status = "auto-start held — disarmed from the toolbar popup";
            updateIcon(c);
            return;
        }
        if (c.trapped) {
            // Refused, not silently skipped, and NOT sad: nothing is
            // broken. The clicker is fine and the page is reachable
            // precisely because this fired.
            c.status = "auto-start refused — this clicker navigated " +
                       "away from this page last time. Start it by " +
                       "hand if that was intended.";
            updateIcon(c);
            return;
        }
        // The grace window. An auto-start that fires at document_idle
        // is faster than a hand every time; three seconds is nothing
        // to an idle game and is the difference between a trap and an
        // annoyance. The countdown is shown, because a clicker that
        // sits doing nothing for three seconds with no explanation is
        // the silent fallback this file's header forbids.
        let left = Math.round(AUTOSTART_GRACE_MS / 1000);
        c.status = `auto-starting in ${left}s — click the icon to hold`;
        updateIcon(c);
        c.graceTimer = setInterval(async () => {
            if (--left > 0) {
                c.status = `auto-starting in ${left}s — click the icon to hold`;
                updateIcon(c);
                return;
            }
            clearInterval(c.graceTimer);
            const wait = pauseInForce() ||
                (window !== window.top && await pauseInTopFrame());
            if (!c.graceTimer) return;   // held or removed while the top frame answered
            c.graceTimer = null;
            c.awaitingPage = true;       // see LOAD_PATIENCE_MS
            (wait ? startPaused : start)(c, "auto-started on page load");
        }, 1000);
    }

    function cloneRecord(cfg) {
        if (!cfg || typeof cfg !== "object") return cfg;
        try {
            if (typeof structuredClone === "function") return structuredClone(cfg);
        } catch (_) {}
        try {
            return JSON.parse(JSON.stringify(cfg));
        } catch (_) {
            return cfg;
        }
    }

    function restoreRecord(cfg, slot, armed, allowAutoStart) {
        let c = null;
        const prevGen = editGen, prevUnsaved = unsaved, hadTimer = !!saveTimer;
        try {
            const copy = cloneRecord(cfg);
            c = makeClicker(copy, { persist: false, slot });
            // The page may have loaded at another size than it was left
            // at; put the icon back on its target before anyone looks.
            follow(c);
            if (allowAutoStart) applyAutoStart(c, armed);
            return { ok: true, c };
        } catch (err) {
            if (c) {
                if (c.graceTimer) { clearInterval(c.graceTimer); c.graceTimer = null; }
                if (c.widget) c.widget.remove();
                if (c.sensorBadge) c.sensorBadge.remove();
                if (clickers.get(c.id) === c) clickers.delete(c.id);
            }
            if (editGen > prevGen) {
                editGen = prevGen;
                unsaved = prevUnsaved;
                if (!hadTimer && saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
            }
            const id = rawIdOf(cfg);
            if (id != null) advanceNextId(id);
            console.warn("[Pocket Sand] skipped clicker on restore (kept in storage):", err);
            return { ok: false, raw: cfg, id, slot, reason: (err && err.message) || String(err) };
        }
    }

    async function readPageAndMtn(key) {
        let readKeys = [key, ARM_KEY], mtnKeys = [];
        if (typeof chrome.storage.local.getKeys === "function") {
            const allKeys = await chrome.storage.local.getKeys();
            mtnKeys = allKeys.filter(k => plain.isMtnFor(k, key));
            if (mtnKeys.length || inflightClosedMtn.size || failedClosedMtn.size)
                readKeys = [key, ARM_KEY, FOLDED_KEY, DELETED_KEY, ...mtnKeys];
        }
        const got = await chrome.storage.local.get(readKeys);
        const armed = got[ARM_KEY] !== false;
        const present = Object.prototype.hasOwnProperty.call(got, key) && got[key] !== undefined;
        let value = got[key];
        if (storeKey === key) {
            const folded = new Set(Array.isArray(got[FOLDED_KEY]) ? got[FOLDED_KEY] : []);
            const deleted = new Set(Array.isArray(got[DELETED_KEY]) ? got[DELETED_KEY] : []);
            const pendingMtnOps = [], seenMk = new Set();
            let needFold = false;
            const mine = currentMtnKey();
            for (const mk of mtnKeys) {
                if (mk === mine) continue;
                seenMk.add(mk);
                const p = plain.parseMtnKey(mk), v = got[mk];
                if (v === null || (v && typeof v === "object" && v.closed)) needFold = true;
                if (!v || typeof v !== "object" || (p && folded.has(p.docId))) continue;
                if (!mtnTouched.has(mk)) otherMtn.set(mk, v);
                if (Array.isArray(v.ops) && v.ops.length) pendingMtnOps.push(...v.ops);
            }
            for (const map of [inflightClosedMtn, failedClosedMtn]) {
                for (const [mk, v] of map) {
                    if (seenMk.has(mk) || !plain.isMtnFor(mk, key)) continue;
                    seenMk.add(mk);
                    otherMtn.set(mk, v);
                    if (Array.isArray(v.ops) && v.ops.length) pendingMtnOps.push(...v.ops);
                }
            }
            if (pendingMtnOps.length && (!present || Array.isArray(value))) {
                const proj = plain.applyOps(present, value, pendingMtnOps, deleted);
                if (proj.ok) value = proj.list;
            }
            if (needFold) try { chrome.runtime.sendMessage({ type: "MT_FOLD", key }).catch(() => {}); } catch (_) {}
        }
        return { armed, present: value !== undefined, value };
    }

    function handleStorageChanged(ch, area) {
        if (area !== "local") return;
        if (ch[SOUND_KEY]) { soundOff = ch[SOUND_KEY].newValue === "off"; syncMute(); }
        if (ch[ARM_KEY] && ch[ARM_KEY].newValue === false) {
            for (const c of clickers.values()) {
                if (c.graceTimer) {
                    clearInterval(c.graceTimer); c.graceTimer = null;
                    c.status = "auto-start held — disarmed from the toolbar popup";
                    updateIcon(c);
                }
            }
        }
        let mtnChanged = false;
        const mine = currentMtnKey();
        for (const [k, v] of Object.entries(ch)) {
            if (k === mine || !plain.isMtnFor(k, storeKey)) continue;
            mtnTouched.add(k);
            if (v && v.newValue && typeof v.newValue === "object") otherMtn.set(k, v.newValue);
            else otherMtn.delete(k);
            mtnChanged = true;
        }
        if (ch[storeKey]) {
            syncFromStorage(ch[storeKey].newValue);
        } else if (mtnChanged && storeState === "ready") {
            for (const c of clickers.values()) {
                syncLifetime(c);
                if (isTrappedInMtn(c)) c.trapped = true;
            }
            reportBadge();
            if (panelFor) refreshPanel(panelFor);
        }
    }

    function syncFromStorage(incoming) {
        if (incoming !== undefined && !Array.isArray(incoming)) {
            storeState = "corrupt"; storeErr = "unexpected data format in storage (not a list)";
            noticeHidden = false; syncNotice(); return;
        }
        const list = incoming || [];
        if (storeState === "corrupt") { storeState = "ready"; storeErr = null; }
        if (storeState !== "ready") return;
        const liveByKey = new Map();
        for (const c of clickers.values()) { const cid = plain.clickerKey(c); if (cid) liveByKey.set(cid, c); }
        const keepKeys = new Set(), keepSigs = new Set();
        const bySlot = list.map((cfg, slot) => {
            const cid = plain.clickerKey(cfg);
            if (cid) keepKeys.add(cid);
            else keepSigs.add(plain.canonJson(plain.record(cfg)));
            return { cfg, cid, slot };
        });
        for (const c of [...clickers.values()]) {
            const cid = plain.clickerKey(c);
            if (c._snap !== null && (!cid || !keepKeys.has(cid))) {
                detachClicker(c);
                if (cid) { docClicks.delete(cid); docTraps.delete(cid); }
            }
        }
        const incomingIds = new Set(list.map(rawIdOf).filter(x => x != null));
        for (const c of [...clickers.values()])
            if (c._snap === null && !keepKeys.has(plain.clickerKey(c)) && incomingIds.has(c.id))
                rekeyClicker(c, allocateId(null, incomingIds));
        const deleting = new Set();
        for (const op of pendingOps) if (op.op === "remove") for (const k of op.cids || []) deleting.add(k);
        const prevSkipped = skipped, unsavedSkipped = prevSkipped.filter(s => !s.stored);
        const prevSkippedByKey = new Map(), prevSkippedBySig = new Map();
        for (const s of prevSkipped) {
            const sk = plain.clickerKey(s.raw), sig = plain.canonJson(plain.record(s.raw));
            if (sk) prevSkippedByKey.set(sk, { s, sig });
            else prevSkippedBySig.set(sig, s);
        }
        skipped = [];
        const seen = new Set();
        for (const { cfg, cid, slot } of bySlot) {
            const rid = rawIdOf(cfg);
            if (rid != null) advanceNextId(rid);
            if (cid && deleting.has(cid)) continue;
            const live = cid && !seen.has(cid) ? liveByKey.get(cid) : null;
            let wasActive = false;
            if (live && clickers.get(live.id) === live) {
                if (rid != null && live.id !== rid) rekeyClicker(live, rid);
                const cfgConf = plain.configOf(cfg), cfgSig = plain.canonJson(cfgConf);
                const liveConf = plain.configOf(serializeClicker(live)), liveSig = plain.canonJson(liveConf);
                live._slot = slot; live._baseLife = typeof cfg.lifetime === "number" && Number.isFinite(cfg.lifetime) ? cfg.lifetime : 0;
                const ownEcho = !!live._sentSigs?.has(cfgSig);
                if (cfgSig === liveSig || cfgSig === live._rawSnap || (live._snap && cfgSig === plain.canonJson(live._snap)) || ownEcho) {
                    if (cfgSig === liveSig) { live._snap = liveConf; live._rawSnap = cfgSig; }
                    else if (ownEcho) { live._sentSigs.delete(cfgSig); live._snap = cfgConf; live._rawSnap = cfgSig; }
                    syncLifetime(live);
                    if (isTrappedInMtn(live)) live.trapped = true;
                    seen.add(cid); continue;
                }
                wasActive = !!(live.running || live.graceTimer);
                detachClicker(live);
            }
            const rawSig = plain.canonJson(plain.record(cfg));
            const prevSkip = cid ? prevSkippedByKey.get(cid) : null;
            const reusedSkip = (prevSkip && prevSkip.sig === rawSig) ? prevSkip.s
                : (!cid ? prevSkippedBySig.get(rawSig) : null);
            if (reusedSkip) {
                reusedSkip.slot = slot; reusedSkip.stored = true;
                skipped.push(reusedSkip);
                if (cid) seen.add(cid);
                continue;
            }
            const res = restoreRecord(cfg, slot, false, false);
            if (res.ok) {
                if (isTrappedInMtn(res.c)) res.c.trapped = true;
                if (wasActive && !res.c.sensorBroken) { res.c.status = "stopped — changed in another tab"; updateIcon(res.c); }
                if (cid) seen.add(cid);
            } else { res.stored = true; skipped.push(res); noticeHidden = false; }
        }
        for (const s of unsavedSkipped) {
            const cid = plain.clickerKey(s.raw);
            if ((cid && (keepKeys.has(cid) || deleting.has(cid))) ||
                (!cid && keepSigs.has(plain.canonJson(plain.record(s.raw))))) continue;
            skipped.push(s);
        }
        for (let i = pendingOps.length - 1; i >= 0; i--) {
            const op = pendingOps[i];
            if (op.op === "remove" && !(op.cids || []).some(k => keepKeys.has(k)) && !(op.rawSigs || []).some(s => keepSigs.has(s)))
                pendingOps.splice(i, 1);
            else if (op.op === "removePage" && !list.length) pendingOps.splice(i, 1);
        }
        restoreSlots = list.length;
        if (!saveTimer && !pendingOps.length && !collectDirtyOps().ops.length) { unsaved = false; saveErr = null; }
        syncNotice(); reportBadge();
        if (panelFor) refreshPanel(panelFor);
    }

    async function restore() {
        if (!hasChrome) return;
        const seq = ++restoreSeq, key = storeKey;
        if (storeState !== "ready") storeState = "pending";
        otherMtn.clear(); mtnTouched.clear();
        let armed, list;
        try {
            const got = await readPageAndMtn(key);
            if (seq !== restoreSeq || storeKey !== key) return;
            armed = got.armed;
            if (got.present && !Array.isArray(got.value)) {
                storeState = "corrupt";
                storeErr = "unexpected data format in storage (not a list)";
                noticeHidden = false;
                syncNotice();
                return;
            }
            list = got.present ? got.value : [];
        } catch (err) {
            if (seq !== restoreSeq || storeKey !== key) return;
            storeState = "failed";
            storeErr = (err && err.message) || "storage unavailable";
            noticeHidden = false;
            syncNotice();
            return;
        }
        // Reconcile any local clickers created while storage was pending/failed:
        // preserve stored IDs and move colliding local clickers to fresh IDs.
        const storedIds = new Set();
        for (const cfg of list) {
            const rid = rawIdOf(cfg);
            if (rid != null) { storedIds.add(rid); advanceNextId(rid); }
        }
        for (const lc of [...clickers.values()]) advanceNextId(lc.id);
        for (const s of skipped) if (s.id != null) advanceNextId(s.id);
        for (const lc of [...clickers.values()])
            if (storedIds.has(lc.id)) rekeyClicker(lc, allocateId(null, storedIds));
        for (const s of skipped) {
            if (s.id == null || !storedIds.has(s.id)) continue;
            s.id = allocateId(null, storedIds);
            if (s.raw && typeof s.raw === "object") {
                s.raw = cloneRecord(s.raw);
                s.raw.id = s.id;
            }
        }

        // Isolate every record: one failing clicker must never abort later ones
        // or drop itself from storage.
        for (const cfg of list) {
            const res = restoreRecord(cfg, restoreSlots++, armed, false);
            if (!res.ok) {
                res.stored = true;      // it was just read from there
                skipped.push(res);
                noticeHidden = false;
            } else {
                if (isTrappedInMtn(res.c)) res.c.trapped = true;
                applyAutoStart(res.c, armed);
            }
        }
        storeState = "ready";
        storeErr = null;
        if (unsaved || saveTimer || pendingOps.length) saveNow();
        if (hasChrome && (mtnDirty || docClicks.size)) flushMtn();
        syncNotice();
    }

    async function retryStorage() {
        noticeHidden = false;
        if (storeState !== "ready") return restore();
        if (skipped.length) {
            const pending = skipped;
            skipped = [];
            for (const s of pending) {
                const res = restoreRecord(s.raw, s.slot, false, false);
                if (!res.ok) { res.stored = s.stored; skipped.push(res); }
                else if (res.c) {
                    if (!s.stored) { res.c._snap = null; res.c._rawSnap = null; res.c._persisted = false; }
                    if (!res.c.sensorBroken) {
                        res.c.status = "recovered after retry";
                        updateIcon(res.c);
                    }
                }
            }
        }
        if (failedClosedMtn.size) retryFailedMtn();
        if (hasChrome && (mtnDirty || mtnErr)) flushMtn();
        if (unsaved || saveErr || pendingOps.length) saveNow();
        syncNotice();
    }

    // Cancelling the grace is the same gesture as pausing a running clicker,
    // so it belongs wherever a clicker is stopped rather than in the icon
    // handler alone — a grace timer that outlives a REMOVE would auto-start a
    // clicker that no longer exists.
    function cancelGrace(c) {
        if (!c.graceTimer) return false;
        clearInterval(c.graceTimer); c.graceTimer = null;
        c.status = "auto-start held";
        updateIcon(c);
        return true;
    }

    // ── SPA routes: same document, new page ─────────────────────────────────
    // pushState navigation never re-runs a content script, so without this
    // the storage key goes stale and route-A clickers keep marching over
    // route B. On route change: flush the old key, tear down widgets
    // (releasing any held buttons), re-key, restore the new route's set.
    let currentPath = location.pathname;

    function teardownWidgets() {
        for (const c of [...clickers.values()]) {
            stop(c, "route changed");
            if (c.widget) c.widget.remove();
            if (c.sensorBadge) c.sensorBadge.remove();
            clickers.delete(c.id);
        }
        clearTimeout(saveTimer); saveTimer = null;
        skipped = []; restoreSlots = 0;
        panel.style.display = "none"; panelFor = null;
        reportBadge();      // the new route starts its count from zero
    }

    function onRouteChange(forcedPath) {
        const path = forcedPath ?? location.pathname;
        if (path === currentPath) return;
        if (storeState === "ready") {
            sealRoute();
            pendingOps.length = 0;
            pendingByRoute.delete(storeKey);
        } else if (unsaved && (clickers.size || skipped.length)) {
            // Leaving before this route's read completed: retain unpersisted
            // clickers (including any that failed to rebuild into skipped)
            // keyed to the old route so returning reconciles them, and never
            // flush them onto the new route.
            pendingByRoute.set(storeKey, {
                clickers: [
                    ...[...clickers.values()].map(serializeClicker),
                    ...skipped.map(s => cloneRecord(s.raw))
                ]
            });
        } else {
            pendingByRoute.delete(storeKey);
        }
        currentPath = path;
        teardownWidgets();
        otherMtn.clear(); mtnTouched.clear(); pendingOps.length = 0;
        storeKey = "mt:" + location.origin + path;
        storeState = hasChrome ? "pending" : "ready";
        storeErr = null; saveErr = null; unsaved = false; noticeHidden = false;
        const stashed = pendingByRoute.get(storeKey);
        if (stashed && stashed.clickers.length) {
            pendingByRoute.delete(storeKey);
            for (const cfg of stashed.clickers) {
                const res = restoreRecord(cfg, Infinity, false, false);
                if (!res.ok) skipped.push(res);
                else { res.c._snap = null; res.c._rawSnap = null; res.c._persisted = false; }
            }
            editGen++;
            unsaved = true;
        }
        syncNotice();
        restore();
    }

    if (self.navigation)                 // Navigation API, Chrome 102+
        navigation.addEventListener("currententrychange", () => onRouteChange());

    // ── Message bus ─────────────────────────────────────────────────────────
    function handleMessage(msg, _sender, sendResponse) {
        // The background routes context-menu messages to the exact frame the
        // user right-clicked in (all_frames), so lastCtx here is always the
        // fresh, frame-local position.
        switch (msg && msg.type) {
            case "MT_PLACE": {
                // Point clickers skipped navigation analysis entirely, so the
                // SAME link got a warning and a one-shot guard when picked as
                // an element, and nothing whatsoever when an icon was dropped
                // on it — the gentler of the two gestures was the unprotected
                // one, and it is the one a new user reaches for. Found
                // 2026-08-21 by reading a stored point clicker with nav:null
                // sitting on a page that had navigated itself away.
                //
                // A coordinate is not blind: whatever is under it right now is
                // exactly what this clicker will click. Ask it the same
                // question we ask a picked element, and let the answer be
                // wrong later in the same way an element clicker's is — a
                // snapshot of what was true at pick time, which is what `nav`
                // has always been.
                //
                // Since 0.5.16 the drop is AIMED (see aimAt): on a control it
                // becomes an element clicker, on a surface a pinned point, on
                // the bare page the coordinate it always was.
                const pt = lastCtx || (window.__MT_LAST_CTX
                    ? { x: window.__MT_LAST_CTX.pageX, y: window.__MT_LAST_CTX.pageY }
                    : null);
                if (!pt) {
                    enterPickMode(null, "Pocket Sand just loaded on this tab — click what to auto-click (Esc to cancel)");
                    break;
                }
                const a = aimAt(pt.x, pt.y);
                const c = makeClicker({ mode: a.mode, x: pt.x, y: pt.y,
                                        fp: a.fp, rel: a.rel, pin: a.pin, placed: true,
                                        nav: a.nav, navGuard: !!(a.nav && a.nav.guard) });
                c.el = a.el || null; c.pinEl = a.pinEl || null;
                setBaseline(c, c.el);
                openPanel(c);
                break;
            }
            case "MT_PICK":
                enterPickMode();
                break;
            case "MT_START_ALL":
                startAll("started by hotkey");
                break;
            case "MT_STOP_ALL":
                stopAll();
                break;
            case "MT_REMOVE_ALL":
                removeAll();
                break;
            case "MT_JAR":               // the top frame heard it directly
                if (window !== window.top) jarPointing(!!msg.on);
                break;
            case "MT_JAR_NOTE":          // a frame's paused clickers came or went
                if (msg.on) setElsewhere(true); else askFrames();
                break;
            case "MT_JAR_RESTART":
                restartPaused();
                break;
            case "MT_WAITING":
                break;
            default:
                return;
        }
        sendResponse({
            waiting: pauseInForce(),
            count: clickers.size,
            running: [...clickers.values()].filter(c => c.running).length
        });
        return true;
    }
    if (hasChrome && chrome.runtime.onMessage)
        chrome.runtime.onMessage.addListener(handleMessage);

    if (document.prerendering) {
        // Chrome speculatively prerenders pages the user may never open; an
        // auto-started clicker must not fire into an invisible document.
        document.addEventListener("prerenderingchange", () => restore(), { once: true });
    } else {
        restore();
    }

    // Test hook. Content scripts run in an isolated world, so real pages
    // never see this; the harness (which loads us as a plain script) does.
    window.__MT = {
        version: "0.5.26",
        clickers, makeClicker, removeClicker, duplicateClicker,
        start, stop, stopAll, startAll, removeAll, save,
        enterPickMode, exitPickMode, fingerprint, refind, handleMessage,
        _routeChange: onRouteChange,
        _setCtx: (x, y) => { lastCtx = x == null ? null : { x, y }; },
        _parseNum: parseNum,
        _navIntent: navIntent,
        _navSentence: navSentence,
        _refindScored: refindScored,
        _agreement: agreement,
        _contextOf: contextOf,
        _aimAt: aimAt,
        _switchAim: switchAim,
        _reaimAfterDrag: reaimAfterDrag,
        _describeSurface: describeSurface,
        _syncSensorBadge: syncSensorBadge,
        _retryStorage: retryStorage,
        _flushClicks: () => flushMtn(),
        _flushAll: () => Promise.all([flushMtn(), saveNow()]),
        _holdSync: (on) => {
            syncHeld = !!on;
            if (!syncHeld) {
                const q = heldChanges.splice(0);
                for (const [ch, area] of q) handleStorageChanged(ch, area);
            }
        },
        _storeState: () => ({ state: storeState, unsaved: unsaved || mtnDirty || !!failedClosedMtn.size,
                              skipped: skipped.length, err: storeErr, saveErr: saveErr || mtnErr }),
        get picking() { return picking; }
    };
})();
