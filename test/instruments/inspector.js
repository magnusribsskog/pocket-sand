// ============================================================================
// TEST INSTRUMENT, NOT A PRODUCT (since 2026-09-23).
// This was inspector/content.js, the Inspector extension. The Inspector was
// retired as a product (ROADMAP, "Inspector — retire it as a product?"):
// Piercer does its cure, AutoClicker took its generated-id knowledge, and the
// pre-click reader was tried with a narrator spike and declined. The file is
// kept whole, unchanged below this note, because its detector is written
// independently of Piercer's, and test/oracle-harness.html uses it as a second
// opinion. Do not import from it into a shipping tool: its value is being
// separate. inspector-harness.html still runs it end to end.
// ============================================================================
// Pocket Sand — Inspector · content script (the whole product, really)
//
// The pick-mode tech from AutoClicker, grown into its own tool: prime the
// page with golden outlines, hover to see structure, click to X-ray.
//
// DESIGN CONSTRAINTS — read before touching:
//  - The card reports the TRUTH about a click point, not the DOM's story
//    about itself: elementsFromPoint tells us what actually receives the
//    click, computed styles tell us what is actually visible, and the two
//    disagreeing is exactly the finding.
//  - Findings are stated plainly, sus or not. "nothing sus at this spot"
//    is a result, not an absence of one (a silent inspector is
//    indistinguishable from a broken one).
//  - We never mutate the page: outline-only priming, one removable
//    stylesheet, all UI in our own shadow root. Read-only by doctrine.
//    v0.2 amendment: EXCEPT explicit, user-commanded layer peeling — one
//    document-level stylesheet of pointer-events:none rules, fully
//    restored on card close and on mode exit. A lens, not an edit.
//  - v0.4: pinned cards + computed-style diff. Still read-only; the diff
//    reads BOTH elements fresh at render time, never from snapshots.
//  - v0.5: interaction wiring (cheap tier — isolated-world evidence only,
//    framework expandos parked) + ⎘ export. The export leaves the machine
//    only through the user's own clipboard, nowhere else.
//  - Clean hands: no storage, no network, one permission (contextMenus).
// ============================================================================

