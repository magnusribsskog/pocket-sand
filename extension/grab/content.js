// Pocket Sand — Grab · page half (injected on demand by grab/background.js)
//
// Finds every image under the last right-click point, through any layers
// lying on top of it, and shows them on a small card. See background.js for
// what each button does and where the line is.
//
// The point comes from unlock/content.js (window.__MT_LAST_CTX), which runs
// in every frame from document_start and shares this isolated world.

(() => {
    "use strict";
    if (window.__MTG) return;

    const OUR_HOSTS = new Set(["pocket-sand-root", "pocket-sand-piercer-root", "pocket-sand-grab-root",
                               "pocket-sand-unlock-note"]);
    const MAX_CANDIDATES = 6;

    // ── Finding ─────────────────────────────────────────────────────────────
    // Every element under the point, topmost first, looking inside open
    // shadow roots as well (elementsFromPoint stops at a shadow host).
    function stackAt(x, y) {
        const out = [], seen = new Set();
        const walk = (root) => {
            for (const el of root.elementsFromPoint(x, y)) {
                if (seen.has(el)) continue;
                seen.add(el);
                if (el.shadowRoot && el.shadowRoot.elementsFromPoint) walk(el.shadowRoot);
                out.push(el);
            }
        };
        walk(document);
        return out.filter(el => !(el.id && OUR_HOSTS.has(el.id)));
    }

    const cssUrls = (bg) => {
        const out = [];
        if (!bg || bg === "none") return out;
        const re = /url\(\s*(['"]?)(.*?)\1\s*\)/g;
        let m;
        while ((m = re.exec(bg))) out.push(m[2]);
        return out;
    };
    const abs = (u) => { try { return new URL(u, document.baseURI).href; } catch (_) { return null; } };

    // What an element shows, as zero or more candidates.
    function imagesOf(el) {
        const found = [];
        const tag = el.localName;
        if (tag === "img" && (el.currentSrc || el.src))
            found.push({ kind: "image", url: abs(el.currentSrc || el.src), w: el.naturalWidth, h: el.naturalHeight });
        else if (tag === "input" && el.type === "image" && el.src)
            found.push({ kind: "image", url: abs(el.src) });
        else if (tag === "video")
            found.push({ kind: "video frame", url: el.poster ? abs(el.poster) : null, poster: !!el.poster,
                         w: el.videoWidth, h: el.videoHeight });
        else if (tag === "canvas")
            found.push({ kind: "canvas", canvas: el, w: el.width, h: el.height });
        else if (tag === "svg" && !el.ownerSVGElement)
            found.push({ kind: "drawing (SVG)" });
        else if (tag === "image" && el.namespaceURI === "http://www.w3.org/2000/svg") {
            const href = el.getAttribute("href") || el.getAttribute("xlink:href");
            if (href) found.push({ kind: "image", url: abs(href) });
        }
        for (const pseudo of [null, "::before", "::after"]) {
            let bg;
            try { bg = getComputedStyle(el, pseudo).backgroundImage; } catch (_) { continue; }
            for (const u of cssUrls(bg)) found.push({ kind: "background image", url: abs(u) });
        }
        return found;
    }

    // Elements the browser's hit test leaves out. elementsFromPoint skips
    // anything with pointer-events: none, and "make the photo ignore the
    // mouse" is a common way to stop it being saved (Flickr's viewer,
    // 2026-12-08: Grab found nothing there). So also look by box: every
    // element whose rectangle covers the point and that is actually drawn.
    // Only run on demand, once per right-click, so walking the page is fine.
    function coveringAt(x, y, skip) {
        const out = [];
        const walk = (root) => {
            for (const el of root.querySelectorAll("*")) {
                if (el.shadowRoot) walk(el.shadowRoot);
                if (skip.has(el) || (el.id && OUR_HOSTS.has(el.id))) continue;
                const r = el.getBoundingClientRect();
                if (r.width < 1 || r.height < 1 || x < r.left || x >= r.right || y < r.top || y >= r.bottom) continue;
                const cs = getComputedStyle(el);
                if (cs.pointerEvents !== "none") continue;   // anything else the hit test already saw or ruled out
                if (cs.visibility === "hidden" || parseFloat(cs.opacity) < 0.05) continue;
                if (!clipsAllow(el, x, y)) continue;
                out.push(el);
            }
        };
        walk(document);
        return out;
    }
    // A box can cover the point while an ancestor's overflow clip hides that
    // part of it (a slide waiting outside a carousel's window). Check them.
    function clipsAllow(el, x, y) {
        for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
            const ov = getComputedStyle(a).overflow;
            if (ov === "visible") continue;
            const r = a.getBoundingClientRect();
            if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) return false;
        }
        return true;
    }

    function find(x, y) {
        const stack = stackAt(x, y);
        const out = [], urls = new Set();
        const take = (el, extra) => {
            for (const c of imagesOf(el)) {
                if (c.url && urls.has(c.url)) continue;
                if (c.url) urls.add(c.url);
                Object.assign(c, extra, { el });
                out.push(c);
            }
        };
        stack.forEach((el, depth) => {
            // Layers drawn above it that are not its own ancestors: the
            // overlays it sits under.
            take(el, { under: stack.slice(0, depth).filter(o => !o.contains(el)).length });
        });
        // Then what the mouse cannot reach. Later in the document usually means
        // drawn on top, so those come first: a rough order, not a promise.
        const hidden = coveringAt(x, y, new Set(stack)).reverse();
        for (const el of hidden) take(el, { hidden: true, under: 0 });
        return out.slice(0, MAX_CANDIDATES);
    }

    // ── Saving ──────────────────────────────────────────────────────────────
    function nameFor(c, ext) {
        let base = "";
        if (c.url && !/^data:/i.test(c.url)) {
            try {
                const u = new URL(c.url);
                base = decodeURIComponent(u.pathname.split("/").pop() || "");
            } catch (_) {}
        }
        base = base.replace(/[^\w.\-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80);
        if (!base) base = "image-" + (location.hostname || "page").replace(/[^\w.\-]+/g, "_");
        if (!base.toLowerCase().endsWith("." + ext)) base = base.replace(/\.[a-z0-9]{2,5}$/i, "") + "." + ext;
        return base;
    }
    const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp",
                  "image/avif": "avif", "image/bmp": "bmp", "image/x-icon": "ico",
                  "image/vnd.microsoft.icon": "ico" };
    const MAX_IMAGE_BYTES = 40 * 1024 * 1024;

    const api = { lastFound: [] };

    function download(blob, name) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = name; a.style.display = "none";
        document.documentElement.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
    function webImage(c) {
        return c.url && c.kind !== "video frame" && /^https?:/i.test(c.url);
    }

    // A new request subject to the page's usual same-origin and CORS rules.
    // Keep credentials on the page's own origin and refuse redirects.
    async function fetchImage(url) {
        const response = await fetch(url, { mode: "cors", credentials: "same-origin", redirect: "error", cache: "no-store" });
        const type = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (!response.ok) throw new Error(`the server answered ${response.status}`);
        if (!Object.hasOwn(EXT, type) || !response.body) throw new Error("this address did not return a supported raster image");
        const reader = response.body.getReader();
        const chunks = [];
        let size = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                size += value.byteLength;
                if (size > MAX_IMAGE_BYTES) throw new Error("the image is larger than 40 MiB");
                chunks.push(value);
            }
        } catch (error) {
            await reader.cancel().catch(() => {});
            throw error;
        } finally {
            reader.releaseLock();
        }
        return new Blob(chunks, { type });
    }

    async function saveImage(c) {
        const blob = c.canvas
            ? await new Promise(resolve => c.canvas.toBlob(resolve, "image/png"))
            : await fetchImage(c.url);
        if (!blob) throw new Error("the canvas could not be exported");
        download(blob, nameFor(c, EXT[blob.type]));
    }

    // ── The card ────────────────────────────────────────────────────────────
    let host = null;
    function close() {
        if (host) host.remove();
        host = null;
        removeEventListener("keydown", onKey, true);
        removeEventListener("mousedown", onOutside, true);
    }
    function onKey(e) { if (e.key === "Escape") { e.stopPropagation(); close(); } }
    function onOutside(e) { if (host && !e.composedPath().includes(host)) close(); }

    function describe(c) {
        const bits = [c.kind];
        if (c.w && c.h) bits.push(`${c.w}×${c.h}`);
        if (c.url && /^https?:/i.test(c.url)) { try { bits.push(new URL(c.url).hostname); } catch (_) {} }
        if (c.under) bits.push(`under ${c.under} layer${c.under > 1 ? "s" : ""}`);
        if (c.hidden) bits.push("set to ignore the mouse");
        return bits.join(" · ");
    }

    function show(list, x, y) {
        close();
        host = document.createElement("div");
        host.id = "pocket-sand-grab-root";
        (window.__PS_HOSTS ||= new WeakSet()).add(host);
        host.style.cssText = "position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;";
        const root = host.attachShadow({ mode: "open" });
        root.innerHTML = `<style>
            * { box-sizing: border-box; }
            .card { position: fixed; width: min(368px, 100vw - 16px); max-height: 70vh; overflow: auto;
                    background: #191c26; color: #f6f6fa; border: 1px solid #555969; border-radius: 14px;
                    padding: 12px 14px; direction: ltr; text-align: left; letter-spacing: normal; text-transform: none;
                    font: 13px/1.45 "Segoe UI", system-ui, sans-serif; box-shadow: 0 8px 32px #0005; }
            .h { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 15px; margin-bottom: 8px; }
            .h svg { width: 20px; height: 20px; stroke: #ffda65; fill: none; stroke-width: 1.8; }
            .x { cursor: pointer; background: #292d3b; border: 0; border-radius: 8px;
                 color: #f6f6fa; font: inherit; width: 28px; height: 28px; margin-left: auto; }
            .row { display: flex; gap: 12px; padding: 12px 0; border-top: 1px solid #373b49; }
            .th { width: 62px; height: 62px; flex: none; background: #101219 center/contain no-repeat;
                  border: 1px solid #373b49; border-radius: 8px; display: grid; place-items: center;
                  font: bold 11px monospace; color: #b3b8ca; }
            .meta { overflow-wrap: anywhere; margin-bottom: 8px; }
            .btns { display: flex; flex-wrap: wrap; gap: 6px; }
            .b { cursor: pointer; text-decoration: none; background: #292d3b; color: #f6f6fa;
                 border: 1px solid #555969; border-radius: 8px; font: inherit; font-weight: 650; padding: 5px 10px; }
            button.b:enabled { background: #ffda65; color: #15171f; border-color: transparent; }
            button.b:enabled:hover { background: #ffe79a; }
            .x:hover, a:hover { color: #ffda65; }
            :focus-visible { outline: 2px solid #ffda65; outline-offset: 2px; }
            .b:disabled { color: #b3b8ca; cursor: default; }
            .msg { font-size: 12px; color: #73e5be; overflow-wrap: anywhere; }
            .msg:not(:empty) { margin-top: 6px; }
            .msg.bad { color: #ff9995; }
            .none, .foot { color: #b3b8ca; }
            .foot { border-top: 1px solid #373b49; padding-top: 10px; font-size: 12px; }
            .none { padding: 6px 0 14px; }
        </style><div class="card" role="dialog" aria-label="Images under the pointer">
            <div class="h"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/>
                <circle cx="9" cy="10" r="2"/><path d="m4 18 5-4 3 2 5-6 4 5"/></svg>
                <span>Images under the pointer</span><button class="x" aria-label="Close">✕</button></div>
            <div class="list"></div>
            <div class="foot">Web images are requested again under this page’s browser permissions · Esc closes</div></div>`;
        const card = root.querySelector(".card");
        root.querySelector(".x").addEventListener("click", close);
        const listEl = root.querySelector(".list");

        if (!list.length) {
            const d = document.createElement("div");
            d.className = "none";
            d.textContent = "No image here, through any of the layers under the pointer.";
            listEl.appendChild(d);
        }
        for (const c of list) {
            const row = document.createElement("div");
            row.className = "row";
            const th = document.createElement("div");
            th.className = "th";
            // The candidate list itself must not start a web request.
            let thumb = c.url && /^(data|blob):/i.test(c.url) ? c.url : null;
            if (c.canvas) { try { thumb = c.canvas.toDataURL("image/png"); } catch (_) { thumb = null; } }
            // CSS.escape-free: the URL goes in through the style property, never as markup.
            if (thumb) th.style.backgroundImage = `url(${JSON.stringify(thumb)})`;
            else if (webImage(c)) th.textContent = "WEB";
            const body = document.createElement("div");
            body.style.flex = "1";
            const meta = document.createElement("div");
            meta.className = "meta";
            meta.textContent = describe(c);
            const btns = document.createElement("div");
            btns.className = "btns";
            const msg = document.createElement("div");
            msg.className = "msg";
            msg.setAttribute("role", "status");
            const canSave = c.canvas || webImage(c) || (c.url && /^(data|blob):/i.test(c.url) && c.kind !== "video frame");
            const save = document.createElement("button");
            save.className = "b";
            save.textContent = c.canvas ? "Export canvas" : "Save image";
            save.disabled = !canSave;
            if (!canSave) save.title = "There is no supported image file to save for this item";
            save.addEventListener("click", async (event) => {
                if (!event.isTrusted || save.disabled) return;
                save.disabled = true;
                msg.classList.remove("bad");
                msg.textContent = "Saving…";
                try {
                    await saveImage(c);
                    msg.textContent = "Sent to Downloads.";
                } catch (error) {
                    msg.classList.add("bad");
                    msg.textContent = "Couldn't save the image. " + error.message;
                } finally {
                    save.disabled = false;
                }
            });
            btns.appendChild(save);
            if (webImage(c)) {
                const open = document.createElement("a");
                open.className = "b";
                open.textContent = "Open";
                open.href = c.url;
                open.target = "_blank";
                open.rel = "noopener noreferrer";
                open.addEventListener("click", (event) => {
                    if (!event.isTrusted) event.preventDefault();
                });
                btns.appendChild(open);
            }
            body.append(meta, btns, msg);
            row.append(th, body);
            listEl.appendChild(row);
        }

        document.documentElement.appendChild(host);
        const w = card.offsetWidth, h = card.offsetHeight;
        card.style.left = Math.max(8, Math.min(x + 8, innerWidth - w - 8)) + "px";
        card.style.top = Math.max(8, Math.min(y + 8, innerHeight - h - 8)) + "px";
        addEventListener("keydown", onKey, true);
        addEventListener("mousedown", onOutside, true);
    }

    function openAtLast() {
        const p = window.__MT_LAST_CTX;
        if (!p) return "no-point";
        const list = find(p.clientX, p.clientY);
        api.lastFound = list.map(c => ({ kind: c.kind, url: c.url || null, under: c.under, hidden: !!c.hidden, w: c.w, h: c.h }));
        show(list, p.clientX, p.clientY);
        return list.length;
    }

    Object.assign(api, { openAtLast, close });
    window.__MTG = api;
})();
