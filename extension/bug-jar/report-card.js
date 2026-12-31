/*
 * Bug Jar: the page side.
 * ==========================
 *
 * Reporting is rare, so it is armed first: the panel sends report-arm, and a
 * shield of ours covers the page. The shield carries the bug pointer and
 * outlines what is under it; the next click, left or right, picks. The page
 * itself is never changed while armed: the shield only looks underneath
 * (document.elementsFromPoint), the way Piercer sees layers without peeling
 * them. Arming ends with the pick, Escape, leaving the tab, or after a minute.
 *
 * What the shield does not hide: the page can still hear pointer moves over
 * it, and listeners that came before ours on the window (another extension's
 * document_start script, say) can hear the click itself. Ours are registered
 * at document_start and stop the click there; that is the earliest point we
 * have, not every point.
 *
 * What is picked is described at the moment of the click and never looked up
 * again, so something that vanishes or moves afterwards cannot be blamed:
 *   layers     what was under the pointer, top first, one entry per layer
 *              (an overlay and the button beneath it are two layers)
 *   page       whether the click was on empty space, so the report is about
 *              the whole page; the notice also offers that directly
 *   each layer role and accessible name ('button "Buy"'), tag, disabled or
 *              not, its box in the viewport, a short DOM path, its visible
 *              text, and for a frame only the origin it comes from
 *   viewport, browser, extension version, time, the page address
 * Never: form values, editable text, hidden text, HTML, screenshots.
 *
 * The card itself is an extension page (card.html) in a frame of its own, so
 * the page can neither read it nor hear what is typed in it. The description
 * goes to it through the extension's worker (background.js), in memory only.
 *
 * Load this script at document_start: its click listeners must be the first
 * on the window. Our elements on the page are marked data-bug-jar-ui; a
 * tool that scans the page should skip that mark.
 */

