// Popup resize: one scale factor for the whole page, dragged from a grip in the
// bottom-left corner with the right mouse button (Magnus's spec, 2026-12-12), or the left.
//
// Self-contained on purpose, so the same file can go into Purple Tuxedo and
// YouTube Tuner: no imports, no chrome.* calls, no permissions. Include it
// early in <head> (it applies the saved scale before first paint) and it adds
// its own grip once the body exists.
//
// How it works:
//  - CSS zoom on <html>. The browser re-lays out everything at the new size,
//    so text stays sharp, hit-testing and keyboard focus stay correct, and
//    Chrome grows or shrinks the popup window to fit, as it does for any
//    change in content size.
//  - The drag is measured in SCREEN pixels (screenX/Y). They don't change as
//    the page zooms under the pointer, which page coordinates would.
//  - Moving left or down grows it, right or up shrinks it. The two axes are
//    averaged, so a diagonal pull feels like one motion.
//  - Updates at most once per animation frame; saved once, when the drag ends.
//  - Double-click the grip to go back to 100%.
//  - Kept in localStorage, which is synchronous. That's what lets the saved
//    scale be applied before the first frame with no flash at 100%.
//
// Chrome caps a popup at 800 x 600. Past that height the popup scrolls rather
// than grows, so the upper limit is kept modest.
(() => {
    const KEY = "ui:scale:" + (document.documentElement.dataset.scaleKey || location.pathname);
    const MIN = 0.75, MAX = 1.5, PX_PER_STEP = 300;   // a 300 px pull = +100%
    const clamp = (s) => Math.min(MAX, Math.max(MIN, Math.round(s * 100) / 100));

    let scale = 1;
    try { scale = clamp(parseFloat(localStorage.getItem(KEY)) || 1); } catch (_) {}
    const apply = (s) => { document.documentElement.style.zoom = s === 1 ? "" : String(s); };
    apply(scale);

    function grip() {
        const g = document.createElement("div");
        g.id = "ui-resize-grip";
        g.title = "Drag to resize (either button) · double-click to reset";
        g.setAttribute("aria-hidden", "true");   // a pointer convenience; nothing is lost without it
        // Two bars at 45 degrees, running parallel to the corner's diagonal.
        g.innerHTML = '<svg viewBox="0 0 12 12" width="12" height="12">' +
            '<path d="M1 3 L9 11 M1 7 L5 11" stroke="currentColor" stroke-width="1.6" ' +
            'stroke-linecap="round" fill="none"/></svg>';
        g.style.cssText =
            "position:fixed;left:0;bottom:0;width:18px;height:18px;z-index:2147483647;" +
            "display:flex;align-items:flex-end;justify-content:flex-start;padding:0 0 3px 3px;" +
            "box-sizing:border-box;color:#8a8e9c;cursor:nesw-resize;opacity:.7;user-select:none;" +
            "touch-action:none";
        g.addEventListener("mouseenter", () => { g.style.opacity = "1"; });
        g.addEventListener("mouseleave", () => { if (!drag) g.style.opacity = ".7"; });

        let drag = null, frame = 0, pending = scale;
        // The percentage while dragging, beside the grip: you can see the pull register
        // even before Chrome has resized the window around it.
        const label = document.createElement("div");
        label.style.cssText = "position:fixed;left:20px;bottom:3px;z-index:2147483647;display:none;" +
            "font:600 11px system-ui,sans-serif;color:#f6f6fa;background:#191c26;border:1px solid #555969;" +
            "border-radius:6px;padding:1px 6px;pointer-events:none";
        const show = (s) => { label.textContent = Math.round(s * 100) + "%"; label.style.display = "block"; };
        g.addEventListener("contextmenu", (e) => e.preventDefault());
        g.addEventListener("pointerdown", (e) => {
            if (e.button !== 2 && e.button !== 0) return;   // right (the spec), left as well
            e.preventDefault();
            g.setPointerCapture(e.pointerId);
            drag = { x: e.screenX, y: e.screenY, from: scale };
            show(scale);
        });
        g.addEventListener("pointermove", (e) => {
            if (!drag) return;
            const pull = ((drag.x - e.screenX) + (e.screenY - drag.y)) / 2;
            pending = clamp(drag.from + pull / PX_PER_STEP);
            if (!frame) frame = requestAnimationFrame(() => { frame = 0; apply(pending); show(pending); });
        });
        const end = (e) => {
            if (!drag) return;
            drag = null;
            if (g.hasPointerCapture(e.pointerId)) g.releasePointerCapture(e.pointerId);
            scale = pending;
            apply(scale);
            g.style.opacity = ".7";
            label.style.display = "none";
            try { localStorage.setItem(KEY, String(scale)); } catch (_) {}
        };
        g.addEventListener("pointerup", end);
        g.addEventListener("pointercancel", end);
        g.addEventListener("dblclick", () => {
            scale = pending = 1;
            apply(1);
            try { localStorage.removeItem(KEY); } catch (_) {}
        });
        document.body.append(g, label);
    }
    if (document.body) grip();
    else document.addEventListener("DOMContentLoaded", grip, { once: true });
})();
