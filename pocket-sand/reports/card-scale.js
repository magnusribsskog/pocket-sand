// The card's size, carried in from the page side (card.html?s=1.25) before
// resize.js reads it. resize.js keeps a scale in localStorage, but the card
// lives at an address that changes every session (use_dynamic_url), so the
// lasting copy is in chrome.storage (bugJarCardScale), read by the page side
// when it opens the card, and handed in here.
(() => {
    const s = parseFloat(new URLSearchParams(location.search).get('s'));
    const key = 'ui:scale:' + location.pathname;
    try {
        if (s > 0 && s !== 1) localStorage.setItem(key, String(s));
        else localStorage.removeItem(key);
    } catch (_) {}
})();