(() => {
    "use strict";
    if (window.__MTI_LOADED) return;
    window.__MTI_LOADED = true;

    const hasChrome = typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage;

    const VERSION = "0.7.4";

    // z-index this high is nuclear stacking — typical of ad/consent overlays
    const ZINDEX_NUCLEAR = 100000;
    const STACK_SHOWN    = 6;       // stack entries shown on the CARD
    // The EXPORT is not the card. The card is a glance and has a viewport to
    // respect; the export is the artefact someone else reads, and truncating
    // it at six was hiding the finding. Facebook's feed puts 52 layers under
    // one click and the report said "+46 more beneath" — the 46 being the
    // whole reason anyone would paste the thing. This cap exists only so a
    // pathological page can't blow up the clipboard; it is deliberately far
    // above any real stack, and truncation still prints its own "+N more".
    const STACK_EXPORTED = 250;

    // ── Shadow-DOM root (page CSS cannot touch us; we cannot leak) ──────────
    const host = document.createElement("div");
    host.id = "pocket-sand-inspector-root";
    host.style.cssText =
        "position:absolute;top:0;left:0;width:0;height:0;overflow:visible;" +
        "z-index:2147483647;";
    const root = host.attachShadow({ mode: "open" });
    document.documentElement.appendChild(host);

    const style = document.createElement("style");
    style.textContent = `
        * { box-sizing: border-box; margin: 0; padding: 0; }
        .hibox {
            position: absolute; pointer-events: none;
            border: 2px solid #ffd700; background: rgba(255,215,0,.12);
            border-radius: 2px; display: none;
        }
        .hoverlabel {
            position: fixed; display: none; pointer-events: none;
            background: #0f0f0f; color: #ffd700; border: 1px solid #ffd700;
            border-radius: 4px; padding: 2px 8px; font-family: monospace;
            font-size: 11px; white-space: nowrap; z-index: 10;
            box-shadow: 0 2px 8px rgba(0,0,0,.5);
        }
        .hint {
            position: fixed; top: 12px; left: 50%; transform: translateX(-50%);
            background: #0f0f0f; color: #ffd700; border: 1px solid #ffd700;
            border-radius: 6px; padding: 6px 14px; font-family: monospace;
            font-size: 12px; display: none; box-shadow: 0 2px 10px rgba(0,0,0,.5);
        }
        .card {
            position: fixed; width: 320px; max-height: 72vh; overflow-y: auto;
            background: #0f0f0f; color: #ccc; border: 1px solid #ffd700;
            border-radius: 6px; padding: 10px; font-family: monospace;
            font-size: 11px; line-height: 1.5; display: none;
            box-shadow: 0 4px 20px rgba(0,0,0,.7); z-index: 5;
        }
        .card h3 { color: #ffd700; font-size: 12px; margin-bottom: 6px;
                   display: flex; justify-content: space-between; }
        .card .x { cursor: pointer; color: #666; padding: 0 4px; }
        .card .x:hover { color: #ff4757; }
        .card .sec { border-top: 1px solid #2a2a2a; margin-top: 6px;
                     padding-top: 6px; }
        .card .sechead { color: #888; text-transform: uppercase;
                         font-size: 9px; letter-spacing: 1px; }
        .card .flag { padding: 2px 0; }
        .card .flag.warn { color: #ff6b57; }
        .card .flag.info { color: #ffa502; }
        .card .flag.ok   { color: #2ed573; }
        .card .idline { color: #ffd700; word-break: break-all; }
        .card .selector { color: #7aa7ff; word-break: break-all;
                          cursor: pointer; }
        .card .selector:hover { text-decoration: underline; }
        .card .dim { color: #666; }
        .card .health.dead    { color: #ff4757; }
        .card .health.fragile { color: #ffa502; }
        .card .health.ok      { color: #2ed573; }
        .card .anchor { color: #2ed573; word-break: break-all; }
        .card .stackrow { white-space: nowrap; overflow: hidden;
                          text-overflow: ellipsis; }
        .card .stackrow .hit { color: #2ed573; }
        .card .stackrow .ghost { color: #666; font-style: italic; }
        .card .peelbtn { color: #7aa7ff; cursor: pointer; padding: 0 3px; }
        .card .peelbtn:hover { color: #fff; }
        .card .restore { color: #2ed573; cursor: pointer; padding: 0 3px; }
        .card .restore:hover { text-decoration: underline; }
        .card .explodebtn { color: #7aa7ff; cursor: pointer; float: right;
                            text-transform: none; letter-spacing: 0; }
        .card .explodebtn:hover { color: #fff; }
        /* ── Exploded 3D stack ──────────────────────────────────────────
           The projection lives in its OWN sub-container. The shadow host
           is NEVER transformed: it is the coordinate origin, and a
           transformed ancestor would break the fixed-position card and
           every rect we draw. (Gemini #3, corrected — CONSULTATIONS.md) */
        .projwrap {
            position: absolute; left: 0; top: 0; width: 0; height: 0;
            overflow: visible; pointer-events: none;
            perspective: 1400px; z-index: -1;
        }
        .proj {
            position: absolute; left: 0; top: 0; width: 0; height: 0;
            transform-style: preserve-3d;
            transform: rotateX(52deg) rotateZ(-34deg);
        }
        /* v0.6: colour = DEPTH (rainbow, set inline per box), border-style =
           permeability, border-width = the receiver. Never semantics/guilt —
           that is the v0.7 glyph layer. */
        .projbox {
            position: absolute; border-width: 2px; border-style: solid;
            box-shadow: 0 0 14px rgba(0,0,0,.35);
            transition: opacity .12s ease;
        }
        .projbox.recvbox  { border-width: 3px; }    /* receiver: a fact, not a colour */
        .projbox.hiddenbox { border-style: dashed; } /* you can't see this layer */
        .projbox .plabel {
            position: absolute; left: 0; top: -20px; white-space: nowrap;
            font-family: monospace; font-size: 10px; color: #ffd700;
            background: rgba(15,15,15,.9); border: 1px solid #333;
            padding: 1px 6px; border-radius: 3px;
            pointer-events: auto;
        }
        /* Reserved pedagogy ground plane — empty in v0.6; furnished slowly
           and dangerously-carefully later. */
        .groundplane { position: absolute; left: 0; top: 0; width: 0; height: 0; }
        .plabel .peelx { color: #7aa7ff; cursor: pointer; margin-left: 6px; }
        .plabel .peelx:hover { color: #fff; }
        .card .pinbtn { cursor: pointer; color: #666; padding: 0 4px; }
        .card .pinbtn:hover { color: #ffd700; }
        .card .pinbtn.pinned { color: #ffd700; }
        .card .copybtn { cursor: pointer; color: #666; padding: 0 4px; }
        .card .copybtn:hover { color: #ffd700; }
        .card .reportta { width: 100%; height: 120px; margin-top: 6px;
                          background: #111; color: #ccc; border: 1px solid #333;
                          font: 10px monospace; }
        .card .diffbtn { color: #7aa7ff; cursor: pointer; }
        .card .diffbtn:hover { color: #fff; }
        .card .diffbtn.on { color: #2ed573; }
        .card .diffrow { white-space: nowrap; overflow: hidden;
                         text-overflow: ellipsis; }
        .card .verdict { cursor: default; }
        .card .diffrow .prop { color: #ffd700; }
        .card .diffrow .va { color: #888; }
        .card .diffrow .vb { color: #7aa7ff; }
        /* ── Pin rail ──────────────────────────────────────────────────
           Pinned cards are bookmarks: they survive card close, die on
           mode exit. Fixed rail top-right; one container = one cleanup. */
        .pinwrap { position: fixed; top: 8px; right: 8px; width: 250px;
                   display: flex; flex-direction: column; gap: 8px;
                   z-index: 1; }
        .pincard { background: #0f0f0f; color: #ccc;
                   border: 1px dashed #ffd700; border-radius: 6px;
                   padding: 8px 10px; font-family: monospace;
                   font-size: 11px; line-height: 1.5;
                   box-shadow: 0 4px 20px rgba(0,0,0,.7); }
        .pincard h4 { color: #ffd700; font-size: 11px; display: flex;
                      justify-content: space-between; }
        .pincard .x { cursor: pointer; color: #666; padding: 0 4px; }
        .pincard .x:hover { color: #ff4757; }
        .pincard .selector { color: #7aa7ff; word-break: break-all; }
        .pincard .dim { color: #666; }
        .pincard .foot { color: #555; margin-top: 4px; font-size: 10px; }
        .card .frame-banner {
            background: rgba(255,107,87,.12); border: 1px solid #ff6b57;
            border-radius: 4px; color: #ff6b57; padding: 4px 8px;
            margin-bottom: 6px; word-break: break-all;
        }
        .card .linkline { word-break: break-all; }
        .card .linkline b { color: #ffd700; }
        .card .foot { color: #555; margin-top: 6px; font-size: 10px; }
    `;
    root.appendChild(style);

    // Faint golden outline on EVERYTHING while inspecting. Outline, not
    // border: zero layout cost, one stylesheet, instantly reversible.
    const primeStyle = document.createElement("style");
    primeStyle.textContent =
        "html.mti-inspecting, html.mti-inspecting * { cursor: crosshair !important; }\n" +
        "html.mti-inspecting body * { outline: 1px solid rgba(255,215,0,.35) !important; }";

    const hibox = document.createElement("div");
    hibox.className = "hibox";
    root.appendChild(hibox);

    const hoverLabel = document.createElement("div");
    hoverLabel.className = "hoverlabel";
    root.appendChild(hoverLabel);

    const hint = document.createElement("div");
    hint.className = "hint";
    hint.textContent = "🔍 click anything to X-ray it — Esc to leave";
    root.appendChild(hint);

    const card = document.createElement("div");
    card.className = "card";
    // Inline, not only stylesheet: open/closed checks read style.display,
    // and an empty inline value would misread as "a card is pinned".
    card.style.display = "none";
    root.appendChild(card);

    const pinwrap = document.createElement("div");
    pinwrap.className = "pinwrap";
    root.appendChild(pinwrap);

    // ── State ───────────────────────────────────────────────────────────────
    let inspecting = false;
    let lastCtx = { x: 40, y: 40 };     // last right-click, CLIENT coords
    let lastReport = null;              // test hook + future features
    let curXY = null;                   // the open card's point, for re-aim after peel/restore
    let exploded = false;               // 3D stack view on? (dies with the card)
    let projection = null;              // the live .projwrap, if any

    document.addEventListener("contextmenu", (e) => {
        if (e.target === host) return;
        lastCtx = { x: e.clientX, y: e.clientY };
    }, true);

    // ── Small helpers ───────────────────────────────────────────────────────
    const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
                                .replace(/>/g, "&gt;").replace(/"/g, "&quot;");

    function shortName(el) {
        let s = el.tagName.toLowerCase();
        if (el.id) s += "#" + el.id;
        if (el.classList && el.classList.length)
            s += "." + [...el.classList].slice(0, 3).join(".");
        return s.length > 60 ? s.slice(0, 57) + "…" : s;
    }

    function cssPath(el) {
        const parts = [];
        let node = el;
        while (node && node.nodeType === 1 && node !== document.body) {
            let part = node.tagName.toLowerCase();
            if (node.id) { parts.unshift(part + "#" + CSS.escape(node.id)); break; }
            const parent = node.parentElement;
            if (parent) {
                const same = [...parent.children].filter(c => c.tagName === node.tagName);
                if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
            }
            parts.unshift(part);
            node = node.parentElement;
        }
        return parts.join(" > ");
    }

    // ── Selector confidence (v0.7.4) ────────────────────────────────────────
    // cssPath always returns *a* selector. It never says whether that selector
    // is worth anything, and on a modern app it usually isn't — which made the
    // card quietly dishonest: it printed a 53-segment path next to "nothing
    // sus" and left the reader to assume the path was a handle. It is not a
    // handle if it dies on reload.
    //
    // Nothing here is a guess about the page's intentions. Each check reads a
    // property of the selector we just built and names what would break it.

    // Ids that a framework minted, not a human. A path anchored on one of
    // these is scoped to a single page load: cssPath stops at the first id it
    // finds walking up, so a volatile root poisons the ENTIRE path below it.
    const GENERATED_ID = [
        [/^:r[0-9a-z]+:?$/i,                    "React useId"],
        [/^ember\d+$/i,                         "Ember"],
        [/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i, "a UUID"],
        [/_\d+_\d+/,                            "a numbered mount point"],
        [/^[0-9a-f]{12,}$/i,                    "a long hex hash"],
        [/\d{5,}/,                              "a counter or timestamp"],
    ];
    function generatedIdReason(id) {
        for (const [re, why] of GENERATED_ID) if (re.test(id)) return why;
        return null;
    }

    // Classes that are style declarations rather than names. Under atomic CSS
    // one class means one property, so it is shared by every unrelated element
    // with that property — high stability, zero identity. Only NAMED compiler
    // signatures are matched; a class that merely looks odd is left alone.
    // Being wrong in the two directions costs differently, so the patterns are
    // deliberately narrow. A missed compiler class loses one line of advice; a
    // FALSE positive tells someone their own well-named class is worthless,
    // which is worse than saying nothing. Every rule here is cut to the shape
    // of a real generator rather than to "looks hashish".
    const HASHED_CLASS = [
        // StyleX emits x + at least six base36 chars. Both halves of that
        // matter. The first cut was /^x[a-z0-9]*\d[a-z0-9]*$/, which needed
        // only a digit somewhere — and the browser harness immediately caught
        // it calling "x1feed" generated. Real ones are x14z9mp, xdj266r,
        // xjbqb8w: six-plus in the tail, never five.
        [/^x(?=[a-z0-9]*\d)[a-z0-9]{6,}$/i, "StyleX"],
        [/^css-[0-9a-z]{5,}$/i,      "Emotion"],
        [/^sc-[A-Za-z0-9]{6,}$/,     "styled-components"],
        [/^jsx-\d{4,}$/,             "styled-jsx"],
        [/__[A-Za-z0-9_-]{5,}$/,     "CSS Modules"],
    ];
    function hashedClassReason(cl) {
        for (const [re, why] of HASHED_CLASS) if (re.test(cl)) return why;
        return null;
    }

    // The durable anchors: what still points at this thing after the DOM has
    // been rewritten. Both survive for the same reason — they are the layers
    // a site does NOT control unilaterally. A URL is a contract with the open
    // web; the accessibility tree is a contract with screen readers, and that
    // one has an outside party who notices when it breaks.
    function durableAnchors(r) {
        const out = [];
        const linkEl = r.hit.closest ? r.hit.closest("a[href]") : null;
        if (linkEl) {
            try {
                const u = new URL(linkEl.href);
                if (u.pathname && u.pathname !== "/")
                    out.push({ kind: "link path", value: u.pathname,
                               note: u.search ? "query stripped — it carries per-render tracking" : "" });
            } catch (_) { /* mailto:, blob: — no path to offer */ }
        }
        // Accessible name + role, from the nearest ancestor that declares one.
        let node = r.hit, depth = 0;
        while (node && node.nodeType === 1 && node !== document.body && depth < 8) {
            const role = (node.getAttribute("role") || "").toLowerCase();
            const label = node.getAttribute("aria-label");
            const named = label || (node.tagName === "A" || node.tagName === "BUTTON" || role
                ? (node.textContent || "").trim().slice(0, 80) : "");
            if (named && (role || node.tagName === "A" || node.tagName === "BUTTON")) {
                out.push({ kind: "accessible name", value: `"${named}"`,
                           note: role ? `role=${role}` : `<${node.tagName.toLowerCase()}>` });
                break;
            }
            node = node.parentElement; depth++;
        }
        return out;
    }

    // Returns {level, say, why[], anchors[]}. level: "dead" | "fragile" | "ok".
    function selectorHealth(r) {
        const sel = r.selector;
        const parts = sel.split(">").map(s => s.trim()).filter(Boolean);
        const why = [];
        let level = "ok", say = "should survive ordinary page edits";

        const rootId = (parts[0].match(/#(.+)$/) || [])[1] || null;
        if (rootId) {
            const gen = generatedIdReason(rootId);
            if (gen) {
                level = "dead";
                say = "will not survive a reload";
                why.push(`anchored on #${rootId}, which looks like ${gen} — regenerated per page load, ` +
                         `and cssPath stops at the first id it finds, so every segment below it goes with it`);
            }
        } else {
            why.push("no id anywhere above this element — the path is pure structure, all of it positional");
        }

        const nth = parts.filter(p => p.includes(":nth-of-type"));
        if (nth.length) {
            const idxs = nth.map(p => parseInt((p.match(/nth-of-type\((\d+)\)/) || [])[1], 10))
                            .filter(n => !isNaN(n));
            const deepest = Math.max(...idxs);
            why.push(`${parts.length} levels deep, ${nth.length} positional (:nth-of-type) bets — ` +
                     `each one breaks if a sibling is added or removed above it`);
            if (deepest >= 5)
                why.push(`the largest index is :nth-of-type(${deepest}) — that is a list or feed position, ` +
                         `so one new item above this changes what the selector points at`);
        }

        const bare = parts.filter(p => /^[a-z]+$/.test(p)).length;
        if (bare >= parts.length * 0.5 && parts.length > 8)
            why.push(`${bare} of ${parts.length} segments are a bare tag with no class, id or index — ` +
                     `they carry no information, only depth`);

        const hashed = [], seen = new Set();
        for (const el of [r.hit, ...(r.hit.parentElement ? [r.hit.parentElement] : [])])
            for (const cl of el.classList || []) {
                const h = hashedClassReason(cl);
                if (h && !seen.has(cl)) { seen.add(cl); hashed.push(`${cl} (${h})`); }
            }
        if (hashed.length)
            why.push(`classes here are compiler-generated (${hashed.slice(0, 4).join(", ")}) — ` +
                     `under atomic CSS a class is one style property, shared by thousands of ` +
                     `unrelated elements, so it is stable but says nothing about identity`);

        if (level === "ok" && why.length) {
            level = "fragile";
            say = "fragile — structure only, no stable handle";
        }
        return { level, say, why, anchors: durableAnchors(r) };
    }

    const HEALTH_GLYPH = { dead: "✗", fragile: "⚠", ok: "✓" };

    function isTransparent(color) {
        if (!color || color === "transparent") return true;
        const m = color.match(/rgba?\([^)]*,\s*([\d.]+)\)$/);
        return !!m && parseFloat(m[1]) === 0;
    }

    function hasOwnText(el) {
        for (const n of el.childNodes)
            if (n.nodeType === 3 && n.textContent.trim()) return true;
        return false;
    }

    // "Would a human know this element is here?" Computed truth, not markup.
    function isVisibleish(el, cs) {
        if (parseFloat(cs.opacity) < 0.1) return false;
        if (cs.visibility === "hidden") return false;
        // localName, NOT tagName. tagName uppercases HTML elements but
        // returns SVG-namespace elements exactly as authored — "svg",
        // "rect", "use" — so the "SVG" in this list never matched a single
        // one, and every inline SVG on the web read as invisible. An icon
        // button then gets skipped by visIdx, hitIdx < visIdx goes true,
        // and the card fires ☠️ ATTACK on an ordinary icon. Shipped in
        // v0.7.0; found 2026-07-23 by the Piercer spike's first field
        // capture (azmovies.to), where a play button got pierced.
        if (/^(img|video|canvas|svg|iframe|input|button|select|textarea|embed|object)$/
            .test(el.localName)) return true;
        // Everything else in the SVG namespace is drawn content: <rect>,
        // <path>, <use>, <circle>. Erring toward visible is the safe
        // direction here — this function answers "would a human know this
        // is here", and drawn geometry is the plainest possible yes.
        if (el.namespaceURI === "http://www.w3.org/2000/svg") return true;
        if (hasOwnText(el)) return true;
        if (cs.backgroundImage !== "none") return true;
        if (!isTransparent(cs.backgroundColor)) return true;
        if (parseFloat(cs.borderTopWidth) > 0 && !isTransparent(cs.borderTopColor)) return true;
        if (cs.boxShadow && cs.boxShadow !== "none") return true;
        return false;
    }

    // document.elementFromPoint stops at a shadow HOST; pierce open roots
    // so the card names the button inside the web component, not the shell.
    function deepPierce(el, x, y) {
        while (el && el.shadowRoot) {
            const inner = el.shadowRoot.elementFromPoint(x, y);
            if (!inner || inner === el) break;
            el = inner;
        }
        return el;
    }

    // Does the visible text of a link CLAIM a destination? (The phishing
    // classic: text says your-bank.com, href goes somewhere else.)
    function apparentHost(text) {
        const m = text.match(/(?:https?:\/\/|www\.)([a-z0-9.-]+)|(?:^|\s)([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:\/|\s|$)/i);
        const raw = m && (m[1] || m[2]);
        return raw ? raw.replace(/^www\./i, "").replace(/[/.,:;!?]+$/, "").toLowerCase() : null;
    }

    // ── The eraser ──────────────────────────────────────────────────────────
    // Peeling = pointer-events:none !important via ONE document-level
    // stylesheet keyed by precise selector. Not opacity:0 (still catches
    // clicks — doesn't peel); not inline styles (mutates the element where
    // the page can trivially see and fight it). Peeled elements drop out
    // of elementsFromPoint entirely (verified: hit-testing skips them), so
    // the card carries a "peeled" section — state must stay visible.
    const peels = [];               // {el, sel, attr}; attr = tag value or null
    let peelSeq = 0;
    const peelStyle = document.createElement("style");

    function peelSelectorFor(el) {
        const sel = cssPath(el);
        try {
            const m = document.querySelectorAll(sel);
            if (m.length === 1 && m[0] === el) return { sel, attr: null };
        } catch (_) { /* unusable selector — fall through */ }
        // Ambiguous (duplicate ids and such). Last resort: tag the element.
        // A page-visible attribute, but scoped, unique, removed on restore.
        const n = String(++peelSeq);
        el.setAttribute("data-mti-peel", n);
        return { sel: `[data-mti-peel="${n}"]`, attr: n };
    }

    function syncPeelSheet() {
        peelStyle.textContent = peels.map(p =>
            `${p.sel} { pointer-events: none !important; }`).join("\n");
        if (peels.length && !peelStyle.isConnected)
            document.documentElement.appendChild(peelStyle);
        if (!peels.length) peelStyle.remove();
    }

    const isPeeled = (el) => peels.some(p => p.el === el);

    function peelEl(el) {
        if (!el || el === host || isPeeled(el)) return;
        peels.push({ el, ...peelSelectorFor(el) });
        syncPeelSheet();
    }

    function unpeelEl(el) {
        const i = peels.findIndex(p => p.el === el);
        if (i === -1) return;
        if (peels[i].attr !== null) peels[i].el.removeAttribute("data-mti-peel");
        peels.splice(i, 1);
        syncPeelSheet();
    }

    function unpeelAll() {
        for (const p of peels)
            if (p.attr !== null) p.el.removeAttribute("data-mti-peel");
        peels.length = 0;
        syncPeelSheet();
    }

    // ── Pins & the style diff ───────────────────────────────────────────────
    // Pin a card to keep an element on hand; the diff answers "why do these
    // two render differently" from COMPUTED styles, read fresh at render
    // time — a diff against pin-time snapshots would go stale the moment
    // the page restyles itself.
    const MAX_PINS   = 4;    // beyond this the rail is noise, not bookmarks
    const DIFF_SHOWN = 12;

    const pins = [];         // {el, name, selector, node}
    let diffPin = null;      // pin the live card is diffing against, or null

    // Size/position properties differ whenever two boxes differ in
    // geometry — which the user can already SEE. Segregated to one line so
    // they don't drown the actual question: why do these LOOK different.
    const GEOM_PROPS = new Set([
        "width", "height", "inline-size", "block-size",
        "top", "right", "bottom", "left",
        "inset-block-start", "inset-block-end",
        "inset-inline-start", "inset-inline-end",
        "transform-origin", "perspective-origin"
    ]);

    // The properties that answer the question nine times out of ten —
    // listed first so the answer is on screen without scrolling.
    const DIFF_PRI = new Map([
        "color", "background-color", "font-size", "font-weight",
        "font-family", "font-style", "line-height", "letter-spacing",
        "text-transform", "text-decoration-line", "display", "position",
        "z-index", "opacity", "visibility", "cursor", "pointer-events",
        "border-top-width", "border-top-style", "border-top-color",
        "border-top-left-radius", "padding-top", "padding-right",
        "padding-bottom", "padding-left", "margin-top", "margin-right",
        "margin-bottom", "margin-left", "box-shadow", "text-shadow",
        "background-image", "transform", "filter"
    ].map((p, i) => [p, i]));

    function diffComputed(elA, elB) {
        const a = getComputedStyle(elA), b = getComputedStyle(elB);
        const style = [], geom = [];
        // Our own eraser sets pointer-events on peeled layers; reporting
        // that back as a page difference would be the lens diffing itself.
        const maskPE = isPeeled(elA) || isPeeled(elB);
        let peHidden = false;
        for (let i = 0; i < a.length; i++) {
            const prop = a[i];
            if (prop.startsWith("-")) continue;          // vendor noise
            const va = a.getPropertyValue(prop), vb = b.getPropertyValue(prop);
            if (va === vb) continue;
            if (prop === "pointer-events" && maskPE) { peHidden = true; continue; }
            (GEOM_PROPS.has(prop) ? geom : style).push({ prop, va, vb });
        }
        const pri = (p) => DIFF_PRI.has(p.prop) ? DIFF_PRI.get(p.prop) : 999;
        style.sort((p, q) => pri(p) - pri(q) || p.prop.localeCompare(q.prop));
        return { style, geom, peHidden, total: a.length };
    }

    const isPinned = (el) => pins.some(p => p.el === el);

    function pinCurrent() {
        if (!lastReport || isPinned(lastReport.hit) || pins.length >= MAX_PINS)
            return;
        const el = lastReport.hit;
        const rect = el.getBoundingClientRect();
        const node = document.createElement("div");
        node.className = "pincard";
        node.innerHTML =
            `<h4><span>📌 ${esc(shortName(el))}</span><span class="x" title="unpin">✕</span></h4>` +
            `<div class="selector">${esc(lastReport.selector)}</div>` +
            `<div class="dim">${Math.round(rect.width)}×${Math.round(rect.height)}px</div>` +
            `<div class="foot">⇄ diff from the live card</div>`;
        const pin = { el, name: shortName(el), selector: lastReport.selector, node };
        node.querySelector(".x").addEventListener("click", () => unpin(pin));
        pins.push(pin);
        pinwrap.appendChild(node);
        reInspect();        // live card picks up the compare section
    }

    function unpin(pin) {
        const i = pins.indexOf(pin);
        if (i === -1) return;
        pin.node.remove();
        pins.splice(i, 1);
        if (diffPin === pin) diffPin = null;
        reInspect();
    }

    function clearPins() {
        for (const p of pins) p.node.remove();
        pins.length = 0;
        diffPin = null;
    }

    // ── The X-ray itself ────────────────────────────────────────────────────
    function analyzeAt(cx, cy) {
        // Our own UI must never appear in its own report — and it must stay
        // hidden through the WHOLE analysis: deepPierce also hit-tests, and
        // a pinned card overlapping the point would X-ray itself.
        // display:none + restore is synchronous — no frame paints between.
        host.style.display = "none";
        let stack = document.elementsFromPoint(cx, cy);
        stack = stack.filter(el =>
            el !== host && el !== document.documentElement && el !== document.body);

        if (!stack.length) { host.style.display = ""; return null; }

        const styles = stack.map(el => getComputedStyle(el));

        // Who actually receives a click here: topmost with pointer-events on.
        let hitIdx = styles.findIndex(cs => cs.pointerEvents !== "none");
        const allGhost = hitIdx === -1;
        if (allGhost) hitIdx = 0;

        // What a human thinks they're clicking: topmost visible thing.
        let visIdx = stack.findIndex((el, i) => isVisibleish(el, styles[i]));
        if (visIdx === -1) visIdx = stack.length - 1;

        const hit = deepPierce(stack[hitIdx], cx, cy);
        host.style.display = "";
        const hitCs = hit === stack[hitIdx] ? styles[hitIdx] : getComputedStyle(hit);
        const seen = stack[visIdx];

        const flags = [];   // {level: "warn"|"info", text}

        // Invisible interceptor: something you can't see gets the click
        // meant for something you can. Factual wording — a stretched-link
        // is legitimate, a clickjack overlay is not, and we can't read
        // minds; naming the layer is the service either way.
        if (!allGhost && hitIdx < visIdx)
            flags.push({ level: "warn", peel: hitIdx,   // one-click cure offered
                text: `clicks here land on an INVISIBLE layer (${shortName(stack[hitIdx])}) sitting over the ${shortName(seen)} you actually see` });

        if (allGhost)
            flags.push({ level: "info",
                text: "everything at this spot ignores clicks (pointer-events: none) — clicks fall through" });

        // Interaction wiring, cheap tier: evidence that clicking here DOES
        // something, readable from the isolated world. (Framework expandos
        // like __reactProps$ live in the page world — out of reach without
        // a MAIN-world companion script; parked, see ROADMAP.)
        const signals = [];
        const NATIVE_INTERACTIVE =
            /^(A|BUTTON|INPUT|SELECT|TEXTAREA|LABEL|SUMMARY|OPTION|DETAILS)$/;
        {
            let node = hit, depth = 0;
            while (node && node.nodeType === 1 && node !== document.body &&
                   depth < 6) {
                for (const a of node.attributes)
                    if (/^on\w+$/i.test(a.name))
                        signals.push({ el: node,
                            why: `inline ${a.name.toLowerCase()} handler` });
                const role = (node.getAttribute("role") || "").toLowerCase();
                if (/^(button|link|menuitem|menuitemcheckbox|menuitemradio|checkbox|radio|tab|switch|option|slider|combobox)$/.test(role))
                    signals.push({ el: node, why: `role="${role}"` });
                if (node.hasAttribute("tabindex") &&
                    !NATIVE_INTERACTIVE.test(node.tagName))
                    signals.push({ el: node,
                        why: `tabindex="${node.getAttribute("tabindex")}" (keyboard-focusable)` });
                if (node.hasAttribute("aria-haspopup"))
                    signals.push({ el: node, why: "aria-haspopup (opens something)" });
                node = node.parentElement; depth++;
            }
        }

        // Link truth
        let link = null;
        const linkEl = hit.closest ? hit.closest("a[href]") : null;
        if (linkEl) {
            const rawHref = linkEl.getAttribute("href") || "";
            const text = (linkEl.textContent || "").trim().slice(0, 120);
            link = { text, href: linkEl.href, host: null };
            if (/^javascript:/i.test(rawHref)) {
                flags.push({ level: "warn",
                    text: "link runs SCRIPT instead of going anywhere: " +
                          esc(rawHref.slice(0, 80)) });
            } else {
                try { link.host = new URL(linkEl.href).hostname.replace(/^www\./i, ""); }
                catch (_) { /* mailto:, tel:, blob: — fine, no host to compare */ }
                const claimed = apparentHost(text);
                if (claimed && link.host && claimed !== link.host &&
                    !link.host.endsWith("." + claimed) && !claimed.endsWith("." + link.host))
                    flags.push({ level: "warn",
                        text: `link SAYS ${claimed} but GOES TO ${link.host}` });
            }
            if (linkEl.ping) {
                const pings = linkEl.ping.split(/\s+/).filter(Boolean);
                const hostsOf = pings.map(u => {
                    try { return new URL(u, location.href).hostname; }
                    catch (_) { return u; }
                });
                flags.push({ level: "warn",
                    text: `clicking is REPORTED to ${pings.length} tracker${pings.length > 1 ? "s" : ""}: ${hostsOf.join(", ")}` });
            }
        } else {
            // Acts clickable, isn't a link: destination unknowable pre-click.
            const interactive = /^(BUTTON|INPUT|SELECT|TEXTAREA|LABEL|SUMMARY|OPTION)$/.test(hit.tagName);
            const actsClickable = hitCs.cursor === "pointer" || hit.hasAttribute("onclick");
            if (actsClickable && !interactive)
                flags.push({ level: "info",
                    text: `acts like a link but is a <${hit.tagName.toLowerCase()}> — where the click goes can't be known before clicking` });
            else if (!interactive && signals.length)
                // Doesn't even PRETEND to be clickable, yet the wiring says
                // it is — the "why did clicking that div do something" case.
                flags.push({ level: "info",
                    text: `looks inert but is WIRED for interaction (${signals[0].why}${signals.length > 1 ? `, +${signals.length - 1} more` : ""})` });
        }

        // Embedded documents: the box that is actually another site.
        let iframe = null;
        if (hit.tagName === "IFRAME") {
            const src = hit.getAttribute("src") || "(no src — script-filled)";
            let origin = null, cross = null;
            try {
                origin = hit.src ? new URL(hit.src, location.href).origin : null;
                cross = origin !== null && origin !== "null" && origin !== location.origin;
            } catch (_) { /* unparsable src */ }
            iframe = { src, origin, cross,
                       sandbox: hit.getAttribute("sandbox") };
            flags.push({
                level: cross ? "warn" : "info",
                text: cross
                    ? `this box is a SEPARATE PAGE from ${origin} — not part of this site`
                    : "this box is a separate embedded page (same site)"
            });
        }

        // Nuclear stacking: someone is fighting to be on top of everything.
        const z = parseInt(hitCs.zIndex, 10);
        if (!isNaN(z) && z >= ZINDEX_NUCLEAR)
            flags.push({ level: "info",
                text: `z-index ${z} — nuclear stacking, typical of overlays and ads` });

        return {
            x: cx, y: cy,
            hit, hitCs, seen,
            stack, styles, hitIdx, visIdx,
            link, iframe, flags, signals,
            selector: cssPath(hit)
        };
    }

    // ── The graded verdict (v0.7 "the conscience") ──────────────────────────
    // Colour is depth; GLYPH is judgment. The tool never certifies "safe" — a
    // heuristic can't promise it, and the stakes are asymmetric (being wrong
    // about "bad" costs a false alarm; being wrong about "good" costs a robbed
    // user). So it grades what's wrong, witnesses what isn't, and says 🌫️ when
    // it's walled OUT. THE INVARIANT: unknown is never rendered as safe — a
    // blindspot layer returns 🌫️, never 🕊️. Every danger tier is earned by
    // enumerable triggers listed in .why, so the export shows its receipt.
    // The tiers are CATEGORIES that happen to be ordered, not one crime at
    // different volumes (Magnus, 2026-07-20):
    //   ☠️ attack  — click interception / phishing (malicious)
    //   👁️ poison  — click-tracking / pings (surveillance — "you're watched")
    //   ⛔ hazard  — unknowable & forbidden, "do not touch" (e.g. javascript:)
    //   ⚠️ caution — soft anomalies, plausibly innocent (a span acting linky)
    //   🌫️ unknown — cross-origin sandbox blindspot: we can't see in, NOT safe
    //     (was 🛡️, swapped 2026-07-20: a shield's lazy read is "protected →
    //      safe", the one failure mode we ban; fog degrades to "murk", never
    //      to comfort. Magnus's rule: a danger glyph must never fail into hope.)
    //   🤷 weird   — invisible but harmless
    //   🕊️ clear   — nothing flagged
    const TIER = {
        attack:  { glyph: "☠️", rank: 6, say: "snip this now" },
        poison:  { glyph: "👁️", rank: 5, say: "snip this — it's tracking you" },
        hazard:  { glyph: "⛔", rank: 4, say: "don't touch this" },
        caution: { glyph: "⚠️", rank: 3, say: "you might want to snip this" },
        unknown: { glyph: "🌫️", rank: 2, say: "can't see in — unknown, not clear" },
        weird:   { glyph: "🤷", rank: 1, say: "" },   // invisible but harmless
        clear:   { glyph: "🕊️", rank: 0, say: "" }    // nothing flagged here
    };
    const verdict = (t, why) => ({ ...TIER[t], why });

    // An aggravating DETAIL on an intercept (a line on the receipt), not a
    // tier-changer: a click intercept is malicious whatever it covers.
    function costlyAim(r) {
        const s = r.seen;
        if (!s || !s.tagName) return null;
        if (s.tagName === "INPUT") {
            const t = (s.getAttribute("type") || "text").toLowerCase();
            return `it covers a ${t} input — where a click can hand over data`;
        }
        if (/^(A|BUTTON|SELECT|TEXTAREA)$/.test(s.tagName))
            return `it covers a real <${s.tagName.toLowerCase()}> you meant to click`;
        return null;
    }

    // One layer's verdict. The receiver carries the answer; the rest are
    // witnessed, not judged. Danger is read from the flags analyzeAt already
    // computed (so the glyph and the card can never disagree).
    function layerVerdict(r, i) {
        const el = r.stack[i], cs = r.styles[i];

        // Shielded — the browser's cross-origin sandbox walls us out. NEVER
        // fall through to clear; "shielded from us" is not "safe".
        if (el.tagName === "IFRAME" && r.iframe && r.iframe.cross)
            return verdict("unknown",
                ["a cross-origin embedded page — the browser's sandbox shields its real contents from us"]);
        if (el.tagName === "CANVAS")
            return verdict("unknown",
                ["a canvas surface — anything clickable here is painted pixels, no DOM to grade"]);

        const isRecv = (i === r.hitIdx);
        const visible = isVisibleish(el, cs);
        if (!isRecv)   // non-receivers are witnessed, not judged
            return visible ? verdict("clear", [])
                           : verdict("weird", ["invisible — but it isn't the one catching your click"]);

        // ATTACK — malicious: phishing deception, or an invisible click intercept.
        const phish = r.flags.find(f => f.level === "warn" && /SAYS .* but GOES TO/.test(f.text));
        if (phish) return verdict("attack", [phish.text]);
        if (!visible && r.hitIdx < r.visIdx) {
            const why = ["intercepts the click", "invisible — a human can't see it",
                         `a visible ${shortName(r.seen)} sits beneath it`];
            const aim = costlyAim(r);   // aggravating detail, not a tier change
            if (aim) why.push(aim);
            return verdict("attack", why);
        }

        // POISON — surveillance: click-tracking pings.
        const ping = r.flags.find(f => /REPORTED to .* tracker/.test(f.text));
        if (ping) return verdict("poison", [ping.text]);

        // HAZARD — unknowable & forbidden: runs code instead of navigating.
        const jsLink = r.flags.find(f => /runs SCRIPT/.test(f.text));
        if (jsLink) return verdict("hazard",
            [jsLink.text, "runs code instead of going anywhere — unknowable before you click"]);

        // CAUTION — soft anomaly, plausibly innocent.
        const soft = r.flags.find(f => f.level === "info" &&
            /acts like a link|looks inert but is WIRED|nuclear stacking/.test(f.text));
        if (soft) return verdict("caution", [soft.text]);

        if (!visible)
            return verdict("weird",
                ["invisible, but it catches the click harmlessly — nothing visible beneath to steal"]);
        return verdict("clear", []);
    }

    // The worst verdict in the stack — drives the 🪤 summary and the honest
    // "nothing flagged" line. Also reports whether anything was ungradeable,
    // because that must be surfaced, never swallowed.
    //
    // Scans the WHOLE stack, not the six the card shows (fixed 2026-08-16).
    // It used to stop at STACK_SHOWN, which broke the tool's own invariant —
    // "unknown is never rendered as safe" — for any blindspot below the fold:
    // a cross-origin iframe or a canvas at depth 7+ was never graded, so
    // `unknown` stayed false and the card printed "nothing sus at this spot"
    // over a layer it had explicitly failed to see into. Same for the
    // receiver: hitIdx is the topmost layer with pointer-events on, and a
    // stack of pass-through layers can push it past six, taking its ☠️ with
    // it. Found on a Facebook feed, where one click sits over 52 layers.
    // Cost is nil — r.styles is already computed for the whole stack, and
    // non-receivers grade to clear/weird without touching the DOM.
    function stackVerdict(r) {
        let worst = verdict("clear", []), worstAt = -1;
        let unknown = false, unknownAt = -1;
        r.stack.forEach((_, i) => {
            const v = layerVerdict(r, i);
            if (v.glyph === TIER.unknown.glyph && !unknown) { unknown = true; unknownAt = i; }
            if (v.rank > worst.rank) { worst = v; worstAt = i; }
        });
        return { worst, worstAt, unknown, unknownAt };
    }

    // "layer 31" reads as noise unless you know the card only showed six.
    const depthNote = (i) =>
        i >= STACK_SHOWN ? ` at layer ${i + 1}, below the ${STACK_SHOWN} shown on the card` :
        i >= 0           ? ` at layer ${i + 1}` : "";

    // ── The card ────────────────────────────────────────────────────────────
    function renderCard(r) {
        const rect = r.hit.getBoundingClientRect();
        const rows = [];

        const pinnedNow = isPinned(r.hit);
        const pinTitle = pinnedNow ? "pinned — click to unpin"
            : pins.length >= MAX_PINS ? `pin limit (${MAX_PINS}) — unpin one first`
            : "pin this card to compare against";
        rows.push(`<h3><span>🔍 X-ray</span><span>` +
            `<span class="copybtn" title="copy this card as plain text — paste it to whoever needs to see it">⎘</span>` +
            `<span class="pinbtn${pinnedNow ? " pinned" : ""}" title="${pinTitle}">📌</span>` +
            `<span class="x" title="close">✕</span></span></h3>`);

        // Are WE an embedded page? (all_frames: this script may be running
        // inside the iframe — then the frame banner is the headline.)
        if (window !== window.top) {
            let sameOrigin = false;
            try { sameOrigin = !!window.top.location.href; } catch (_) {}
            rows.push(`<div class="frame-banner">⚠ you are inside an embedded page: ${esc(location.origin)}${sameOrigin ? " (same site as the page around it)" : " — a DIFFERENT site from the page around it"}</div>`);
        }

        // The verdict is the product: graded, receipted, and never certifying.
        const sv = stackVerdict(r);
        if (sv.worst.rank >= TIER.hazard.rank)
            // Don't say "the layers below show which" when it doesn't: the
            // card lists six and the grade can now come from layer 31.
            rows.push(`<div class="flag warn">🪤 Pocket Sand sprung a trap here — ${sv.worst.glyph} ${sv.worst.say}` +
                `${esc(depthNote(sv.worstAt))}${sv.worstAt < STACK_SHOWN ? " (the layers below show which)" : " — copy the report to see it"}</div>`);
        if (r.flags.length) {
            rows.push(`<div>` + r.flags.map(f =>
                `<div class="flag ${f.level}">${f.level === "warn" ? "⚠" : "▸"} ${f.text}` +
                (f.peel != null ? ` <span class="peelbtn" data-pi="${f.peel}" title="clicks pass through it until the card closes">✂ peel it</span>` : "") +
                `</div>`
            ).join("") + `</div>`);
        } else if (!sv.unknown) {
            // Never certify: "no findings" is the honest ceiling, not "safe".
            rows.push(`<div class="flag ok">▸ nothing flagged at this spot — no findings, which isn't a promise it's safe</div>`);
        }
        if (sv.unknown)
            rows.push(`<div class="flag info">🌫️ part of this spot is a blindspot${esc(depthNote(sv.unknownAt))} — the browser's cross-origin sandbox walls us out, so it's unknown, NOT clear</div>`);

        // Identity of what actually gets the click
        rows.push(`<div class="sec"><div class="sechead">gets the click</div>` +
            `<div class="idline">${esc(shortName(r.hit))}</div>` +
            `<div class="selector" title="click to copy selector">${esc(r.selector)}</div>` +
            // The selector is printed above whether or not it is worth having.
            // Saying so is the difference between a report and a receipt.
            (() => {
                const h = selectorHealth(r);
                return `<div class="health ${h.level}" title="${esc(h.why.join(" · ") || "no fragility found")}">` +
                       `${HEALTH_GLYPH[h.level]} selector ${esc(h.say)}</div>` +
                       h.anchors.map(a =>
                           `<div class="anchor">⚓ ${esc(a.kind)}: ${esc(a.value)}` +
                           (a.note ? ` <span class="dim">(${esc(a.note)})</span>` : "") + `</div>`).join("");
            })() +
            `<div class="dim">${Math.round(rect.width)}×${Math.round(rect.height)}px` +
            (r.hitCs.position !== "static" ? ` · ${r.hitCs.position}` : "") +
            (r.hitCs.zIndex !== "auto" ? ` · z:${r.hitCs.zIndex}` : "") +
            (parseFloat(r.hitCs.opacity) < 1 ? ` · opacity:${r.hitCs.opacity}` : "") +
            `</div></div>`);

        // Link truth
        if (r.link) {
            rows.push(`<div class="sec"><div class="sechead">link truth</div>` +
                (r.link.text ? `<div class="linkline">says: “${esc(r.link.text.slice(0, 80))}”</div>` : "") +
                `<div class="linkline">goes to: ${r.link.host ? `<b>${esc(r.link.host)}</b> — ` : ""}${esc(r.link.href.slice(0, 160))}</div></div>`);
        }

        // Interaction wiring evidence (only when there is any — a native
        // button being clickable is not a finding)
        if (r.signals.length) {
            rows.push(`<div class="sec"><div class="sechead">interaction wiring</div>` +
                r.signals.slice(0, 5).map(s =>
                    `<div class="stackrow">${s.el === r.hit ? "self" : "↑ " + esc(shortName(s.el))}: <span class="dim">${esc(s.why)}</span></div>`).join("") +
                (r.signals.length > 5 ? `<div class="dim">… +${r.signals.length - 5} more</div>` : "") +
                `</div>`);
        }

        // Embedded page details
        if (r.iframe) {
            rows.push(`<div class="sec"><div class="sechead">embedded page</div>` +
                `<div class="linkline">src: ${esc(String(r.iframe.src).slice(0, 160))}</div>` +
                (r.iframe.sandbox !== null ? `<div class="dim">sandbox: ${esc(r.iframe.sandbox || "(fully restricted)")}</div>` : "") +
                `</div>`);
        }

        // The stack: what is REALLY at this point, top to bottom.
        const shown = r.stack.slice(0, STACK_SHOWN);
        rows.push(`<div class="sec"><div class="sechead">layers at this point (top → bottom)` +
            `<span class="explodebtn" title="lift the layers into 3D">${exploded ? "⧉ flatten" : "⧉ explode"}</span></div>` +
            shown.map((el, i) => {
                const cs = r.styles[i];
                const v = layerVerdict(r, i);
                const marks = [];
                if (i === r.hitIdx) marks.push(`<span class="hit">← gets the click</span>`);
                if (cs.pointerEvents === "none") marks.push(`<span class="ghost">pass-through</span>`);
                else if (!isVisibleish(el, cs)) marks.push(`<span class="ghost">invisible</span>`);
                if (cs.position === "fixed") marks.push(`<span class="ghost">fixed</span>`);
                return `<div class="stackrow"><span class="verdict" title="${esc(v.say || "nothing flagged")}">${v.glyph}</span> ${i + 1}. <span class="peelbtn" data-pi="${i}" title="peel: clicks pass through this layer until the card closes">✂</span> ${esc(shortName(el))} ${marks.join(" ")}</div>`;
            }).join("") +
            (r.stack.length > STACK_SHOWN ? `<div class="dim">… +${r.stack.length - STACK_SHOWN} more beneath</div>` : "") +
            `</div>`);

        rows.push(compareSectionHtml(r));
        rows.push(peeledSectionHtml());

        rows.push(`<div class="foot">click another element to re-aim · ✂ peels a layer · 📌 pins to compare · Esc closes${peels.length ? " & restores peeled layers" : ""}</div>`);

        card.innerHTML = rows.join("");

        // Clamp into the viewport: a card that renders off-screen strands
        // its own close button (AutoClicker field lesson, same day).
        card.style.display = "block";
        const cw = card.offsetWidth  || 320;
        const ch = card.offsetHeight || 200;
        card.style.left = Math.min(Math.max(r.x + 16, 8), Math.max(8, innerWidth - cw - 8)) + "px";
        card.style.top  = Math.min(Math.max(r.y - 20, 8), Math.max(8, innerHeight - ch - 8)) + "px";

        card.querySelector(".x").addEventListener("click", closeCard);
        const sel = card.querySelector(".selector");
        sel.addEventListener("click", async () => {
            try {
                await navigator.clipboard.writeText(r.selector);
                sel.textContent = "✓ selector copied";
            } catch (_) {
                sel.textContent = r.selector;   // clipboard denied — still shown
            }
        });
        wirePeelControls();
        card.querySelector(".copybtn").addEventListener("click", async (ev) => {
            const b = ev.currentTarget;      // captured before any await
            try {
                await navigator.clipboard.writeText(reportText(r));
                b.textContent = "✓";
                setTimeout(() => { b.textContent = "⎘"; }, 1200);
            } catch (_) {
                showReportFallback(r);       // clipboard denied — deliver anyway
            }
        });
        card.querySelector(".pinbtn").addEventListener("click", () => {
            const p = pins.find(q => q.el === r.hit);
            if (p) unpin(p);
            else pinCurrent();      // guards the cap itself; title explains
        });
        card.querySelectorAll(".diffbtn").forEach(b =>
            b.addEventListener("click", () => {
                const p = pins[+b.dataset.di];
                diffPin = diffPin === p ? null : p;
                reInspect();
            }));
        card.querySelector(".explodebtn").addEventListener("click", () => {
            exploded = !exploded;
            reInspect();
        });
        if (exploded) buildProjection(r); else clearProjection();
    }

    // ── The export ──────────────────────────────────────────────────────────
    // The card as plain text, for pasting to whoever needs to see the sus
    // page — IT support, a less technical friend, a bug report. Same facts,
    // same honesty (user peels are recorded as the user's).
    const unesc = (s) => String(s).replace(/&amp;/g, "&").replace(/&lt;/g, "<")
                                  .replace(/&gt;/g, ">").replace(/&quot;/g, '"');

    function reportText(r) {
        const L = [];
        L.push("── Pocket Sand Inspector X-ray ──");
        L.push("page: " + location.href);
        L.push(`spot: ${Math.round(r.x)},${Math.round(r.y)} · ${new Date().toISOString()}`);
        L.push("");
        if (r.flags.length)
            for (const f of r.flags)
                L.push((f.level === "warn" ? "⚠ " : "▸ ") + unesc(f.text));
        else L.push("✓ nothing sus at this spot");
        L.push("");
        L.push("gets the click: " + shortName(r.hit));
        L.push("selector: " + r.selector);
        const h = selectorHealth(r);
        L.push(`selector confidence: ${HEALTH_GLYPH[h.level]} ${h.say}`);
        for (const w of h.why) L.push("  · " + w);
        if (h.anchors.length) {
            L.push("durable anchors at this spot:");
            for (const a of h.anchors)
                L.push(`  ⚓ ${a.kind}: ${a.value}${a.note ? "  (" + a.note + ")" : ""}`);
        }
        const rect = r.hit.getBoundingClientRect();
        L.push(`size: ${Math.round(rect.width)}×${Math.round(rect.height)}px`);
        if (r.link) {
            L.push("");
            if (r.link.text) L.push(`link says: "${r.link.text.slice(0, 80)}"`);
            L.push("link goes to: " + r.link.href);
        }
        if (r.iframe) {
            L.push("");
            L.push("embedded page src: " + r.iframe.src);
        }
        if (r.signals.length) {
            L.push("");
            L.push("interaction wiring:");
            for (const s of r.signals)
                L.push(`  ${s.el === r.hit ? "self" : "ancestor " + shortName(s.el)}: ${s.why}`);
        }
        const sv = stackVerdict(r);
        if (sv.worst.rank >= TIER.hazard.rank) {
            L.push("");
            L.push(`VERDICT: ${sv.worst.glyph} ${sv.worst.say}${depthNote(sv.worstAt)} — Pocket Sand sprung a trap here.`);
        } else if (sv.unknown) {
            L.push("");
            L.push(`VERDICT: 🌫️ part of this spot is a blindspot (cross-origin sandbox)${depthNote(sv.unknownAt)} — unknown, not clear.`);
        }
        L.push("");
        // The card shows six. The export shows all of them: whoever is reading
        // this pasted text cannot click "explode", and the layer that explains
        // the page is rarely in the top six on anything built this decade.
        L.push(`layers at this point (top → bottom) — all ${r.stack.length}:`);
        r.stack.slice(0, STACK_EXPORTED).forEach((el, i) => {
            const v = layerVerdict(r, i);
            const cs = r.styles[i];
            const marks = [];
            if (i === r.hitIdx) marks.push("← gets the click");
            if (i === r.visIdx) marks.push("← what you see");
            if (cs.pointerEvents === "none") marks.push("pass-through");
            else if (!isVisibleish(el, cs)) marks.push("invisible");
            if (cs.position === "fixed") marks.push("fixed");
            if (cs.zIndex !== "auto") marks.push(`z:${cs.zIndex}`);
            L.push(`  ${v.glyph} ${i + 1}. ${shortName(el)}` +
                   (marks.length ? "  " + marks.join(" · ") : "") +
                   (v.say ? " — " + v.say : ""));
            // The receipt: why a graded/unknown layer earned its glyph.
            if (v.rank >= TIER.caution.rank || v.glyph === TIER.unknown.glyph)
                v.why.forEach(w => L.push(`       · ${w}`));
        });
        if (r.stack.length > STACK_EXPORTED)
            L.push(`  … +${r.stack.length - STACK_EXPORTED} more beneath (export capped at ${STACK_EXPORTED})`);
        if (peels.length) {
            L.push("");
            L.push("layers peeled by the user (clicks pass through until closed):");
            for (const p of peels) L.push("  ✂ " + shortName(p.el));
        }
        L.push("");
        L.push(`(generated by Pocket Sand Inspector v${VERSION})`);
        return L.join("\n");
    }

    function showReportFallback(r) {
        let ta = card.querySelector(".reportta");
        if (!ta) {
            ta = document.createElement("textarea");
            ta.className = "reportta";
            ta.readOnly = true;
            card.appendChild(ta);
        }
        ta.value = reportText(r);
        ta.focus();
        ta.select();
    }

    function compareSectionHtml(r) {
        if (!pins.length) return "";
        return `<div class="sec"><div class="sechead">compare with pinned</div>` +
            pins.map((p, i) => {
                const on = diffPin === p;
                return `<div class="stackrow">📌 ${esc(p.name)} <span class="diffbtn${on ? " on" : ""}" data-di="${i}">${on ? "⇄ hide diff" : "⇄ diff"}</span></div>`;
            }).join("") +
            (diffPin ? diffHtml(r) : "") +
            `</div>`;
    }

    function diffHtml(r) {
        const p = diffPin;
        if (!p.el.isConnected)
            return `<div class="flag warn">⚠ the pinned ${esc(p.name)} is gone from the page — unpin it</div>`;
        if (p.el === r.hit)
            return `<div class="dim">that IS the pinned element — pick a different spot to compare</div>`;
        const d = diffComputed(p.el, r.hit);
        let out = "";
        if (!d.style.length) {
            out += `<div class="flag ok">✓ computed styles identical (${d.total} properties)</div>`;
        } else {
            out += `<div class="dim">${d.style.length} style difference${d.style.length > 1 ? "s" : ""} — pinned → this:</div>` +
                d.style.slice(0, DIFF_SHOWN).map(x =>
                    `<div class="diffrow"><span class="prop">${esc(x.prop)}</span>: <span class="va">${esc(x.va)}</span> → <span class="vb">${esc(x.vb)}</span></div>`).join("") +
                (d.style.length > DIFF_SHOWN ? `<div class="dim">… +${d.style.length - DIFF_SHOWN} more differ</div>` : "");
        }
        if (d.geom.length)
            out += `<div class="dim">size/position also differ: ${d.geom.map(g => g.prop).join(", ")}</div>`;
        if (d.peHidden)
            out += `<div class="dim">pointer-events difference hidden — it's your own peel</div>`;
        return out;
    }

    function peeledSectionHtml() {
        if (!peels.length) return "";
        return `<div class="sec"><div class="sechead">peeled — clicks pass through</div>` +
            peels.map((p, i) =>
                `<div class="stackrow">✂ ${esc(shortName(p.el))} <span class="restore" data-ri="${i}">↩ restore</span></div>`).join("") +
            (peels.length > 1 ? `<div><span class="restore" data-ri="all">↩ restore all</span></div>` : "") +
            `</div>`;
    }

    function wirePeelControls() {
        card.querySelectorAll(".peelbtn").forEach(b =>
            b.addEventListener("click", () => {
                peelEl(lastReport && lastReport.stack[+b.dataset.pi]);
                reInspect();
            }));
        card.querySelectorAll(".restore").forEach(b =>
            b.addEventListener("click", () => {
                if (b.dataset.ri === "all") unpeelAll();
                else if (peels[+b.dataset.ri]) unpeelEl(peels[+b.dataset.ri].el);
                reInspect();
            }));
    }

    // ── Exploded 3D stack ───────────────────────────────────────────────────
    // v0.6 "the readable stack": position is noise, size is signal. The old
    // build drew each box at its raw page coordinate and tilted — faithful,
    // but when the layers are scattered siblings of wildly different sizes it
    // flings them to the corners ("a drunk Gilgamesh throwing darts"). Now:
    //   • recenter every box on the inspected point (concentric, not scattered)
    //   • keep relative size, but clamp the range into a legible band
    //   • colour = DEPTH only (gold roof → deep-red floor, rainbow between)
    //   • border style = VISIBILITY (dashed = you can't see this layer). Note:
    //     pointer-events:none elements never appear in elementsFromPoint, so
    //     "permeability" isn't observable in the stack — the reachable, honest
    //     binary is "can a human see it". Judgment (invisible + receiver =
    //     trap) is the v0.7 glyph layer's job; here it stays a neutral fact.
    //   • hover a label to fade the layers above it (peek; commit with ✂)
    //   • reserve an empty ground plane beneath, for later pedagogy
    // Indices still match the card's list 1:1; labels stay interactive; the
    // boxes are pointer-transparent so read-only swallowing is untouched.
    const PROJ_MAX_SPAN = 520;   // biggest box edge in the projection
    const PROJ_MIN_SPAN = 44;    // smallest, so tiny targets stay legible
    const PROJ_STEP     = 40;    // depth between adjacent layers
    const FADE_OPACITY  = 0.12;  // an occluding layer, faded for a peek

    // Gold (roof, i=0) → deep red (floor) the LONG way round the wheel, so a
    // deep sus stack gets distinguishable steps (green/cyan/blue between)
    // instead of an all-orange mush. Endpoints are fixed orientation anchors.
    function depthHue(i, n) {
        if (n <= 1) return 45;            // a lone layer is just gold
        return 45 + (i / (n - 1)) * 315;  // 45 = gold … 360 = red
    }

    function clearProjection() {
        if (projection) { projection.remove(); projection = null; }
    }

    function buildProjection(r) {
        clearProjection();
        const wrap = document.createElement("div");
        wrap.className = "projwrap";
        const proj = document.createElement("div");
        proj.className = "proj";
        // Pivot the rotation around the inspected point, so the explosion
        // blooms where the user is already looking — and where the boxes are
        // now recentered, so the whole pile is concentric on that point.
        const pivotX = r.x + window.scrollX, pivotY = r.y + window.scrollY;
        proj.style.transformOrigin = `${pivotX}px ${pivotY}px`;

        const shown = r.stack.slice(0, STACK_SHOWN);
        const n = shown.length;
        const rects = shown.map(el => el.getBoundingClientRect());

        // Proportional scale: preserve relative size (the big-ghost-over-
        // small-button story is the diagnosis) but bound it so a full-page
        // background can't blow out and an 8px sliver can't vanish.
        let rawMax = 1;
        rects.forEach(rc => { rawMax = Math.max(rawMax, rc.width, rc.height); });
        const scale = rawMax > PROJ_MAX_SPAN ? PROJ_MAX_SPAN / rawMax : 1;
        const clampSpan = v =>
            Math.max(PROJ_MIN_SPAN, Math.min(PROJ_MAX_SPAN, v * scale));

        const boxes = [];
        shown.forEach((el, i) => {
            const rc = rects[i];
            const cs = r.styles[i];
            const w = clampSpan(rc.width), h = clampSpan(rc.height);
            const box = document.createElement("div");
            // recvbox = the receiver (a positional fact, thicker border, no
            // colour); hiddenbox = a human can't see this layer (dashed). No
            // green, no guilt — colour is spent entirely on depth.
            box.className = "projbox" +
                (i === r.hitIdx ? " recvbox" : "") +
                (!isVisibleish(el, cs) ? " hiddenbox" : "");
            // Recenter on the inspected point — concentric, not scattered.
            box.style.left = (pivotX - w / 2) + "px";
            box.style.top  = (pivotY - h / 2) + "px";
            box.style.width  = w + "px";
            box.style.height = h + "px";
            const hue = depthHue(i, n);
            box.style.borderColor = `hsl(${hue}, 85%, 60%)`;
            box.style.background  = `hsla(${hue}, 85%, 55%, .10)`;
            box.style.transform = `translateZ(${(n - 1 - i) * PROJ_STEP}px)`;

            const v = layerVerdict(r, i);
            const lab = document.createElement("div");
            lab.className = "plabel";
            lab.title = v.say || "nothing flagged";
            lab.innerHTML = `${v.glyph} ${i + 1}. ${esc(shortName(el))}` +
                (i === r.hitIdx ? " ← gets the click" : "") +
                ` <span class="peelx" title="peel this layer">✂</span>`;
            lab.querySelector(".peelx").addEventListener("click", (ev) => {
                ev.preventDefault(); ev.stopPropagation();
                peelEl(el);
                reInspect();
            });
            // Peek-fade: hovering a label fades every layer ABOVE it (lower
            // index = closer to the viewer = occluding), so you see straight
            // down to the one you're pointing at. Non-destructive — the
            // eraser previewed with your eyes. Move off, it restores.
            lab.addEventListener("pointerenter", () => {
                boxes.forEach((b, j) => { if (j < i) b.style.opacity = FADE_OPACITY; });
            });
            lab.addEventListener("pointerleave", () => {
                boxes.forEach(b => { b.style.opacity = ""; });
            });
            box.appendChild(lab);
            proj.appendChild(box);
            boxes.push(box);
        });
        wrap.appendChild(proj);

        // Reserved pedagogy ground plane — EMPTY in v0.6. Reserving the real
        // estate is cheap and reversible; furnishing it (a hand-authored,
        // dated, abstain-when-unsure glossary) is a slow later commitment.
        const ground = document.createElement("div");
        ground.className = "groundplane";
        wrap.appendChild(ground);

        root.appendChild(wrap);
        projection = wrap;
    }

    // Everything at the point is peeled: elementsFromPoint comes back empty
    // and there is nothing to X-ray. Say so — a stale card would lie, and a
    // vanished card would strand the restore buttons.
    function renderPeeledOut() {
        hibox.style.display = "none";
        clearProjection();      // no layers, no boxes (flag survives: restore rebuilds)
        card.innerHTML =
            `<h3><span>🔍 X-ray</span><span class="x" title="close">✕</span></h3>` +
            `<div class="flag info">▸ nothing left at this spot — every layer here is peeled</div>` +
            peeledSectionHtml() +
            `<div class="foot">restore a layer to see it again · Esc closes & restores everything</div>`;
        card.style.display = "block";
        card.querySelector(".x").addEventListener("click", closeCard);
        wirePeelControls();
    }

    // Re-run the X-ray at the open card's point after a peel/restore, so
    // the card always shows the CURRENT truth of the spot.
    function reInspect() {
        if (!curXY) return;
        if (!inspectAt(curXY.x, curXY.y)) renderPeeledOut();
    }

    function closeCard() {
        card.style.display = "none";
        unpeelAll();    // the peel is a lens, not an edit — card gone, page whole
        exploded = false;
        clearProjection();
        diffPin = null; // the diff is a live-card feature; pins themselves stay
        curXY = null;   // else an unpin with no card open would resurrect it
    }

    function inspectAt(cx, cy) {
        const r = analyzeAt(cx, cy);
        if (!r) return null;
        curXY = { x: cx, y: cy };
        lastReport = r;
        renderCard(r);
        // Pin the highlight on the inspected element while the card is up.
        // (Unless exploded: the flat highlight under a lifted stack is
        // noise — the green hitbox carries that information in 3D.)
        const rect = r.hit.getBoundingClientRect();
        hibox.style.display = exploded ? "none" : "block";
        hibox.style.left   = (rect.left + window.scrollX) + "px";
        hibox.style.top    = (rect.top + window.scrollY) + "px";
        hibox.style.width  = rect.width + "px";
        hibox.style.height = rect.height + "px";
        return r;
    }

    // ── Inspect mode (enter/exit + hover) ───────────────────────────────────
    function setMode(on) {
        if (on === inspecting) return;
        inspecting = on;
        if (on) {
            document.head.appendChild(primeStyle);
            document.documentElement.classList.add("mti-inspecting");
            hint.style.display = "block";
            document.addEventListener("mousemove", onHover, true);
            document.addEventListener("click", onPick, true);
            document.addEventListener("mousedown", swallow, true);
            document.addEventListener("mouseup", swallow, true);
            document.addEventListener("pointerdown", swallow, true);
            document.addEventListener("pointerup", swallow, true);
            document.addEventListener("keydown", onKey, true);
        } else {
            primeStyle.remove();
            document.documentElement.classList.remove("mti-inspecting");
            hint.style.display = "none";
            hibox.style.display = "none";
            hoverLabel.style.display = "none";
            closeCard();
            clearPins();    // mode exit leaves nothing of ours behind
            document.removeEventListener("mousemove", onHover, true);
            document.removeEventListener("click", onPick, true);
            document.removeEventListener("mousedown", swallow, true);
            document.removeEventListener("mouseup", swallow, true);
            document.removeEventListener("pointerdown", swallow, true);
            document.removeEventListener("pointerup", swallow, true);
            document.removeEventListener("keydown", onKey, true);
        }
    }

    // While inspecting, the page must not react to our exploration —
    // read-only means the page doesn't see the mouse. Our own shadow UI
    // (card buttons) is exempt: events on it retarget to the host.
    function swallow(e) {
        if (e.target === host) return;
        e.preventDefault();
        e.stopImmediatePropagation();
    }

    function onHover(e) {
        if (e.target === host) return;
        const el = e.target;
        if (!el || el === document.documentElement || el === document.body) {
            if (card.style.display === "none") hibox.style.display = "none";
            hoverLabel.style.display = "none";
            return;
        }
        // While a card is pinned, its highlight stays; hover only labels.
        if (card.style.display === "none") {
            const r = el.getBoundingClientRect();
            hibox.style.display = "block";
            hibox.style.left   = (r.left + window.scrollX) + "px";
            hibox.style.top    = (r.top + window.scrollY) + "px";
            hibox.style.width  = r.width + "px";
            hibox.style.height = r.height + "px";
        }
        const rr = el.getBoundingClientRect();
        hoverLabel.textContent =
            `${shortName(el)}  ${Math.round(rr.width)}×${Math.round(rr.height)}`;
        hoverLabel.style.display = "block";
        hoverLabel.style.left = Math.min(e.clientX + 14, innerWidth - 200) + "px";
        hoverLabel.style.top  = Math.min(e.clientY + 18, innerHeight - 30) + "px";
    }

    function onPick(e) {
        if (e.target === host) return;   // card interactions are not picks
        e.preventDefault();
        e.stopImmediatePropagation();
        hoverLabel.style.display = "none";
        inspectAt(e.clientX, e.clientY);
    }

    function onKey(e) {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (card.style.display !== "none") {
            closeCard();
            hibox.style.display = "none";
        } else {
            setMode(false);
            // Tell the background so every frame in the tab exits with us.
            if (hasChrome && chrome.runtime.sendMessage)
                chrome.runtime.sendMessage({ type: "MTI_EXITED" }).catch?.(() => {});
        }
    }

    // ── Message bus ─────────────────────────────────────────────────────────
    function handleMessage(msg, _sender, sendResponse) {
        switch (msg && msg.type) {
            case "MTI_SET":
                setMode(!!msg.on);
                break;
            case "MTI_INSPECT_HERE":
                // Routed to this exact frame (frameId), so lastCtx is the
                // fresh, frame-local right-click position.
                setMode(true);
                inspectAt(lastCtx.x, lastCtx.y);
                break;
        }
        sendResponse({ on: inspecting });
        return true;
    }
    if (hasChrome)
        chrome.runtime.onMessage.addListener(handleMessage);

    // Test hook. Content scripts run in an isolated world, so real pages
    // never see this; the harness (which loads us as a plain script) does.
    window.__MTI = {
        version: VERSION,
        setMode, inspectAt, analyzeAt, handleMessage, cssPath,
        peelEl, unpeelEl, unpeelAll,
        _diff: diffComputed,
        _reportText: reportText,
        _depthHue: depthHue,
        _layerVerdict: layerVerdict,
        _stackVerdict: stackVerdict,
        _selectorHealth: selectorHealth,
        _durableAnchors: durableAnchors,
        _generatedIdReason: generatedIdReason,
        _hashedClassReason: hashedClassReason,
        _setCtx: (x, y) => { lastCtx = { x, y }; },
        _ui: { host, card, hibox, hint, hoverLabel, pinwrap },
        get inspecting() { return inspecting; },
        get lastReport() { return lastReport; },
        get peels() { return peels.slice(); },
        get exploded() { return exploded; },
        get pins() { return pins.slice(); },
        get diffPin() { return diffPin; }
    };
})();
