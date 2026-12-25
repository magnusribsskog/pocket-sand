// ============================================================================
// Pocket Sand — Piercer · content script  (SPIKE — information, not product)
//
// THE IDEA, in one line: invisible layers stop catching clicks while you
// point at them, so the click lands on the thing you can actually see.
//
// WHY HOVER AND NOT CLICK. You cannot peel during a click. By the time a
// mousedown reaches capture phase the browser has already hit-tested it;
// changing pointer-events does not retarget an event in flight, so a
// peel-on-click design necessarily eats the first click. Peeling on HOVER
// means the layer is already transparent when the user presses, and the
// click that follows is the browser's own — isTrusted, framework state
// intact, no synthetic MouseEvent anywhere near it. This is the whole
// reason the feature is viable.
//
// WHY FREEZE EXISTS (v0.2, Magnus, 2026-07-23). A hover-driven tool has a
// design defect built into its premise: the state is destroyed by the act
// of reaching for anything that reports it. Moving toward the readout
// changes what is under the pointer, so the readout you arrive at is never
// the readout you set out for. The first build put a copy button in the
// HUD, which was unreachable by construction. So: `f` freezes everything,
// and the keys do the work the mouse cannot.
//
// DOCTRINE CARRIED OVER FROM THE SUITE:
//  - Nothing silent. A tool that quietly reroutes clicks is a silent
//    fallback, which is doctrine 1's exact prohibition. So arming is
//    ANNOUNCED: a ring at the cursor, an outline on the element that will
//    now receive the click, and a readout naming every layer pierced.
//    If the announcement is off, the piercing is off. They ship together.
//  - Transient by default. We peel what is under the cursor, now, and
//    restore the moment it isn't. Nothing accumulates. (Freeze suspends
//    the "now", it does not suspend the restoring.)
//  - A PRESENTATIONAL CHOICE IS A CLAIM (doctrine 7, 2026-07-23). Every
//    rule this suite had governed what the tool SAYS. The dove is not a
//    proposition; a colour is not a proposition; so both slipped past all
//    six. This build shipped "your click lands on X" in green, on pages
//    actively trying to rob the user, and green means SUCCESS to a human
//    before it means anything else. Palette now: teal = this one / live,
//    gold = held, orange = pierced, grey = chrome. No green anywhere.
//    Colour may encode correspondence. It may not encode approval.
//  - Read-only except one document-level stylesheet, fully restored on
//    stop, on Esc, and on unload.
//  - No network. ONE permission, "storage", holding ONE boolean: whether
//    the legend is shown. Deliberately chrome.storage.local and NOT
//    window.localStorage — the latter is the PAGE's storage, per-origin,
//    which would mutate site state and announce our presence to every
//    page we touch. Nothing about the user's browsing is stored, here or
//    anywhere; the field log lives in memory and dies with the page.
//
// WHAT A SPIKE IS FOR. Its output is not behaviour, it is EVIDENCE. So the
// diagnosis records every layer it considered and which predicate stopped
// it — not merely what it did. A log that shows only the decision cannot
// tell you why the decision was wrong, and calibrating from anecdote is
// how we got the argument this spike was built to settle.
//
// DELIBERATELY NOT SHARED WITH INSPECTOR. isVisibleish and friends are
// re-typed here rather than imported. A spike whose job is to produce
// information must be free to diverge; sharing a detector would mean a
// misbehaviour could be Inspector's fault, and then we learn nothing.
//
// KNOWN COMPROMISE, stated up front: Inspector peels by generated CSS
// selector and only tags elements as a fallback. That is right for a
// deliberate, long-lived peel; it is wrong here, where the peel set is
// recomputed on every pointer move. So Piercer uses ONE static rule and
// a data attribute. It is page-visible. That is a real cost and it is the
// spike's answer to a real constraint — flagged for reintegration.
// ============================================================================

