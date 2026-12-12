import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

let handler;
const chrome = { contextMenus: { onClicked: { addListener(fn) { handler = fn; } } } };
const clean = runInNewContext(readFileSync(new URL("../mousetools/cleanlink/background.js", import.meta.url), "utf8") + "\ncleanLink", { chrome, URL });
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
for (const value of [
    base + "?X-Amz-Signature=x&utm_source=ad", base + "?sig=x&gclid=1",
    wrap + target + "&url=" + target, wrap + target + "&q=x", wrap + "javascript:alert(1)",
    wrap + target + "#outer", wrap.replace(".com", ".com.invalid") + target,
    wrap.replace("/url?", "/url2?") + target, "mailto:x@y?utm_source=z"
]) assert.equal(clean(value), value);
assert.equal(await handler({menuItemId:"mt-grab", linkUrl:base}, {id:1}), undefined);
console.log("Clean link checks passed");
