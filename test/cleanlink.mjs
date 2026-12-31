import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

let handler;
const chrome = { contextMenus: { onClicked: { addListener(fn) { handler = fn; } } } };
const clean = runInNewContext(readFileSync(new URL("../extension/cleanlink/background.js", import.meta.url), "utf8") + "\ncleanLink", { chrome, URL });
const base = "https://example.org/p";
const query = "?a=%2f+%20&UTM_source=x&a=~&&flag&%67clid=z#x?fbclid=y";
const result = base + "?a=%2f+%20&a=~&&flag#x?fbclid=y";
assert.equal(clean(base + query), result);
assert.equal(clean(base + "?fbclid=1&gclid=2#"), base + "#");
assert.equal(clean(base + "?ref=1&source=x&bad%=1&utm_content=y"), base + "?ref=1&source=x&bad%=1");
const wrap = "https://www.google.com/url?q=";
const target = encodeURIComponent(base + query);
assert.equal(clean(wrap + target), result);
assert.equal(clean("https://google.com/url?url=" + target), result);
for (const host of ["www.google.no", "google.de", "www.google.co.uk", "www.google.com.au"])
    assert.equal(clean(`https://${host}/url?q=` + target), result, host);
for (const host of ["www.google.evil.com", "google.com.evil.net", "notgoogle.no", "docs.google.no"])
    assert.notEqual(clean(`https://${host}/url?q=` + target), result, host);
assert.equal(clean("https://lm.facebook.com/l.php?u=" + target), result);
for (const value of [
    base + "?X-Amz-Signature=x&utm_source=ad", base + "?sig=x&gclid=1",
    wrap + target + "&url=" + target, wrap + target + "&q=x", wrap + "javascript:alert(1)",
    wrap + target + "#outer", wrap.replace(".com", ".com.invalid") + target,
    wrap.replace("/url?", "/url2?") + target, "mailto:x@y?utm_source=z"
]) assert.equal(clean(value), value);
assert.equal(await handler({menuItemId:"mt-grab", linkUrl:base}, {id:1}), undefined);

// Facebook ad from the field, with a synthetic tracking token.
const page = "https://www.facebook.com/AukEco";
const ad = page + "?__cft__[0]=" + "a".repeat(350) + "&__tn__=-UC%2CP-R";
assert.equal(clean(ad), page);
for (const prefix of ["", "www.", "m.", "web."]) {
    const profile = "https://" + prefix + "facebook.com/profile.php";
    assert.equal(clean(profile + "?__cft__=a&id=42&__xts__%5B12%5D=b&__eep__=c&x=%2b+#post"),
        profile + "?id=42&x=%2b+#post");
}
const outbound = "https://l.facebook.com/l.php?u=";
assert.equal(clean(outbound + target + "&h=abc"), result);
assert.equal(clean(outbound + encodeURIComponent(ad)), page);
assert.equal(clean(outbound + encodeURIComponent(wrap + target)), wrap + target);
for (const value of [
    ad + "&sig=abc", ad.replace("www.", "other."), ad.replace(".com", ".com.example"),
    base + "?__tn__=a&__cft__[1]=b", page + "?__other__=x&__cft__[x]=a&__tn__[1]=b",
    outbound + target + "&%75=" + target, outbound + "javascript:alert(1)",
    outbound + target + "#outer", outbound.replace("l.php", "l.phpx") + target,
    outbound.replace("l.facebook", "www.facebook") + target, outbound + "https://user@example.org/"
]) assert.equal(clean(value), value);
console.log("Clean link checks passed");
