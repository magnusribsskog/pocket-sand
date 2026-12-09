// MouseTools — QR · the page
//
// Works as an extension page (the popup opens it with ?text=<this tab's URL>)
// and as a plain file opened from disk: it touches no chrome.* API.

(() => {
    "use strict";
    const $ = (id) => document.getElementById(id);
    const textEl = $("text"), levelEl = $("level"), pxEl = $("px");
    const previewEl = $("preview"), infoEl = $("info"), saidEl = $("said");
    const svgBtn = $("svg"), pngBtn = $("png"), copyBtn = $("copy");
    const BORDER = 4;   // the quiet zone the standard asks for, in modules

    let qr = null;

    function say(msg) {
        saidEl.textContent = msg;
        clearTimeout(say.t);
        say.t = setTimeout(() => { saidEl.textContent = ""; }, 3000);
    }

    function draw() {
        const text = textEl.value;
        qr = null;
        [svgBtn, pngBtn, copyBtn].forEach(b => { b.disabled = true; });
        infoEl.classList.remove("bad");
        if (!text) {
            previewEl.innerHTML = '<div class="empty">Type something,<br>and the code appears here.</div>';
            infoEl.textContent = "";
            return;
        }
        try {
            qr = MTQR.encode(text, levelEl.value);
        } catch (e) {
            previewEl.innerHTML = '<div class="empty">Too long for one QR code.</div>';
            infoEl.classList.add("bad");
            infoEl.textContent = e.code === "TOO_LONG"
                ? `${e.bytes} bytes; at this level the most a QR code holds is ${e.max}. ` +
                  "Choose a lower damage level or shorten the text."
                : e.message;
            return;
        }
        // Safe to insert: the SVG is built from numbers and fixed colours, never
        // from the text itself.
        previewEl.innerHTML = MTQR.toSvg(qr, BORDER).replace(/^<\?xml[^>]*>\s*/, "");
        const svg = previewEl.querySelector("svg");
        svg.setAttribute("role", "img");
        svg.setAttribute("aria-label", "QR code");
        infoEl.textContent =
            `Version ${qr.version}, ${qr.size}×${qr.size} modules · ` +
            `${qr.bytes} of ${qr.capacity} bytes used`;
        [svgBtn, pngBtn, copyBtn].forEach(b => { b.disabled = false; });
    }

    function fileName(ext) {
        let slug = textEl.value.replace(/^[a-z]+:\/\//i, "").replace(/[^a-z0-9]+/gi, "-")
            .replace(/^-+|-+$/g, "").slice(0, 40).toLowerCase();
        return "qr-" + (slug || "code") + "." + ext;
    }

    function download(blob, name) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    }

    // Whole pixels per module, so every edge is sharp; the image comes out at
    // the nearest size to the one asked for.
    function pngBlob() {
        const n = qr.size + BORDER * 2;
        const scale = Math.max(1, Math.round(Number(pxEl.value) / n));
        const c = document.createElement("canvas");
        c.width = c.height = n * scale;
        const g = c.getContext("2d");
        g.fillStyle = "#ffffff"; g.fillRect(0, 0, c.width, c.height);
        g.fillStyle = "#000000";
        for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++)
            if (qr.modules[y][x]) g.fillRect((x + BORDER) * scale, (y + BORDER) * scale, scale, scale);
        return new Promise((res) => c.toBlob(res, "image/png"));
    }

    svgBtn.addEventListener("click", () => {
        if (!qr) return;
        download(new Blob([MTQR.toSvg(qr, BORDER)], { type: "image/svg+xml" }), fileName("svg"));
        say("SVG saved to your downloads.");
    });
    pngBtn.addEventListener("click", async () => {
        if (!qr) return;
        download(await pngBlob(), fileName("png"));
        say("PNG saved to your downloads.");
    });
    copyBtn.addEventListener("click", async () => {
        if (!qr) return;
        try {
            await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob() })]);
            say("Copied. Paste it anywhere that takes images.");
        } catch (_) {
            say("This browser wouldn't let the page copy an image. Download it instead.");
        }
    });

    let pending = 0;
    textEl.addEventListener("input", () => {
        cancelAnimationFrame(pending);
        pending = requestAnimationFrame(draw);
    });
    levelEl.addEventListener("change", draw);

    const given = new URLSearchParams(location.search).get("text");
    if (given) textEl.value = given;
    draw();
    textEl.focus();
    textEl.select();
})();
