// Pocket Sand — GrammarFixer · content script (only on sites switched on in the popup)
//
// Repairs a small, careful set of English slips in text you read: dont, i, youre, a missing
// capital at the start of a sentence. It never touches what you write, and nothing leaves the page.
//
// The rules live in engine.js, which is shared with Purple Tuxedo of Shame and must stay
// identical to its source (test/grammar-loadtest.mjs checks). This file decides WHAT may be read:
//   - The unit is the paragraph, not the text node. Fixed piece by piece, the text after a link
//     looks like the start of a sentence, and gets a capital it should not have.
//   - Links, code, buttons and anything editable are read as context and never changed. So are labels and
//     anything marked role=button, up to MAX_LABEL characters: a whole review wrapped in one is still a text.
//     That holds across open shadow roots and slots too: a link is a link wherever its words are kept.
//   - Chrome's own language detector is asked first. A paragraph it is sure is not English is left alone.
//     When it can't tell, the page as a whole decides, then the page's own lang, and English comes last.
//   - Switching the site off puts back the page's own words, wherever the page has not changed them since.
//   - If Purple Tuxedo is already fixing this page, this one stays out of the way.
(() => {
    "use strict";
    if (window.__MTGF) return;

    const SITES_KEY = "grammar:sites";
    const BATCH_MS = 80, MAX_BLOCKS = 700, MAX_CHARS = 20000, MAX_LABEL = 120;
    const anc = location.ancestorOrigins;
    const originOf = (o) => o === "null" && location.protocol === "file:" ? "file://" : o;
    const SITE = originOf(anc && anc.length ? anc[anc.length - 1] : location.origin);
    const HERE = originOf(location.origin);
    if (HERE !== SITE) return;           // a frame on somebody else's page is not the site you switched on

    const SKIP = "script,style,noscript,template,textarea,input,select,option,button,pre,code,kbd,samp,a," +
        "[contenteditable],[role=textbox],[aria-hidden=true],[data-grammar-fixer-ui]";
    const EXCLUDE = "script,style,noscript,template,textarea,input,select,option,button,[hidden],[aria-hidden=true],[data-grammar-fixer-ui]";
    const LABEL = "label,legend,th,dt,summary,option,optgroup,[role=button],[role=tab],[role=menuitem],[role=option]," +
        "[role=columnheader],[role=switch],[role=checkbox]";
    const INLINE = new Set(("A ABBR B BDI BDO CITE CODE DATA DFN EM FONT I INS DEL KBD MARK Q RP RT RUBY S SAMP SMALL SPAN " +
        "STRONG SUB SUP TIME U VAR WBR LABEL SLOT").split(" "));

    let on = false, timer = null, fixes = 0;
    const queue = new Set();
    const roots = new Set();             // the document and every open shadow root found in it
    const written = new WeakMap();       // text node → { before, after }: the page's words and ours
    const writtenRefs = new Set();       // WeakRefs to those nodes, so switching off can find them
    const settled = new WeakMap();       // block → its text after our last write
    const verdicts = new WeakMap();      // block → { text, language }

    const isElement = (n) => n && n.nodeType === Node.ELEMENT_NODE;
    const editable = (el) => document.designMode.toLowerCase() === "on" || !!(el && (el.isContentEditable || el.closest("[contenteditable]")));
    const tuxIsHere = () => !!document.querySelector("html > [data-grammar-fixer-ui], shreddit-comment[data-processed]");

    // ── Which text ──────────────────────────────────────────────────────────
    // Is this inside something never to be changed? Asked the way the page is drawn: from a slotted node
    // to its slot, and from a shadow root to its host, since closest() stops at both.
    // A label is short. A whole review wrapped in role="button" is not a label.
    function shielded(node) {
        const short = (n) => (n.textContent || "").trim().length <= MAX_LABEL;
        const crossed = [];              // what a slot or a host holds isn't in the label's own textContent
        for (let n = node; n;) {
            if (isElement(n)) {
                if (n.matches(SKIP) || n.matches("[hidden]")) return true;
                if (n.matches(LABEL) && short(n) && crossed.every(short)) return true;
            }
            if (n.assignedSlot) { crossed.push(n); n = n.assignedSlot; }
            else if (n.parentNode) n = n.parentNode;
            else if (n.host) { crossed.push(n); n = n.host; }
            else return false;
        }
        return false;
    }
    function skipped(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return true;
        const p = node.parentElement;
        return !p || editable(p) || !!p.closest(SKIP) || !!p.closest("[hidden]");
    }
    // Custom elements are often laid out inside a sentence: ask the browser instead of guessing.
    const inline = (el) => INLINE.has(el.tagName) ||
        (el.tagName.includes("-") && /^(inline|contents)/.test(getComputedStyle(el).display));
    function blockOf(node) {
        let el = node.parentElement;
        while (el && inline(el)) {
            if (!el.parentElement) return el.parentNode || el;
            el = el.parentElement;
        }
        return el || node.parentNode;
    }
    function pieces(block) {
        const out = [];
        (function walk(parent) {
            let kept = null;             // the same answer for every text in one parent, unless a slot takes them apart
            for (const child of parent.childNodes) {
                if (child.nodeType === Node.TEXT_NODE) {
                    if (child.nodeValue) out.push({ node: child, text: child.nodeValue,
                        frozen: editable(child.parentElement) || (child.assignedSlot ? shielded(child) : (kept ??= shielded(parent))) });
                } else if (isElement(child)) {
                    if (child.tagName === "BR" || !inline(child)) out.push({ node: null, text: "\n", frozen: true });
                    else if (child.matches(EXCLUDE)) out.push({ node: null, text: " ", frozen: true });
                    else walk(child);
                }
            }
        })(block);
        return out;
    }
    const textOf = (list) => list.map(p => p.text).join("");
    // Text drawn right to left by override: the reader does not see these letters in this order.
    function reversed(node) {
        if (node.nodeValue.includes("\u202E")) return true;
        for (let el = node.parentElement; el; el = el.parentElement) {
            const cs = getComputedStyle(el);
            if (/override/.test(cs.unicodeBidi) && cs.direction === "rtl") return true;
            if (cs.display !== "inline" && cs.display !== "contents") break;
        }
        return false;
    }
    function untouchable(block) {
        const el = isElement(block) ? block : block.host;
        if (!block.isConnected || !el || editable(el)) return true;
        return shielded(block);
    }

    // ── Which language ──────────────────────────────────────────────────────
    // Short text comes back unreliable, so the page's own verdict stands in for it: "en" only when
    // both <html lang> and the text say English, another language when the text is surely that.
    const detect = async (text) => { try { return await chrome.i18n.detectLanguage(text); } catch (_) { return null; } };
    let page = null, pageUrl = "";
    function pageLanguage() {
        if (page && pageUrl === location.href) return page;
        pageUrl = location.href;
        const main = document.querySelector("main, article, [role=main]") || document.body;
        const sample = ((main && main.innerText) || "").slice(0, 5000);
        if (sample.split(/\s+/).length < 60) { page = null; return undefined; }   // too little yet: ask again later
        return page = detect(sample).then(r => {
            if (!r || !r.isReliable || !r.languages.length) return undefined;
            const found = r.languages[0].language, says = (document.documentElement.lang || "").toLowerCase().startsWith("en");
            return found !== "en" ? found : says ? "en" : undefined;
        });
    }
    async function languageOf(block, text) {
        const known = verdicts.get(block);
        if (known && known.text === text) return known.language;
        const r = await detect(text);
        const says = (document.documentElement.lang || "").toLowerCase();
        // Chrome can be "reliably" wrong about a short text: a comment beginning "Im never" was Portuguese.
        // Where the words themselves say English, its other verdict counts as none, and the page's stands in.
        const sure = r && r.isReliable && r.languages.length &&
            (r.languages[0].language === "en" || !EnglishPack.provenEnglish(text));
        const language = sure ? r.languages[0].language
            : await pageLanguage() || (says && !says.startsWith("en") ? says.split("-")[0] : undefined);
        verdicts.set(block, { text, language });
        return language;
    }

    // ── Fixing ──────────────────────────────────────────────────────────────
    async function fix(block) {
        if (untouchable(block)) return;
        const text = textOf(pieces(block));
        if (text.trim().length < 3 || text.length > MAX_CHARS || settled.get(block) === text) return;
        const language = await languageOf(block, text);
        // The page, or you, may have changed things while Chrome was thinking.
        if (!on || untouchable(block)) return;
        const parts = pieces(block);
        if (textOf(parts) !== text) return;                      // its own mutation has queued it again
        if (language && !GrammarFixer.packFor(language)) return;   // no rules for this language
        const result = GrammarFixer.fixSegments(parts.map(p => p.text), parts.map(p => p.frozen || !p.node), language);
        if (!result.corrections.length) return;
        let changed = false;
        result.parts.forEach((after, i) => {
            const node = parts[i].node;
            if (!node || after === parts[i].text || skipped(node) || shielded(node) || reversed(node)) return;
            const old = written.get(node);
            if (!old) writtenRefs.add(new WeakRef(node));
            written.set(node, { before: old && old.after === node.nodeValue ? old.before : node.nodeValue, after });
            node.nodeValue = after;
            changed = true;
        });
        if (!changed) return;
        settled.set(block, textOf(pieces(block)));
        fixes += result.corrections.length;
    }
    function flush() {
        timer = null;
        if (!on || tuxIsHere()) { queue.clear(); return; }
        let n = 0;
        for (const block of queue) {
            queue.delete(block);
            fix(block).catch(err => console.warn("[GrammarFixer] left a paragraph alone:", err));
            if (++n >= MAX_BLOCKS) break;
        }
        if (queue.size) later();
    }
    const later = () => { if (timer === null) timer = setTimeout(flush, BATCH_MS); };

    function add(root) {
        if (!on || !root) return;
        if (root.nodeType === Node.TEXT_NODE) {
            if (!skipped(root)) { const b = blockOf(root); if (b) { queue.add(b); later(); } }
            return;
        }
        if (!isElement(root) && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n; (n = walker.nextNode());) if (!skipped(n)) { const b = blockOf(n); if (b) queue.add(b); }
        if (queue.size) later();
        if (root.shadowRoot) watch(root.shadowRoot);
        for (const el of root.querySelectorAll("*")) if (el.shadowRoot) watch(el.shadowRoot);
    }
    const observer = new MutationObserver(list => {
        for (const m of list) {
            if (m.type === "characterData") {
                const w = written.get(m.target);
                if (!w || w.after !== m.target.nodeValue) add(m.target);   // not our own write
            } else m.addedNodes.forEach(add);
        }
    });
    function watch(root) {
        if (roots.has(root)) return;
        roots.add(root);
        observer.observe(root, { childList: true, subtree: true, characterData: true });
        add(root);
    }
    // shadow-hook.js, in the page's world, says when an open shadow root is made.
    const newRoot = (e) => { const host = e.composedPath()[0]; if (host && host.shadowRoot) watch(host.shadowRoot); };

    function set(want) {
        if (want === on) return;
        on = want;
        if (on) {
            document.addEventListener("grammar-fixer-v01:shadow-root", newRoot, true);
            watch(document.documentElement);
            return;
        }
        document.removeEventListener("grammar-fixer-v01:shadow-root", newRoot, true);
        observer.disconnect();
        roots.clear();
        queue.clear();
        for (const ref of writtenRefs) {
            const node = ref.deref(), w = node && written.get(node);
            if (w && node.nodeValue === w.after) node.nodeValue = w.before;
            if (w) { written.delete(node); const b = blockOf(node); if (b) settled.delete(b); }
        }
        writtenRefs.clear();
        fixes = 0;
    }

    const listed = (sites) => (sites || []).includes(SITE);
    try {
        chrome.storage.onChanged.addListener((ch, area) => {
            if (area === "local" && ch[SITES_KEY]) set(listed(ch[SITES_KEY].newValue));
        });
        chrome.storage.local.get(SITES_KEY).then(v => set(listed(v[SITES_KEY])), () => {});
    } catch (_) { /* the extension was reloaded under this page */ }

    window.__MTGF = { get on() { return on; }, get fixes() { return fixes; }, get standingAside() { return tuxIsHere(); } };
})();
