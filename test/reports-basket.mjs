// Run with node test/reports-basket.mjs. Use isolated storage, no actual reports.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
const state = {};
const local = {
    get: async key => ({ [key]: structuredClone(state[key]) }),
    set: async values => Object.assign(state, structuredClone(values)),
    remove: async key => delete state[key],
};
const basket = runInNewContext(readFileSync(new URL('../pocket-sand/reports/basket.js', import.meta.url), 'utf8') + '\nBasket',
    {chrome: {storage: {local}}, navigator: {locks: {request: (_, fn) => fn()}}});
const first = {id:'a', host:'one.test'}, other = {id:'b', host:'two.test'};
await basket.add(first);
await basket.add(other);
const review = (await basket.all()).filter(f => f.host === first.host);
const later = {id:'c', host:first.host};
await basket.add(later);
await assert.rejects(basket.remove([{...first, note:'changed'}], true));
await assert.rejects(basket.remove([first, first]));
await basket.remove(review, true);
assert.deepEqual(await basket.all(), [other, later]);
assert.deepEqual(await basket.last(), [first]);
await assert.rejects(basket.remove(review, true));
await basket.remove([other], true);
await assert.rejects(basket.clearLast([first]));
assert.deepEqual(await basket.last(), [other]);
await basket.clearLast([other]);
await basket.remove([later]);
assert.equal((await basket.last()).length + (await basket.all()).length, 0);
console.log('Reports: reviewed-only export, remove and stale selections passed.');
