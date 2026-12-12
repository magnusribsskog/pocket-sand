// Pocket Sand — Colour picker (popup only).
// Chrome's own EyeDropper, opened from the popup. Tested in the field on
// 2026-12-12 (the throwaway probe, route B): the popup stays open while the
// picker is up, and the click on our button is the user activation it needs.
// Nothing is injected into the page and nothing stays running.
(() => {
    const btn = document.getElementById("eye");
    const out = document.getElementById("eye-out");
    const sw = document.getElementById("eye-swatch");
    const hex = document.getElementById("eye-hex");
    const note = document.getElementById("eye-note");
    const NOTE = note.textContent;

    if (!("EyeDropper" in window)) {
        btn.disabled = true;
        note.textContent = "This browser has no colour picker (EyeDropper) to open.";
        return;
    }
    async function copy(value) {
        try { await navigator.clipboard.writeText(value); return true; }
        catch (_) { return false; }
    }
    async function show(value) {
        sw.style.background = value;
        hex.textContent = value;
        out.style.display = "flex";
        note.textContent = (await copy(value)) ? `${value} copied.`
                                               : `Could not reach the clipboard: select ${value} and copy it by hand.`;
    }
    btn.addEventListener("click", async () => {
        try {
            const { sRGBHex } = await new EyeDropper().open();
            await show(sRGBHex);
        } catch (e) {
            // AbortError is the user pressing Esc; anything else is said as it is.
            note.textContent = e && e.name === "AbortError" ? NOTE : `The picker failed: ${e && e.message || e}`;
        }
    });
    hex.addEventListener("click", () => show(hex.textContent));
})();
