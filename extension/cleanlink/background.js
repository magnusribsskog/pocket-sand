// Decode names for comparison only. URLSearchParams would re-encode values
// (even spaces and tildes) if we used it to rebuild the query.
function cleanLink(raw, unwrap = true) {
    let url;
    try { url = new URL(raw); } catch { return raw; }
    if (!/^https?:$/i.test(url.protocol)) return raw;

    const hash = raw.indexOf("#");
    const end = hash < 0 ? raw.length : hash;
    const start = raw.indexOf("?");
    if (start < 0 || start >= end) return raw;

    const fields = raw.slice(start + 1, end).split("&");
    const names = fields.map(field => {
        try { return decodeURIComponent(field.split("=", 1)[0]).toLowerCase(); }
        catch { return ""; }
    });
    if (names.some(n => /^(sig|signature|oauth_signature|x-amz-signature|x-goog-signature)$/.test(n))) return raw;

    // One layer only. Leave ambiguous wrappers and their fragments intact.
    const google = /^(www\.)?google\.(?:com|[a-z]{2}|com?\.[a-z]{2})$/.test(url.hostname) && url.pathname === "/url";
    const facebook = /^lm?\.facebook\.com$/.test(url.hostname) && url.pathname === "/l.php";
    if (unwrap && (google || facebook) && !url.port && !url.username && !url.password && hash < 0) {
        const keys = google ? ["q", "url"] : ["u"];
        const targets = fields.filter((_, i) => keys.includes(names[i]));
        if (targets.length === 1 && keys.some(key => targets[0].startsWith(key + "="))) {
            try {
                const dest = decodeURIComponent(targets[0].slice(targets[0].indexOf("=") + 1).replace(/\+/g, " "));
                if (/^https?:\/\/[^/]/i.test(dest) && !/[\s\\\x00-\x1f]/.test(dest)) {
                    const parsed = new URL(dest);
                    if (!parsed.username && !parsed.password) return cleanLink(dest, false);
                }
            } catch { /* Malformed destination. Keep the wrapper. */ }
        }
    }
    const facebookPage = /^(?:(?:www|m|web)\.)?facebook\.com$/.test(url.hostname);
    const kept = fields.filter((_, i) => {
        if (/^(utm_.*|fbclid|gclid)$/.test(names[i])) return false;
        if (facebookPage && /^__(?:(?:cft|xts)__(?:\[\d+\])?|(?:tn|eep)__)$/.test(names[i])) return false;
        return true;
    });
    return raw.slice(0, start) + (kept.length ? "?" + kept.join("&") : "") + raw.slice(end);
}

async function copyCleanLink(info, tab) {
    if (info.menuItemId !== "mt-cleanlink" || tab?.id == null || !/^https?:\/\//i.test(info.linkUrl)) return;
    const text = cleanLink(info.linkUrl);
    let copied = false;
    try {
        const [frame] = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            args: [text],
            func: async value => {
                try {
                    await navigator.clipboard.writeText(value);
                    return true;
                } catch { return false; }
            }
        });
        copied = frame?.result === true;
    } catch { /* Restricted page or closed tab. */ }
    toast(tab.id, 0, copied ? (text === info.linkUrl ? "Link copied unchanged." : "Clean link copied.")
                            : "Could not copy link. Try Copy link address.");
    return copied;
}
chrome.contextMenus.onClicked.addListener(copyCleanLink);