(() => {
    "use strict";
    if (window.__MTP_LOADED) return;
    window.__MTP_LOADED = true;

    const hasChrome = typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage;

    const VERSION    = "0.8.0";
    const MAX_RUN    = 12;    // layers pierced at one point, bounded
    const MAX_REPORT = 14;    // layers recorded in a diagnosis
    const ROOT_SCALE = 0.9;   // ≥ this much of the viewport = page background
    const LOG_MAX    = 200;   // field notes kept in memory, nowhere else

    // ── Our own UI lives in a shadow root; page CSS cannot touch it ─────────
    const host = document.createElement("div");
    host.id = "pocket-sand-piercer-root";
    (window.__PS_HOSTS ||= new WeakSet()).add(host);
    host.style.cssText =
        "position:absolute;top:0;left:0;width:0;height:0;overflow:visible;" +
        "z-index:2147483647;pointer-events:none;";
    const root = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
        * { box-sizing: border-box; margin: 0; padding: 0; }
        .ring {
            position: fixed; width: 34px; height: 34px; margin: -17px 0 0 -17px;
            border: 2px solid #00d2d3; border-radius: 50%;
            box-shadow: 0 0 12px rgba(0,210,211,.8), inset 0 0 8px rgba(0,210,211,.4);
            display: none; pointer-events: none;
            animation: mtp-pulse 1s ease-in-out infinite;
        }
        /* Frozen: the ring stops breathing and goes square-shouldered, so
           "held" is legible at a glance without reading a word. */
        .ring.frozen {
            animation: none; border-radius: 4px; border-color: #ffda65;
            box-shadow: 0 0 12px rgba(255,218,101,.8);
        }
        @keyframes mtp-pulse {
            0%,100% { transform: scale(1);    opacity: 1;  }
            50%     { transform: scale(1.25); opacity: .55; }
        }
        /* The element that will now receive the click. The promise the
           tool is making, drawn on the thing it is promising about. */
        .target {
            position: absolute; display: none; pointer-events: none;
            border: 2px solid #00d2d3; background: rgba(0,210,211,.10);
            border-radius: 2px;
        }
        .target.frozen { border-color: #ffda65; background: rgba(255,218,101,.10); }
        @media (prefers-reduced-motion: reduce) { .ring { animation: none; } }
        .hud {
            --accent: #00d2d3;
            position: fixed; left: 10px; bottom: 10px; width: min(420px, 100vw - 20px);
            max-height: calc(100vh - 20px); overflow: hidden; display: none;
            background: #191c26; color: #f6f6fa; border: 1px solid #555969;
            border-top: 3px solid var(--accent); border-radius: 14px; padding: 12px 14px;
            font: 13px/1.45 "Segoe UI", system-ui, sans-serif; text-align: left; direction: ltr;
            letter-spacing: normal; text-transform: none; overflow-wrap: anywhere;
            box-shadow: 0 8px 32px #0005; pointer-events: none;
        }
        .hud.frozen { --accent: #ffda65; }
        .hud header { display: flex; align-items: center; gap: 8px; font-size: 15px; }
        .hud b { color: var(--accent); }
        .hud small { margin-left: auto; color: #b3b8ca; font-size: 12px; }
        .hud .row { margin-top: 3px; }
        .hud .pierced { color: #ffad65; font: 12px/1.4 monospace;
                        overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        /* NOT green. Green is read as a verdict before it is read as a
           colour — the same failure as Inspector's dove, which retired
           affirmative certification and then rendered the null result as
           a bird meaning peace. This row and the outline drawn on the page
           are the SAME element, so they share a colour: teal encodes
           CORRESPONDENCE, which is a true thing a word says worse. It does
           not encode approval. (Doctrine 7, earned 2026-07-23 when Magnus
           asked whether we had made awful pages look better than they are.
           We had. It was a hex value.) */
        .hud .lands { color: var(--accent); font-weight: 650; }
        .hud .stopped, .hud .disclaim { color: #c1c6d6; font-weight: 400; }
        .hud .disclaim { margin: 2px 0 8px; }
        .hud .flash { color: #bbaaff; }
        .hud .keys, .hud .legend {
            margin-top: 10px; border-top: 1px solid #3c4050; padding-top: 9px;
            color: #c1c6d6; font-size: 12px;
        }
        .hud .keys { display: flex; flex-wrap: wrap; gap: 6px 13px; }
        .hud kbd { display: inline-block; min-width: 18px; text-align: center;
                   border-radius: 4px; background: #35394b; color: white;
                   padding: 2px 4px; font: bold 12px monospace; }
        .hud .legend { display: grid; grid-template-columns: auto 1fr; gap: 3px 12px; }
        .hud dt { font-weight: 650; color: #f6f6fa; }
        .hud .live { color: #00d2d3; }
        .hud .held { color: #ffda65; }
        .hud .layer { color: #ffad65; }
        .hud .sub, .hud .lh { grid-column: 1 / -1; }
        .hud .lh { margin-top: 5px; color: #bbaaff; font-weight: 700; }
        /* This panel is click-through. Keep the live readout and keys first
           since a reader cannot scroll it on a short page. */
        @media (max-height: 595px), (max-width: 439px) {
            .hud { padding: 8px 10px; }
            .hud .legend { gap: 1px 8px; }
            .hud .extra { display: none; }
        }
    `;
    root.appendChild(style);

    const ring   = document.createElement("div"); ring.className   = "ring";
    const target = document.createElement("div"); target.className = "target";
    const hud    = document.createElement("div"); hud.className    = "hud";
    root.append(ring, target, hud);

    // One static rule, attached only while something is actually pierced.
    // Detaching this element is how probe() gets ground truth (see below).
    const peelStyle = document.createElement("style");
    peelStyle.textContent = `[data-mtp-peel] { pointer-events: none !important; }`;

    // Armed cursor — the announcement of last resort, present even if our
    // shadow UI is somehow occluded.
    const cursorStyle = document.createElement("style");
    cursorStyle.textContent =
        "html.mtp-armed, html.mtp-armed * { cursor: cell !important; }";

    // ── State ───────────────────────────────────────────────────────────────
    let active    = false;    // piercing mode on?
    let frozen    = false;    // state held still for reading/copying?
    let peeled    = [];       // elements currently transparent
    let lastXY    = null;
    let pending   = false;    // rAF scheduled?
    let lastDiag  = null;     // the most recent diagnosis (armed or not)
    let flash     = null;     // transient HUD confirmation line
    let legendOn  = true;     // default ON until storage says otherwise
    const log     = [];       // field notes

    // ── The legend preference ───────────────────────────────────────────────
    // One boolean, extension-scoped. Default true on every path, including
    // every failure path: a legend that vanishes because storage hiccuped
    // would leave the readout unexplained, which is the exact state this
    // exists to prevent. Failing toward "explained" is the only safe way
    // for this particular switch to fail.
    const LEGEND_KEY = "mtpLegend";
    const canStore = hasChrome && chrome.storage && chrome.storage.local;

    if (canStore) {
        try {
            chrome.storage.local.get({ [LEGEND_KEY]: true }, (v) => {
                if (chrome.runtime.lastError) return;      // keep the default
                legendOn = v[LEGEND_KEY] !== false;
                if (active) renderHud();
            });
            // all_frames means several copies of this script per tab, plus
            // other tabs. Toggling in one must not leave the others stale.
            chrome.storage.onChanged.addListener((ch, area) => {
                if (area !== "local" || !ch[LEGEND_KEY]) return;
                legendOn = ch[LEGEND_KEY].newValue !== false;
                if (active) renderHud();
            });
        } catch (_) { /* no storage here — the default stands */ }
    }

    function setLegend(on) {
        legendOn = on;
        renderHud();
        if (canStore) {
            try { chrome.storage.local.set({ [LEGEND_KEY]: on }); }
            catch (_) { /* it just won't persist; it still toggled */ }
        }
    }

    // ── Visibility: "would a human know this layer is here?" ────────────────
    function colorAlpha(color) {
        if (!color) return 0;
        const s = color.trim().toLowerCase();
        if (s === "transparent") return 0;
        const m = s.match(/^[a-z-]+\(([^)]+)\)$/);
        if (!m) return 1;
        const body = m[1];
        const slash = body.indexOf("/");
        let raw = null;
        if (slash !== -1) {
            raw = body.slice(slash + 1).trim();
        } else if (body.includes(",")) {
            const parts = body.split(",");
            if (parts.length >= 4) raw = parts[3].trim();
        }
        if (raw === null) return 1;
        if (raw === "none") return 0;
        const n = parseFloat(raw);
        if (Number.isNaN(n)) return 0;
        return raw.endsWith("%") ? n / 100 : n;
    }
    function isTransparent(color) {
        return colorAlpha(color) <= 0;
    }
    function hasOwnText(el) {
        for (const n of el.childNodes)
            if (n.nodeType === 3 && n.textContent.trim()) return true;
        return false;
    }
    // Returns the REASON it is visible, or null. A reason, not a boolean:
    // when calibration is the whole point, "why did it stop here" is the
    // datum, and a bare true/false throws it away.
    const SVG_NS = "http://www.w3.org/2000/svg";
    const BORDER_SIDES = ["Top", "Right", "Bottom", "Left"];
    function effectiveOpacity(el, cs) {
        let op = parseFloat(cs.opacity);
        if (Number.isNaN(op)) op = 1;
        let p = el.parentElement || (el.parentNode && el.parentNode.host) || null;
        while (p && p.nodeType === 1 && op >= 0.1) {
            const pop = parseFloat(getComputedStyle(p).opacity);
            if (!Number.isNaN(pop)) op *= pop;
            p = p.parentElement || (p.parentNode && p.parentNode.host) || null;
        }
        return op;
    }
    function visibleWhy(el, cs) {
        if (effectiveOpacity(el, cs) < 0.1) return null;
        if (cs.visibility === "hidden") return null;
        // localName, NOT tagName. tagName uppercases HTML elements but
        // returns SVG-namespace elements exactly as authored — "svg",
        // "use", "path" — so an uppercase list containing "SVG" silently
        // never matched a single one, and every inline SVG on the web read
        // as invisible. Found 2026-07-23 from a field capture: a play
        // button on azmovies.to got pierced. The same regex is live in
        // the Inspector (now test/instruments/inspector.js), where it could fire ☠️ on an icon button.
        const tag = el.localName;
        if (/^(img|video|canvas|svg|iframe|input|button|select|textarea|embed|object)$/
            .test(tag)) return `<${tag}> is visible by tag`;
        // Anything else in the SVG namespace is drawn content: <use>,
        // <path>, <circle>. Erring toward visible is the safe direction —
        // a missed pierce costs nothing, a wrong one breaks the page.
        if (el.namespaceURI === SVG_NS) return `<${tag}> is drawn SVG content`;
        if (hasOwnText(el)) return "has its own text";
        if (cs.backgroundImage !== "none") return "has a background image";
        if (!isTransparent(cs.backgroundColor)) return `background ${cs.backgroundColor}`;
        for (const side of BORDER_SIDES) {
            if (parseFloat(cs["border" + side + "Width"]) > 0 && !isTransparent(cs["border" + side + "Color"]))
                return "has a visible border";
        }
        if (cs.boxShadow && cs.boxShadow !== "none") return "has a box-shadow";
        return null;
    }

    // ── The guard rails ─────────────────────────────────────────────────────
    // Invisible does NOT mean "not the intended target". These are the
    // patterns where an invisible element IS the control:
    //   • opacity:0 checkboxes and radios behind a styled span
    //   • <input type="file"> laid over a styled button — universal
    //   • transparent hit-target expanders lifting a 16px icon to 44px.
    //     That one is an ACCESSIBILITY pattern; piercing it would make the
    //     tool hostile to the people it should help most.
    // A modal backdrop is deliberately NOT protected: it is invisible, it
    // does catch clicks, and it is structurally indistinguishable from a
    // clickjack overlay. Pricing that failure is a reason this spike exists.
    const NATIVE_INTERACTIVE =
        /^(A|BUTTON|INPUT|SELECT|TEXTAREA|LABEL|SUMMARY|OPTION|DETAILS|VIDEO|AUDIO)$/;
    const INTERACTIVE_ROLE =
        /^(button|link|menuitem|menuitemcheckbox|menuitemradio|checkbox|radio|tab|switch|option|slider|combobox|textbox|searchbox|spinbutton)$/;

    // Real controls, for the "does this change anything" test below. NOT
    // [onclick] — a clickjack overlay is usually exactly a div with an
    // onclick, and admitting it here would let the attack exonerate itself.
    const CONTROL_SEL =
        "a[href],button,input,select,textarea,label,summary,[role=button],[role=link]";
    const controlAncestor = (el) =>
        el.closest ? el.closest(CONTROL_SEL) : null;

    // Actual UI host nodes created by Pocket Sand's own content scripts are
    // registered in window.__PS_HOSTS (extension isolated world), so a page
    // cannot exempt its own overlay by naming it "pocket-sand-root".
    function protectedWhy(el) {
        if (window.__PS_HOSTS && window.__PS_HOSTS.has(el)) return "Pocket Sand UI";
        if (NATIVE_INTERACTIVE.test(el.tagName))
            return `<${el.tagName.toLowerCase()}> is a native control`;
        const role = (el.getAttribute("role") || "").toLowerCase();
        if (INTERACTIVE_ROLE.test(role)) return `role="${role}"`;
        if (el.isContentEditable) return "contenteditable";
        // Containment is the honest test: a layer that CONTAINS an
        // interactive element is enlarging it, not stealing from it.
        if (el.querySelector &&
            el.querySelector("a[href],button,input,select,textarea,[role=button],[role=link]"))
            return "contains a control (hit-target expander)";
        return null;
    }

    // An open shadow host's light-DOM box often has no paint or controls of its
    // own — its visible surface or button lives inside its shadow root. Inspect
    // only nodes owned by that shadow root at (x, y) before treating the host as
    // invisible, so real web components stay clickable while transparent
    // shadow-DOM clickjack overlays are still pierced.
    function shadowInspect(el, x, y, depth = 0) {
        const sr = el.shadowRoot;
        if (!sr || typeof sr.elementsFromPoint !== "function" || depth > 8) return null;
        const wasPeeling = peelStyle.isConnected;
        if (wasPeeling) peelStyle.remove();
        const wasHost = host.isConnected;
        if (wasHost) host.style.display = "none";
        let innerStack = [];
        try { innerStack = sr.elementsFromPoint(x, y); } catch (_) {}
        if (wasHost) host.style.display = "";
        if (wasPeeling) document.documentElement.appendChild(peelStyle);
        for (const inner of innerStack) {
            if (inner === el || inner.getRootNode() !== sr) continue;
            const ics = getComputedStyle(inner);
            const vis = visibleWhy(inner, ics);
            if (vis) return { vis: `shadow ${vis}`, prot: null };
            const prot = protectedWhy(inner);
            if (prot) return { vis: null, prot: `shadow ${prot}` };
            if (inner.shadowRoot) {
                const deep = shadowInspect(inner, x, y, depth + 1);
                if (deep) return deep;
            }
        }
        return null;
    }

    // Page background is not an aim target. KNOWN TOO NARROW: this catches
    // the viewport-sized case (Magnus's YouTube card fell through to
    // ytd-app) but not a mid-sized layout container nobody aims at either.
    // Left as-is on purpose — the diagnosis now reports it, so the fix can
    // come from field data instead of from me guessing a threshold.
    function isRootScale(el) {
        const r = el.getBoundingClientRect();
        return r.width  >= innerWidth  * ROOT_SCALE &&
               r.height >= innerHeight * ROOT_SCALE;
    }

    const shortName = (el) => {
        let s = el.tagName.toLowerCase();
        if (el.id) s += "#" + el.id;
        if (el.classList && el.classList.length)
            s += "." + [...el.classList].slice(0, 2).join(".");
        return s.length > 52 ? s.slice(0, 49) + "…" : s;
    };
    const sizeOf = (el) => {
        const r = el.getBoundingClientRect();
        return `${Math.round(r.width)}×${Math.round(r.height)}`;
    };

    // ── Ground truth ────────────────────────────────────────────────────────
    // Peeled elements drop out of elementsFromPoint entirely (hit-testing
    // skips pointer-events:none). Probing with our own peel applied would
    // show a stack with our edits baked in — the run would read as empty,
    // we would restore, the next move would re-peel, and the page would
    // strobe. Detach the sheet, hide our UI, probe, put both back. All
    // synchronous: no frame paints in between.
    function probe(x, y) {
        const wasPeeling = peelStyle.isConnected;
        if (wasPeeling) peelStyle.remove();
        const wasHost = host.isConnected;
        if (wasHost) host.style.display = "none";

        let stack = document.elementsFromPoint(x, y);

        if (wasHost) host.style.display = "";
        if (wasPeeling) document.documentElement.appendChild(peelStyle);

        // Bug Jar deliberately intercepts the next click, even over a frame.
        return stack.filter(el => el !== host && !el.closest("[data-bug-jar-ui]") &&
                                  el !== document.documentElement &&
                                  el !== document.body);
    }

    // ── Peel / restore (transient, per hover) ───────────────────────────────
    function applyPeel(els) {
        for (const el of els) el.setAttribute("data-mtp-peel", "");
        peeled = els;
        if (els.length && !peelStyle.isConnected)
            document.documentElement.appendChild(peelStyle);
    }
    function restorePeel() {
        for (const el of peeled) el.removeAttribute("data-mtp-peel");
        peeled = [];
        peelStyle.remove();
    }
    const sameSet = (a, b) =>
        a.length === b.length && a.every((el, i) => el === b[i]);

    // ── The pass ────────────────────────────────────────────────────────────
    // Always produces a diagnosis, armed or not. `verdict` is the predicate
    // that decided, in the tool's own words.
    function evaluate(x, y) {
        const stack = probe(x, y);
        const diag = {
            t: new Date().toISOString(), url: location.href, x, y,
            layers: [], run: [], lands: null, armed: false, verdict: ""
        };

        if (!stack.length) {
            diag.verdict = "nothing at this point";
            return settle(diag);
        }

        const run = [];
        let stoppedAt = -1;
        for (let i = 0; i < stack.length && i < MAX_REPORT; i++) {
            const el = stack[i], cs = getComputedStyle(el);
            let vis  = visibleWhy(el, cs);
            let prot = vis ? null : protectedWhy(el);
            if (!vis && !prot && el.shadowRoot) {
                const sh = shadowInspect(el, x, y);
                if (sh) { vis = sh.vis; prot = sh.prot; }
            }
            const rec  = { i: i + 1, name: shortName(el), size: sizeOf(el), how: "" };

            if (stoppedAt !== -1)      rec.how = "below — not considered";
            else if (vis)            { rec.how = `STOP · visible: ${vis}`;   stoppedAt = i; }
            else if (prot)           { rec.how = `STOP · protected: ${prot}`; stoppedAt = i; }
            else if (run.length >= MAX_RUN) { rec.how = `STOP · run cap (${MAX_RUN})`; stoppedAt = i; }
            else                     { rec.how = "pierce — invisible, unprotected"; run.push(el); }

            diag.layers.push(rec);
        }

        diag.run = run.map(shortName);

        if (!run.length) {
            diag.verdict = "nothing invisible on top — no reason to arm";
            return settle(diag);
        }
        const lands = stack[run.length];
        if (!lands) {
            diag.verdict = "nothing beneath the invisible layers — nothing to pierce to";
            return settle(diag);
        }
        diag.lands = { name: shortName(lands), size: sizeOf(lands) };

        // THE POINT OF THE FEATURE, stated as a test. Piercing is only
        // worth doing when it changes WHERE THE CLICK GOES. If every layer
        // in the run and the element beneath all live inside the same link
        // or button, the click was always heading for that one handler and
        // peeling three layers to reach it is theatre — it redirects
        // nothing and it announces an interception that never happened.
        // From azmovies.to, 2026-07-23: a play-button SVG and a hover
        // overlay, both inside the same <a.poster> as the poster image
        // under them. "Is there an invisible layer" was only ever a proxy
        // for this question.
        const landsCtl = controlAncestor(lands);
        if (landsCtl && run.every(el => controlAncestor(el) === landsCtl)) {
            diag.verdict = `every layer here lives inside the same ${shortName(landsCtl)} — piercing would not change where the click goes`;
            return settle(diag);
        }

        if (isRootScale(lands)) {
            diag.verdict = `beneath is only the page background (${shortName(lands)}, ${sizeOf(lands)}) — nothing to pierce to`;
            return settle(diag);
        }

        diag.armed = true;
        diag.verdict = `pierced ${run.length} → click lands on ${shortName(lands)}`;

        if (!sameSet(run, peeled)) {
            restorePeel();
            applyPeel(run);
        }
        record(diag);
        lastDiag = diag;
        arm(x, y, run, lands);
        return diag;
    }

    // A non-arming pass records its reasoning too. Until v0.6 this comment
    // claimed that and the code did not: only armed passes reached the log,
    // so `l` produced a record of every time the tool FIRED and no record of
    // any time it declined — which is the half that calibration actually
    // needs. The azmovies refusal that proved the shared-ancestor rule had
    // to be captured by hand with `c`, because `l` could not see it.
    function settle(diag) {
        record(diag);
        lastDiag = diag;
        disarm();
        return diag;
    }

    // The log is a set of DISTINCT DECISIONS, each with a count — not a
    // stream of events. The pass runs on every animation frame, so a stream
    // is unreadable within seconds and unusable for handing to anyone.
    //
    // v0.6 deduped against only the PREVIOUS entry and keyed on
    // name@size|verdict. Both were wrong. Size comes from
    // getBoundingClientRect, which changes continuously while a card runs a
    // hover transition, so a scaling poster minted a fresh key every frame;
    // and comparing only to the last entry meant moving between two cards
    // logged both, forever. (Magnus, field: "grows so fast that dumping a
    // log to you is pretty much a no go".)
    //
    // Keyed on the top layer's NAME plus the verdict, checked against every
    // entry. Strings, never element references — a log holding nodes keeps
    // detached DOM alive for as long as the log does.
    //
    // Collapsing by name is a feature, not a collision: forty poster cards
    // sharing a class produce ONE row reading ×40. That is the honest shape
    // of the finding — one decision, made forty times — and it is the same
    // reason a raw pierce count measures DOM complexity rather than
    // hostility.
    const seenIdx = new Map();     // key → the entry already in `log`
    function record(d) {
        const top = d.layers[0];
        const key = (top ? top.name : "-") + "|" + d.verdict;
        const hit = seenIdx.get(key);
        if (hit) { hit.n++; hit.tLast = d.t; return; }
        d.n = 1; d.tLast = d.t; d.key = key;
        log.push(d);
        seenIdx.set(key, d);
        if (log.length > LOG_MAX) seenIdx.delete(log.shift().key);
    }

    function arm(x, y, run, lands) {
        document.documentElement.classList.add("mtp-armed");
        ring.style.display = "block";
        ring.style.left = x + "px";
        ring.style.top  = y + "px";

        const r = lands.getBoundingClientRect();
        target.style.display = "block";
        target.style.left   = (r.left + scrollX) + "px";
        target.style.top    = (r.top  + scrollY) + "px";
        target.style.width  = r.width  + "px";
        target.style.height = r.height + "px";

        renderHud();
    }

    function disarm() {
        restorePeel();
        document.documentElement.classList.remove("mtp-armed");
        ring.style.display = "none";
        target.style.display = "none";
        if (active) renderHud();
    }

    // ── The announcement ────────────────────────────────────────────────────
    function renderHud() {
        const d = lastDiag;
        const rows = [];

        // The running script can outlive a manifest reload. Show its own version.
        // Keep the limitation visible even when the legend is off.
        rows.push(`<header><strong>Piercer</strong><b>${frozen ? "❄ Held" : "◎ Live"}</b>` +
                  `<small>v${VERSION}</small></header>` +
                  `<div class="disclaim">Routes clicks · does not judge this page</div>`);

        // Names and verdicts include page-supplied IDs and classes.
        const plain = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
        if (!d || !d.armed) {
            rows.push(`<div class="row">${d ? plain(d.verdict) : "Move the pointer to inspect a layer."}</div>`);
        } else {
            rows.push(`<div class="row">Through ${d.run.length} invisible layer${d.run.length > 1 ? "s" : ""}</div>`);
            // Keep the destination visible even at the twelve-layer limit.
            for (const n of d.run.slice(0, 2)) rows.push(`<div class="row pierced">✂ ${plain(n)}</div>`);
            if (d.run.length > 2) rows.push(`<div class="row pierced">+ ${d.run.length - 2} more · C copies all layers</div>`);
            rows.push(`<div class="row lands">→ Click lands on ${plain(d.lands.name)} <span class="stopped">(${d.lands.size})</span></div>`);
        }
        if (flash) rows.push(`<div class="row flash">${flash}</div>`);
        // Uppercase L stays distinct from 1. Input remains case-insensitive.
        rows.push(`<div class="keys"><span><kbd>Esc</kbd> stop</span>` +
                  `<span><kbd>F</kbd> ${frozen ? "release" : "freeze"}</span>` +
                  `<span><kbd>H</kbd> ${legendOn ? "hide" : "show"} legend</span>` +
                  `<span><kbd>C</kbd> copy state</span>` +
                  `<span><kbd>L</kbd> copy log (${log.length} distinct)</span>` +
                  `<span><kbd>X</kbd> clear log</span></div>`);
        if (legendOn) rows.push(legendHtml());

        hud.innerHTML = rows.join("");
        hud.classList.toggle("frozen", frozen);
        ring.classList.toggle("frozen", frozen);
        target.classList.toggle("frozen", frozen);
    }

    // The legend explains BOTH registers: what is on screen right now, and
    // the vocabulary of a copied state. The second half is the one that
    // matters — a pasted diagnosis is read later, by someone (me, in a
    // month) with no HUD in front of them.
    function legendHtml() {
        return `<dl class="legend">
            <dt class="live">◎ Teal</dt><dd>Live · follows the pointer</dd>
            <dt class="held">❄ Gold</dt><dd>Held · the view stays put as you move</dd>
            <dt class="layer">✂ Orange</dt><dd>A layer made click-through</dd>
            <dt>→ Outline</dt><dd>Matches the click target. No colour means safe.</dd>
            <dt class="lh extra">In a copied state</dt><dd class="sub extra">Piercer needs a visible target and a change in where the click lands.</dd>
            <dt class="extra">pierce</dt><dd class="extra">Invisible, unprotected layer made click-through</dd>
            <dt class="extra">STOP visible</dt><dd class="extra">Visible element · piercing stops here</dd>
            <dt class="extra">STOP protect</dt><dd class="extra">A control or its wrapper · never pierced</dd>
            <dt class="extra">below</dt><dd class="extra">Under the stop · not considered</dd>
            <dt class="lh extra">Log since page load</dt>
            <dd class="sub extra">Includes skipped decisions. X clears the log. Use keys without Shift. The 1 and D keys also copy the log.</dd>
        </dl>`;
    }

    function say(msg) {
        flash = msg;
        renderHud();
        setTimeout(() => { flash = null; if (active) renderHud(); }, 1600);
    }

    // ── Copy-down ───────────────────────────────────────────────────────────
    function diagText(d) {
        const L = [`── Piercer state · ${d.t}${d.n > 1 ? `  (×${d.n}, last ${d.tLast})` : ""} ──`,
                   `page: ${d.url}`,
                   `point: ${Math.round(d.x)},${Math.round(d.y)}`,
                   `verdict: ${d.armed ? "ARMED" : "did not arm"} — ${d.verdict}`,
                   ``, `layers at this point (top → bottom):`];
        for (const r of d.layers)
            L.push(`  ${String(r.i).padStart(2)}. ${r.name}  [${r.size}]`,
                   `      ${r.how}`);
        return L.join("\n");
    }

    async function copyOut(text, what) {
        try {
            await navigator.clipboard.writeText(text);
            say(`✓ ${what} copied`);
        } catch (_) {
            // A copy that silently did nothing is the exact failure this
            // suite refuses to ship. Say so, and put it somewhere real.
            console.log(text);
            say(`✗ clipboard blocked — dumped to console instead`);
        }
    }

    // ── Mode ────────────────────────────────────────────────────────────────
    function start() {
        if (active) return;
        active = true; frozen = false;
        if (!host.isConnected) document.documentElement.appendChild(host);
        document.documentElement.appendChild(cursorStyle);
        hud.style.display = "block";
        renderHud();
        addEventListener("mousemove", onMove, true);
        addEventListener("scroll", onScroll, true);
        addEventListener("keydown", onKey, true);
    }

    function stop() {
        if (!active) return;
        active = false; frozen = false;
        removeEventListener("mousemove", onMove, true);
        removeEventListener("scroll", onScroll, true);
        removeEventListener("keydown", onKey, true);
        disarm();
        cursorStyle.remove();
        hud.style.display = "none";
        host.remove();
    }

    function onMove(e) {
        if (frozen) return;              // the whole point of freeze
        lastXY = { x: e.clientX, y: e.clientY };
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => {
            pending = false;
            if (active && !frozen && lastXY) evaluate(lastXY.x, lastXY.y);
        });
    }

    // Scrolling moves the page under a stationary cursor, so the layer
    // under the pointer changes without a mousemove. Re-evaluate, or the
    // peel goes stale and points at whatever used to be there.
    function onScroll() {
        if (active && !frozen && lastXY)
            onMove({ clientX: lastXY.x, clientY: lastXY.y });
    }

    // Bare keys, because the hand that would hold a modifier is the hand on
    // the mouse. Captured and swallowed so the page never sees them (`f` is
    // fullscreen on half the video sites in the world). Never swallowed
    // while the user is typing somewhere real.
    function onKey(e) {
        if (!active) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;

        const k = e.key.toLowerCase();
        // Esc always stops Piercer, even when a search box or form field has focus.
        // Single-letter shortcuts still yield to typing.
        if (k === "escape") {
            e.preventDefault(); e.stopPropagation();
            stop();
            if (hasChrome) chrome.runtime.sendMessage({ type: "MTP_EXITED" }).catch(() => {});
            return;
        }
        const t = document.activeElement;
        if (t && (t.isContentEditable ||
                  /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
        if (k === "f") {
            e.preventDefault(); e.stopPropagation();
            frozen = !frozen;
            renderHud();
            return;
        }
        if (k === "x") {
            e.preventDefault(); e.stopPropagation();
            if (!log.length) return say("✗ log is already empty");
            const n = log.length;
            log.length = 0;
            seenIdx.clear();
            say(`✓ cleared ${n} entries`);
            return;
        }
        if (k === "h" || k === "?") {
            e.preventDefault(); e.stopPropagation();
            setLegend(!legendOn);
            return;
        }
        if (k === "c") {
            e.preventDefault(); e.stopPropagation();
            if (!lastDiag) return say("✗ nothing to copy yet");
            copyOut(diagText(lastDiag), "state");
            return;
        }
        // "1" and "d" are aliases, not typos to be punished. In most
        // monospace faces lowercase L and the digit 1 are the same glyph,
        // so a legend reading `l` genuinely instructs some readers to press
        // 1 (Magnus did, 2026-07-23). Labels now render uppercase; the near
        // miss is accepted anyway, because the user's intent was never in
        // doubt and a tool that knows what you meant should do it.
        if (k === "l" || k === "1" || k === "d") {
            e.preventDefault(); e.stopPropagation();
            if (!log.length) return say("✗ log is empty");
            copyOut([`── Piercer field log (v${VERSION}) ──`,
                     `page: ${location.href}`,
                     `${log.length} distinct decision${log.length > 1 ? "s" : ""}, ` +
                     `${log.reduce((s, d) => s + d.n, 0)} passes`, ""]
                    .concat(log.map(diagText)).join("\n\n"), `log (${log.length})`);
            return;
        }
    }

    function askMode() {
        if (!hasChrome) return;
        try {
            chrome.runtime.sendMessage({ type: "MTP_ASK" })
                .then((r) => { if (r && r.on) start(); else if (active) stop(); }, () => {});
        } catch (_) { /* extension reloaded under us: stay off */ }
    }

    addEventListener("pagehide", () => { if (active) stop(); });
    addEventListener("pageshow", (e) => { if (e.persisted) askMode(); });

    if (hasChrome) {
        chrome.runtime.onMessage.addListener((msg) => {
            if (!msg || msg.type !== "MTP_SET") return;
            msg.on ? start() : stop();
        });
        // Sticky per tab (Piercer 0.8.0): a new document asks whether its tab was
        // piercing before it navigated here, and picks up where it left off.
        // start() announces itself as always: the ring, the outline, the HUD.
        askMode();
    }

    // Test hook: the harness needs to drive a pass without a real pointer.
    window.__MTP = { start, stop, evaluate, log, diagText,
                     get active() { return active; },   // read by the merged popup
                     get diag() { return lastDiag; },
                     get peeled() { return peeled; } };
})();