const ReportKit = (() => {
    'use strict';

    const MAX_TEXT = 2000;
    const UI = 'data-bug-jar-ui';

    let card = null;   // { host, token }
    let opening = 0;   // only the newest open() may show a card
    let coming = false;   // a card was asked for and is not on the page yet
    // AutoClicker's notice gives way to the card (see syncJarNote there).
    const cardChanged = () => { if (window.__MT_CARD) window.__MT_CARD(); };

    function clip(text, max = MAX_TEXT) {
        text = String(text ?? '');
        return text.length > max ? text.slice(0, max) + '…' : text;
    }

    // A short path a person and a model can both read: up to eight steps,
    // ids that look generated are left out, and shadow boundaries are marked.
    function domPath(el) {
        const steps = [];
        let node = el;
        while (node && steps.length < 8) {
            if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE && node.host) {
                steps.push('⟨shadow⟩');
                node = node.host;
                continue;
            }
            if (node.nodeType !== Node.ELEMENT_NODE ||
                node === document.body || node === document.documentElement) break;
            let step = node.tagName.toLowerCase();
            if (node.id && !/\d{3,}|[0-9a-f]{8,}/i.test(node.id)) step += '#' + node.id;
            else if (node.classList.length) step += '.' + [...node.classList].slice(0, 2).join('.');
            steps.push(step);
            node = node.parentNode;
        }
        return steps.reverse().join(' › ');
    }

    const NO_TEXT = 'input, textarea, select, option, script, style, noscript, template, ' +
        '[contenteditable]:not([contenteditable="false"]), [' + UI + ']';
    const SEEN = { checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true };

    // The text a person can see in an element. Left out: what someone typed
    // (form fields, editable areas), and text that is not drawn (hidden,
    // display: none, visibility: hidden, opacity: 0). Text that is drawn but
    // hard to see, off-screen or the colour of its background, still counts.
    // A space goes in where the page starts a new block, cell or line, as a
    // person sees it. Not between inline parts: a word can be cut up for show.
    // known: what has been found in this walk, so that no parent is asked twice.
    const blockOf = (node, top, known) => {
        const passed = [];
        let e = node.parentElement;
        while (e && e !== top && !known.has(e) && /^(inline|contents|ruby)/.test(getComputedStyle(e).display)) { passed.push(e); e = e.parentElement; }
        const block = known.get(e) ?? e;
        for (const p of passed) known.set(p, block);
        known.set(e, block);
        return block;
    };
    function textOf(el, max = MAX_TEXT) {
        if (!el || el.nodeType !== Node.ELEMENT_NODE) return '';
        if (el.closest(NO_TEXT) || !el.checkVisibility(SEEN)) return '';
        const parts = [];
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
            acceptNode: n => {
                if (n.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
                if (n.localName === 'br') return n.checkVisibility(SEEN) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
                // Rejecting an element skips everything inside it.
                return n.matches(NO_TEXT) || !n.checkVisibility(SEEN) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
            },
        });
        const known = new Map();
        let length = 0, last = null;
        while (walker.nextNode() && length < max) {
            if (walker.currentNode.nodeType !== Node.TEXT_NODE) { parts.push(' '); continue; }
            const block = blockOf(walker.currentNode, el, known);
            if (last && block !== last) parts.push(' ');
            last = block;
            parts.push(walker.currentNode.data);
            length += walker.currentNode.data.length;
        }
        return clip(parts.join('').replace(/\s+/g, ' ').trim(), max);
    }

    // ---- Describing an element -------------------------------------------

    const ROLES = {
        button: 'button', select: 'combobox', textarea: 'textbox', img: 'image', iframe: 'frame',
        nav: 'navigation', main: 'main', header: 'banner', footer: 'contentinfo', form: 'form',
        dialog: 'dialog', table: 'table', li: 'listitem', ul: 'list', ol: 'list', p: 'paragraph',
        h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
        summary: 'button', label: 'label', video: 'video', audio: 'audio', canvas: 'canvas',
    };
    const INPUT_ROLES = {
        checkbox: 'checkbox', radio: 'radio', range: 'slider', button: 'button', submit: 'button',
        reset: 'button', image: 'button', search: 'searchbox', file: 'button',
    };

    function roleOf(el) {
        const explicit = (el.getAttribute('role') || '').trim().split(/\s+/)[0];
        if (explicit) return explicit;
        const tag = el.tagName.toLowerCase();
        if (tag === 'a') return el.hasAttribute('href') ? 'link' : 'generic';
        if (tag === 'input') return INPUT_ROLES[(el.type || 'text').toLowerCase()] || 'textbox';
        return ROLES[tag] || 'generic';
    }

    function frameOrigin(el) {
        const src = el.getAttribute('src');
        if (!src || el.hasAttribute('srcdoc') || /^about:/i.test(src)) return 'this page';
        try { return new URL(src, location.href).origin; } catch { return 'unknown'; }
    }

    // A short accessible name. What someone typed into a control is never part
    // of it: a field is named by its label, never by its value.
    function nameOf(el) {
        const by = el.getAttribute('aria-labelledby');
        if (by) {
            const root = el.getRootNode && el.getRootNode();
            // Only where the element itself lives: the page outside may use the same id for something else.
            const byId = id => root && typeof root.getElementById === 'function' ? root.getElementById(id) : null;
            const text = by.split(/\s+/).map(id => textOf(byId(id), 120)).filter(Boolean).join(' ');
            if (text) return clip(text, 120);
        }
        const aria = el.getAttribute('aria-label');
        if (aria && aria.trim()) return clip(aria.trim(), 120);
        const tag = el.tagName.toLowerCase();
        if (tag === 'input' && /^(button|submit|reset)$/i.test(el.type)) return clip(el.getAttribute('value') || el.type, 120);
        if ((tag === 'input' || tag === 'select' || tag === 'textarea') && el.labels && el.labels.length) {
            const text = [...el.labels].map(l => textOf(l, 120)).filter(Boolean).join(' ');
            if (text) return clip(text, 120);
        }
        if (tag === 'img') return clip(el.getAttribute('alt') || '', 120);
        if (tag === 'iframe') return clip(el.getAttribute('title') || 'a frame from ' + frameOrigin(el), 120);
        if (tag === 'input' || tag === 'select' || tag === 'textarea') {
            return clip(el.getAttribute('title') || el.getAttribute('placeholder') || '', 120);
        }
        return textOf(el, 120) || clip(el.getAttribute('title') || '', 120);
    }

    // ---- For finding it in the source ------------------------------------
    // Ten rows can each have a "Delete". These say which one was meant, and
    // what kind of thing stands beside it. What you point at gets quoted; what is
    // beside it does not, and neither do its id, its test id or its classes: a
    // page can put a person's name in any of them (Sophie, 2026-12-29).

    const TEST_IDS = ['data-testid', 'data-test', 'data-cy', 'data-qa'];
    const codeLike = w => !!w && w.length <= 40 && /^[a-z][\w:-]*$/i.test(w) && !/\d{3,}|[0-9a-f]{8,}/i.test(w);

    // A test id or a form name; the DOM path does not have these.
    function codeWord(el) {
        for (const a of TEST_IDS) if (codeLike(el.getAttribute(a))) return `[${a}=${el.getAttribute(a)}]`;
        return el.matches('input, select, textarea, button, form') && codeLike(el.getAttribute('name')) ? `[name=${el.getAttribute('name')}]` : '';
    }

    // The kind of a thing: a tag, a role or a type from the lists that HTML and ARIA fix.
    // A tag that is not on the list can be called anything, <alice-smith> too, so it is not told.
    const KNOWN_TAGS = new Set(('a abbr address area article aside audio b blockquote body br button canvas caption cite code col colgroup data datalist dd del ' +
        'details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr html i iframe img input ins kbd label ' +
        'legend li link main map mark menu meter nav object ol optgroup option output p picture pre progress q s samp search section select slot small source ' +
        'span strong sub summary sup svg table tbody td textarea tfoot th thead time tr track u ul var video wbr').split(' '));
    const KNOWN_ROLES = new Set([...Object.values(ROLES), ...Object.values(INPUT_ROLES), 'link', 'tab', 'tablist', 'tabpanel', 'menu',
        'menubar', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'listbox', 'switch', 'status', 'alert', 'alertdialog', 'toolbar',
        'tooltip', 'tree', 'treeitem', 'grid', 'gridcell', 'row', 'rowgroup', 'cell', 'columnheader', 'rowheader', 'search', 'region', 'article',
        'group', 'radiogroup', 'separator', 'progressbar', 'scrollbar', 'spinbutton', 'complementary', 'presentation', 'none']);
    function kindOf(el) {
        const own = el.tagName.toLowerCase(), tag = KNOWN_TAGS.has(own) ? own : 'another element', role = (el.getAttribute('role') || '').trim().split(/\s+/)[0];
        return tag + (tag === 'input' ? `[type=${el.type}]` : '') + (KNOWN_ROLES.has(role) ? `[role=${role}]` : '');
    }

    // The nearest thing drawn on one side. An only child asks for its parent's
    // neighbour, and then it says that this one stands outside.
    function neighbour(el, side) {
        for (let node = el, up = 0; node && node !== document.body && up < 3; node = node.parentElement, up++) {
            for (let n = node[side]; n; n = n[side]) {
                if (!n.matches('script, style, template, noscript, [' + UI + ']') && n.checkVisibility(SEEN)) return (up ? '(outside) ' : '') + kindOf(n);
            }
        }
        return null;
    }

    // Counted as the source does, hidden ones too: whoever looks there meets
    // them all. What a hidden one says is compared here and goes no further.
    const counted = (el, list) => {
        if (list.length < 2) return null;
        const hidden = list.filter(e => e !== el && !e.checkVisibility(SEEN)).length;
        return { number: list.indexOf(el) + 1, of: list.length, ...(hidden ? { hidden } : {}) };
    };
    const saysItself = el => (el.getAttribute('aria-label') || (el.matches('input') ? el.getAttribute('value') : el.textContent) || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();

    // The third of ten with the same role and the same words. Null when it is the only one.
    function whichOf(el) {
        const root = el.getRootNode(), all = root.querySelectorAll(CSS.escape(el.localName));
        if (all.length > 1000) return null;   // too many to go through while a person waits
        const role = roleOf(el), says = saysItself(el);
        const which = counted(el, [...all].filter(e => e === el || (roleOf(e) === role && saysItself(e) === says)));
        if (!which || !root.host) return which;
        // Counted inside a component. When there are several of those, say which one.
        const hosts = [...root.host.getRootNode().querySelectorAll(CSS.escape(root.host.localName))];
        return { ...which, component: { number: hosts.indexOf(root.host) + 1, of: hosts.length } };
    }

    // The first of five <li> in its list, whatever they say.
    function placeOf(el) {
        const parent = el.parentElement;
        const place = parent && counted(el, [...parent.children].filter(e => e.localName === el.localName));
        return place && { ...place, in: kindOf(parent) };
    }

    function describe(el) {
        const r = el.getBoundingClientRect();
        const d = {
            role: roleOf(el),
            name: nameOf(el),
            tag: el.tagName.toLowerCase(),
            disabled: el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true',
            box: [r.left, r.top, r.width, r.height].map(Math.round),
            dom: domPath(el),
            text: textOf(el, 400),
        };
        if (d.tag === 'iframe') d.frame = frameOrigin(el);
        const code = codeWord(el), which = whichOf(el), place = placeOf(el);
        const before = neighbour(el, 'previousElementSibling'), after = neighbour(el, 'nextElementSibling');
        if (code) d.code = code;
        if (which) d.which = which;
        if (place) d.place = place;
        if (before || after) d.near = { before, after };
        return d;
    }

    // What a person would call the thing they clicked: the nearest element with
    // a meaning of its own, not the bare span inside a button.
    const MEANINGFUL = 'a[href], button, input, select, textarea, label, summary, [role], img, iframe, ' +
        'video, audio, canvas, h1, h2, h3, h4, h5, h6, li, p, td, th, dialog';

    // Whether an element puts anything of its own on the screen: a background
    // colour or picture. A see-through container under something is not a layer
    // a person would mean.
    function colorAlpha(color) {
        if (!color) return 0;
        const s = color.trim().toLowerCase();
        if (s === 'transparent') return 0;
        const m = s.match(/^[a-z-]+\(([^)]+)\)$/);
        if (!m) return 1;
        const body = m[1];
        const slash = body.indexOf('/');
        let raw = null;
        if (slash !== -1) {
            raw = body.slice(slash + 1).trim();
        } else if (body.includes(',')) {
            const parts = body.split(',');
            if (parts.length >= 4) raw = parts[3].trim();
        }
        if (raw === null) return 1;
        if (raw === 'none') return 0;
        const n = parseFloat(raw);
        if (Number.isNaN(n)) return 0;
        return raw.endsWith('%') ? n / 100 : n;
    }

    function paints(el) {
        const cs = getComputedStyle(el);
        if (cs.backgroundImage && cs.backgroundImage !== 'none') return true;
        return colorAlpha(cs.backgroundColor) > 0;
    }

    // Shadow-aware containment: Element.prototype.contains stops at shadow
    // boundaries, so without this a shadow host would appear as a second layer
    // underneath the button inside its own shadow root.
    function holds(outer, inner) {
        if (!outer || !inner) return false;
        if (outer.contains(inner)) return true;
        let root = inner.getRootNode && inner.getRootNode();
        while (root && root.host) {
            if (outer === root.host || outer.contains(root.host)) return true;
            root = root.host.getRootNode && root.host.getRootNode();
        }
        return false;
    }

    function deepElementsFromPoint(x, y) {
        const out = [];
        const seen = new Set();
        function walk(root) {
            if (!root || typeof root.elementsFromPoint !== 'function') return;
            for (const e of root.elementsFromPoint(x, y)) {
                if (seen.has(e)) continue;
                seen.add(e);
                if (e.closest('[' + UI + '], #pocket-sand-piercer-root')) continue;
                if (e.shadowRoot) walk(e.shadowRoot);
                out.push(e);
            }
        }
        walk(document);
        return out;
    }

    // Under the point, top first, one element per layer: an element that holds
    // one already listed is the same layer, seen further down. Below the top,
    // only what means something or paints something counts as a layer.
    function layersAt(x, y, max = 4) {
        const stack = deepElementsFromPoint(x, y);
        const layers = [];
        for (const e of stack) {
            if (e === document.documentElement || e === document.body) break;
            const rep = e.closest(MEANINGFUL) || e;
            if (rep === document.body || rep === document.documentElement) continue;
            if (layers.some(l => l === rep || holds(rep, l) || holds(l, e))) continue;
            if (layers.length && !rep.matches(MEANINGFUL) && !paints(rep)) continue;
            layers.push(rep);
            if (layers.length === max) break;
        }
        return layers;
    }

    // Empty space, or something that fills nearly the whole view, is a report
    // about the page. Only the part inside the view counts: a column three
    // screens tall is still a column (Sophie's case).
    function looksLikePage(layers) {
        if (!layers.length) return true;
        const r = layers[0].getBoundingClientRect();
        const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
        const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
        return w * h >= 0.9 * innerWidth * innerHeight;
    }

    function browser() {
        const ua = navigator.userAgentData;
        if (ua && ua.brands) {
            const b = ua.brands.find(x => !/not.?a.?brand/i.test(x.brand) && x.brand !== 'Chromium')
                || ua.brands.find(x => x.brand === 'Chromium');
            if (b) return `${b.brand} ${b.version}${ua.platform ? ' on ' + ua.platform : ''}`;
        }
        const m = navigator.userAgent.match(/Chrome\/(\d+)/);
        return m ? `Chrome ${m[1]}` : 'unknown';
    }

    function shortAddress() {
        return location.origin === 'null' ? location.protocol + location.pathname
            : location.origin + location.pathname;
    }

    // ---- The card ------------------------------------------------------------

    function cardResize() { card?.refit(); }

    function close() {
        if (!card) return;
        const { host, token, dialog } = card;
        card = null;
        // Closed before it is removed, a dialog hands the focus back to where it was. It must not
        // call close() once more when its event comes: a newer card may be up by then.
        if (dialog) {
            dialog.removeEventListener('close', close);
            if (dialog.open) dialog.close();
        }
        window.removeEventListener("resize", cardResize);
        host.remove();
        chrome.runtime.sendMessage({ type: 'report-drop', token }).catch(() => {});
        document.removeEventListener('keydown', onKey, true);
        cardChanged();
    }

    function onKey(e) {
        if (e.key === 'Escape') close();
    }

    // The card says it is done, or that its size changed, by naming its own
    // token: a late word from an older card can never reach a newer one.
    chrome.runtime.onMessage.addListener(msg => {
        if (!msg || !card || msg.token !== card.token) return;
        if (msg.type === 'report-done') close();
        else if (msg.type === 'report-scale') card.size(clampScale(msg.scale), true);
    });

    const CARD_W = 470, CARD_H = 600, BAR = 34;
    const clampScale = s => Math.min(1.5, Math.max(0.75, Number(s) || 1));
    const CARD_CSS = `
        :host { all: initial; }
        dialog::backdrop { background: transparent; }
        .bar { box-sizing: border-box; height: ${BAR}px; display: flex; align-items: center; gap: 8px;
               padding: 0 6px 0 12px; background: #ffda65; color: #15171f; border-radius: 10px 10px 0 0;
               font: 600 16px system-ui, sans-serif; cursor: move; user-select: none; touch-action: none; }
        .title { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
        .site { font-weight: normal; opacity: 0.85; }
        .x { font: 600 20px/1 system-ui, sans-serif; color: #15171f; background: transparent; border: 0;
             padding: 2px 8px; border-radius: 6px; cursor: pointer; }
        .x:hover { background: rgba(255,255,255,0.2); }
        iframe { display: block; }
    `;

    // Is a modal dialog (or something in full screen) open? The browser draws it over every
    // z-index and lets nothing outside it be clicked. One inside a component is found from
    // what was pointed at.
    function modalOpen(el) {
        if (document.querySelector(':modal')) return true;
        for (; el; el = el.parentElement || el.getRootNode().host) if (el.matches?.(':modal')) return true;
        return false;
    }

    async function open(...what) {
        close();
        const mine = ++opening;
        coming = true;
        cardChanged();
        try { return await show(mine, ...what); }
        finally { if (mine === opening) { coming = false; cardChanged(); } }
    }

    async function show(mine, layers, page, x = 40, y = 40) {
        const base = {
            found: new Date().toISOString(),
            url: shortAddress(),
            host: location.hostname,
            route: location.pathname,
            version: chrome.runtime.getManifest().version,
            browser: browser(),
            viewport: [innerWidth, innerHeight],
        };
        const full = location.href;
        const offer = await chrome.runtime.sendMessage({ type: 'report-offer', payload: {
            base,
            full: full !== base.url ? full : '',
            layers: layers.map(describe),
            page,
        } }).catch(() => null);
        const token = offer && offer.token;
        if (!token) return null;
        if (mine !== opening) {   // a newer card was asked for while this one was being handed over
            chrome.runtime.sendMessage({ type: 'report-drop', token }).catch(() => {});
            return null;
        }

        const scale = clampScale((await chrome.storage.local.get('bugJarCardScale').catch(() => ({}))).bugJarCardScale || 1);
        if (mine !== opening) {
            chrome.runtime.sendMessage({ type: 'report-drop', token }).catch(() => {});
            return null;
        }
        const host = document.createElement('div');
        host.setAttribute(UI, '');
        // Over a modal dialog only another modal can be used, so there the card is one, in our own
        // shadow and not in the page's dialog: the note then survives that the page closes its own.
        const modal = modalOpen(layers[0]);
        const box = modal ? document.createElement('dialog') : host;
        if (modal) host.style.cssText = 'all: initial; display: contents;';
        box.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; display: block;' +
            'border-radius: 10px; box-shadow: 0 8px 28px rgba(0,0,0,0.35);';
        const root = host.attachShadow({ mode: 'closed' });
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(CARD_CSS);
        root.adoptedStyleSheets = [sheet];

        // The title bar is ours on the page: drag it to move the card.
        const bar = document.createElement('div');
        bar.className = 'bar';
        const title = document.createElement('span');
        title.className = 'title';
        title.textContent = '🐞 Bug Jar';
        const site = document.createElement('span');
        site.className = 'site';
        site.textContent = ' · ' + (location.hostname || 'local file');
        const x0 = document.createElement('button');
        x0.className = 'x';
        x0.title = 'Close';
        x0.textContent = '×';
        x0.addEventListener('click', close);
        title.append(site);
        bar.append(title, x0);

        const frame = document.createElement('iframe');
        frame.src = chrome.runtime.getURL('bug-jar/card.html') + (scale !== 1 ? '?s=' + scale : '') + '#' + token;
        frame.title = 'Bug Jar';
        // A page with Cross-Origin-Embedder-Policy lets in only frames that promise to bring no
        // cookies. The card has none. (A fixed address would do too, but pages could then recognise us.)
        frame.credentialless = true;
        // Focus follows the card, so the person can type straight away.
        frame.addEventListener('load', () => { if (card && card.token === token) frame.focus(); });
        if (modal) { box.append(bar, frame); root.append(box); box.addEventListener('close', close); }
        else root.append(bar, frame);

        // While the button is held, the move is followed on the window, and the
        // card's frame stops taking the pointer: a move over it would otherwise go
        // into the frame, release and all, and the drag would never end.
        let drag = null;
        const follow = e => {
            if (!drag) return;
            if (!(e.buttons & 1)) { stop(); return; }
            place(e.clientX - drag.dx, e.clientY - drag.dy);
        };
        const stop = () => {
            drag = null;
            frame.style.pointerEvents = '';
            removeEventListener('pointermove', follow, true);
            removeEventListener('pointerup', stop, true);
            removeEventListener('pointercancel', stop, true);
        };
        bar.addEventListener('pointerdown', e => {
            if (e.button !== 0 || e.composedPath().includes(x0)) return;
            e.preventDefault();
            try { bar.setPointerCapture(e.pointerId); } catch (_) {}
            const r = box.getBoundingClientRect();
            drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
            frame.style.pointerEvents = 'none';
            addEventListener('pointermove', follow, true);
            addEventListener('pointerup', stop, true);
            addEventListener('pointercancel', stop, true);
        });

        // Keeps the bar on screen, so the card can always be dragged back.
        function place(left, top) {
            const w = box.offsetWidth || 0;
            box.style.left = Math.round(Math.max(0, Math.min(left, innerWidth - w))) + 'px';
            box.style.top = Math.round(Math.max(0, Math.min(top, innerHeight - box.offsetHeight))) + 'px';
        }
        // The card's size follows its scale; when it changes, the right edge stays
        // where it was, since the grip is on the left.
        let currentScale = scale;
        function size(s, keepRight) {
            currentScale = s;
            const right = box.getBoundingClientRect().right;
            const w = Math.min(Math.round(CARD_W * s), innerWidth - 16);
            const h = Math.min(Math.round(CARD_H * s), innerHeight - 16 - BAR);
            frame.style.cssText = `all: initial; display: block; width: ${w}px; height: ${h}px; border: 0; color-scheme: light;` +
                'border-radius: 0 0 10px 10px;';
            bar.style.width = w + 'px';
            if (keepRight) place(right - w, box.getBoundingClientRect().top);
        }

        (document.body || document.documentElement).append(host);
        if (modal) box.showModal();
        size(scale, false);
        const w = box.offsetWidth, h = box.offsetHeight;
        place(Math.min(x + 12, innerWidth - w - 16), Math.min(y + 12, innerHeight - h - 8));
        card = { host, token, dialog: modal ? box : null, size, refit: () => size(currentScale, true) };
        window.addEventListener("resize", cardResize);
        document.addEventListener('keydown', onKey, true);
        return token;
    }

    // ---- Arming: the shield ----------------------------------------------------

    // The pointer: a ladybird that is still an arrow, its tip at (5, 2).
    const BUG = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'%3E %3Cpath d='M5 2 L5 25 L10 20 L14 29 L17.5 27.5 L13.5 18.5 L20.5 18.5 Z' fill='%23fff' stroke='%23fff' stroke-width='3' stroke-linejoin='round'/%3E %3Cg stroke='%23fff' stroke-width='3' stroke-linecap='round' fill='none'%3E %3Cpath d='M6 11 L1.8 9.5'/%3E%3Cpath d='M6 16 L1.6 16.5'/%3E%3Cpath d='M6 21 L2 23.5'/%3E %3Cpath d='M10 10 L13.5 7.5'/%3E%3Cpath d='M13.5 14 L18 13'/%3E%3Cpath d='M17 17.5 L21.5 20'/%3E %3C/g%3E %3Cg stroke='%23111' stroke-width='1.4' stroke-linecap='round' fill='none'%3E %3Cpath d='M6 11 L1.8 9.5'/%3E%3Cpath d='M6 16 L1.6 16.5'/%3E%3Cpath d='M6 21 L2 23.5'/%3E %3Cpath d='M10 10 L13.5 7.5'/%3E%3Cpath d='M13.5 14 L18 13'/%3E%3Cpath d='M17 17.5 L21.5 20'/%3E %3C/g%3E %3Cpath d='M5 2 L5 25 L10 20 L14 29 L17.5 27.5 L13.5 18.5 L20.5 18.5 Z' fill='%23d42a1f' stroke='%23111' stroke-width='1.2' stroke-linejoin='round'/%3E %3Cpath d='M5 2 L5 8 L10.8 7.8 Z' fill='%23111'/%3E %3Ccircle cx='7.4' cy='12.6' r='1.5' fill='%23111'/%3E%3Ccircle cx='11.6' cy='14.2' r='1.4' fill='%23111'/%3E %3Ccircle cx='7.6' cy='18.8' r='1.4' fill='%23111'/%3E%3Ccircle cx='12.6' cy='23.6' r='1.1' fill='%23111'/%3E %3C/svg%3E";
    const SHIELD_CSS = `
        .shield { position: fixed; inset: 0; cursor: url("${BUG}") 5 2, crosshair; }
        .outline { position: fixed; display: none; pointer-events: none; box-sizing: border-box;
                   border: 2px solid #ffda65; background: rgba(255, 218, 101, 0.12); border-radius: 3px; }
        .notice { position: fixed; top: 10px; left: 50%; transform: translateX(-50%); cursor: default;
                  display: flex; flex-wrap: wrap; justify-content: center; gap: 6px 8px; align-items: center;
                  max-width: calc(100vw - 24px); box-sizing: border-box;
                  font: 600 16px system-ui, sans-serif; color: #fff; background: #20232e;
                  padding: 5px 6px 5px 14px; border-radius: 18px; box-shadow: 0 4px 14px rgba(0,0,0,0.3); }
        .notice button { font: 600 15px system-ui, sans-serif; color: #fff; background: transparent;
                         border: 1px solid rgba(255,255,255,0.8); border-radius: 12px; padding: 3px 10px; cursor: pointer; }
    `;

    let used = false;      // whether it was ever armed on this page
    let armed = null;      // { timer, host, outline, pageButton, cancelButton, notice }
    let swallow = 0;       // the rest of the picking click is ours too, until it ends (or 5 s)

    // AutoClicker pauses its clickers while the page is being reported. In this
    // frame its script shares our world; the worker tells the other frames.
    function tellClickers(on) {
        if (window.__MT_JAR) window.__MT_JAR(on);
        chrome.runtime.sendMessage({ type: 'report-pointing', on }).catch(() => {});
    }

    function disarm() {
        if (!armed) return;
        clearTimeout(armed.timer);
        armed.watch.disconnect();
        armed.host.remove();
        armed = null;
        tellClickers(false);
    }

    function arm({ timeout = 60000 } = {}) {
        disarm();
        close();
        const host = document.createElement('div');
        host.setAttribute(UI, '');
        host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647;';
        const root = host.attachShadow({ mode: 'closed' });
        // A constructed sheet: no inline <style> for a page's policy to judge.
        // (Chrome lets a content script's inline styles through a strict page
        // today too; the test checks the pointer on such a page either way.)
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(SHIELD_CSS);
        root.adoptedStyleSheets = [sheet];
        const shield = document.createElement('div');
        shield.className = 'shield';
        const outline = document.createElement('div');
        outline.className = 'outline';
        const notice = document.createElement('div');
        notice.className = 'notice';
        const words = document.createElement('span');
        words.textContent = 'Click what is wrong · Esc to cancel';
        const pageButton = document.createElement('button');
        pageButton.textContent = 'The whole page';
        const cancelButton = document.createElement('button');
        cancelButton.textContent = 'Cancel';
        notice.append(words, pageButton, cancelButton);
        root.append(shield, outline, notice);

        // The outline follows what a click would pick.
        let frameAsked = false, at = null;
        shield.addEventListener('pointermove', e => {
            at = [e.clientX, e.clientY];
            if (frameAsked) return;
            frameAsked = true;
            requestAnimationFrame(() => {
                frameAsked = false;
                if (!armed || !at) return;
                const [top] = layersAt(at[0], at[1], 1);
                if (!top || looksLikePage([top])) { outline.style.display = 'none'; return; }
                const r = top.getBoundingClientRect();
                Object.assign(outline.style, { display: 'block', left: r.left + 'px', top: r.top + 'px',
                    width: r.width + 'px', height: r.height + 'px' });
            });
        });

        document.documentElement.append(host);
        // Over a modal dialog, a popover is drawn on top and still lets the press through to
        // what is pointed at. The buttons are found by their place, in the press itself.
        if (modalOpen()) { host.popover = 'manual'; host.showPopover(); }
        // Without its shield it would be armed unseen, and take the person's
        // next press: when the page takes the shield away, that is the end.
        const watch = new MutationObserver(() => {
            if (!host.isConnected || host.parentNode !== document.documentElement) disarm();
        });
        watch.observe(document, { childList: true });
        watch.observe(document.documentElement, { childList: true });
        used = true;
        armed = { timer: setTimeout(disarm, timeout), watch, host, outline, pageButton, cancelButton, notice };
        tellClickers(true);
        return true;
    }

    const inside = (el, e) => {
        const r = el.getBoundingClientRect();
        return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    };

    // At document_start, so these come before any listener of the page's.
    // Only a real press picks: a click made by a script, the page's own or
    // AutoClicker's, is not the person's and passes by.
    window.addEventListener('pointerdown', e => {
        if (!e.isTrusted) return;
        if (!armed) { swallow = 0; return; }   // a new press is the page's again
        if (e.button !== 0 && e.button !== 2) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        // Not a short timer: opening the card can stall the page, and the button's
        // release may come late. The click ends with its click or auxclick.
        swallow = Date.now() + 5000;
        const { pageButton, cancelButton, notice } = armed;
        if (inside(cancelButton, e)) { disarm(); return; }
        if (inside(pageButton, e)) { disarm(); open([], true, e.clientX, e.clientY); return; }
        if (inside(notice, e)) return;
        const layers = layersAt(e.clientX, e.clientY);
        disarm();
        open(layers, looksLikePage(layers), e.clientX, e.clientY);
    }, true);
    for (const type of ['mousedown', 'mouseup', 'pointerup', 'pointercancel', 'click', 'auxclick', 'contextmenu']) {
        window.addEventListener(type, e => {
            if (!e.isTrusted) return;
            if (!armed && Date.now() > swallow) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            // Native Enter and Space activation has no pointerdown. At the
            // window the closed shadow retargets the click to its host.
            if (armed && type === 'click' && e.detail === 0 && e.target === armed.host) {
                const { pageButton, cancelButton, notice } = armed;
                const button = notice.getRootNode().activeElement;
                if (button === pageButton || button === cancelButton) {
                    disarm();
                    if (button === pageButton) open([], true);
                }
            }
            // click or auxclick comes last; contextmenu can come before the button is let go.
            if (type === 'click' || type === 'auxclick') swallow = 0;
        }, true);
    }
    window.addEventListener('keydown', e => {
        if (armed && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); disarm(); }
    }, true);
    document.addEventListener('visibilitychange', () => { if (document.hidden) disarm(); });

    chrome.runtime.onMessage.addListener((msg, sender, reply) => {
        if (msg && msg.type === 'report-arm') reply({ armed: arm() });
    });

    return { arm, disarm, close, describe, layersAt, textOf, domPath, UI, get armed() { return !!armed; }, get used() { return used; },
        // By reference: the mark is an attribute, and the page can write it too.
        owns: el => !!el && (el === (armed && armed.host) || el === (card && card.host)),
        get cardUp() { return coming || !!(card && card.host.isConnected); },
        get busy() { return !!armed || !!(card && card.host.isConnected); } };
})();
