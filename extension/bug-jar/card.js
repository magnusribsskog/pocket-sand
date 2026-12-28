/*
 * Bug Jar: the card, an extension page in its own frame.
 *
 * It claims what the page side (report-card.js) described at the moment of
 * the click, from the extension's worker, once. The person says what the
 * report is about (one of the layers that were under the pointer, or the whole
 * page) and what happened. The page cannot read this frame or hear what is
 * typed in it. When the card is done it tells the worker, which tells only
 * this tab, and the page side removes the frame.
 *
 * A finding, as it goes into the basket:
 *   id         crypto.randomUUID()
 *   kind       'element' or 'page'
 *   note       the person's words: what happened, and what they expected
 *   found      ISO time;  url (short unless the box is ticked);  host;  route
 *   version    the extension's;  browser, e.g. "Google Chrome 131 on Windows"
 *   viewport   [width, height]
 *   target     null for the page, else { role, name, tag, disabled, box, dom,
 *              text, frame? }, as it was at the click; box is [x, y, w, h]
 *              in the viewport
 *   coveredBy  [{ role, name, tag }]: what lay on top of the target, top first
 *
 * What was claimed is never changed: each Add builds a fresh entry from it and
 * from what the card shows at that moment.
 */
'use strict';

const MAX_NOTE = 4000;
const token = location.hash.slice(1);
const box = document.getElementById('box');
const add = document.getElementById('add');
const status = document.getElementById('status');

function el(tag, props = {}, text) {
    const node = document.createElement(tag);
    Object.assign(node, props);
    if (text != null) node.textContent = text;
    return node;
}

let finished = false;
function done() {
    if (finished) return;
    finished = true;
    chrome.runtime.sendMessage({ type: 'report-done', token }).catch(() => {});
}

document.getElementById('close').addEventListener('click', done);
document.addEventListener('keydown', e => { if (e.key === 'Escape') done(); });

const label = t => `${t.role} "${t.name || t.tag}"`;

function entryFor(claim, choice, note, url) {
    const target = choice >= 0 ? claim.layers[choice] : null;
    return {
        id: crypto.randomUUID(),
        kind: target ? 'element' : 'page',
        note,
        ...structuredClone(claim.base),
        url,
        target: target ? structuredClone(target) : null,
        coveredBy: target ? claim.layers.slice(0, choice).map(l => ({ role: l.role, name: l.name, tag: l.tag })) : [],
    };
}

async function show() {
    const claim = /^[0-9a-f]{32}$/.test(token)
        ? await chrome.runtime.sendMessage({ type: 'report-claim', token }).catch(() => null) : null;
    if (!claim) {
        box.append(el('p', {}, 'This card has expired. Close it and open a new one.'));
        return;
    }
    Object.freeze(claim);
    const { base, full, layers } = claim;
    let choice = claim.page || !layers.length ? -1 : 0;

    // What it is about: each layer that was under the pointer, then the page.
    box.append(el('div', { className: 'label' }, 'What is it about?'));
    const choices = el('div', { className: 'choices', id: 'choices' });
    const options = [...layers.map((l, i) => [i, label(l) + (l.disabled ? ' · disabled' : '') +
        (i === 0 && layers.length > 1 ? ' · on top' : '')]), [-1, 'The whole page']];
    for (const [i, text] of options) {
        const row = el('label', { className: 'choice' });
        const radio = el('input', { type: 'radio', name: 'choice', value: String(i), checked: i === choice });
        radio.addEventListener('change', () => { choice = i; preview(); });
        row.append(radio, ' ' + text);
        choices.append(row);
    }
    box.append(choices);
    const seen = el('pre', { id: 'seen' });
    box.append(seen);

    box.append(el('div', { className: 'label' }, 'Address'));
    const address = el('pre', { id: 'address' }, base.url);
    box.append(address);
    let fullBox = null;
    if (full) {
        const row = el('label', { className: 'full' });
        fullBox = el('input', { type: 'checkbox', id: 'full' });
        row.append(fullBox, ' Include the rest of the address (it can hold private codes)');
        fullBox.addEventListener('change', () => { address.textContent = fullBox.checked ? full : base.url; preview(); });
        box.append(row);
    }

    const details = el('details');
    const exact = el('pre', { id: 'exact' });
    details.append(el('summary', {}, 'Technical details'), exact);

    box.append(el('label', { className: 'label', htmlFor: 'note' }, 'What happened, and what did you expect?'));
    const note = el('textarea', { id: 'note', maxLength: MAX_NOTE,
        placeholder: 'For example: the basket stays empty after I press Buy.' });
    const count = el('div', { className: 'status', id: 'count' });
    // The limit shows before it is reached, so nothing is cut off unseen.
    note.addEventListener('input', () => {
        const n = note.value.length;
        count.textContent = n >= MAX_NOTE * 0.9 ? `${n} of ${MAX_NOTE} characters` : '';
    });
    box.append(note, count, details,
        el('div', { className: 'status' }, 'Goes in the jar: what this card shows and what you write here, nothing else.'));

    const url = () => fullBox && fullBox.checked ? full : base.url;
    function preview() {
        const t = choice >= 0 ? layers[choice] : null;
        const lines = [];
        if (!t) lines.push('The whole page', `Viewport ${base.viewport[0]}×${base.viewport[1]} px`);
        else {
            lines.push(label(t) + (t.disabled ? '  (disabled)' : ''));
            if (t.frame) lines.push(`A frame from ${t.frame}; what is inside it is not seen`);
            lines.push(`At ${t.box[0]}, ${t.box[1]} · ${t.box[2]}×${t.box[3]} px, in a ${base.viewport[0]}×${base.viewport[1]} view`);
            const above = layers.slice(0, choice);
            if (above.length) lines.push('Covered by ' + above.map(label).join(', then '));
            lines.push('Where: ' + (t.dom || '(page root)'));
            if (t.which) lines.push(`Which: number ${t.which.number} of ${t.which.of} alike ${t.which.component ? `in ${t.which.component.kind} ${t.which.component.number} of ${t.which.component.of}` : 'on the page'}${t.which.hidden ? `, ${t.which.hidden} of them hidden` : ''}`);
        }
        seen.textContent = lines.join('\n');
        const { id, note: _n, ...rest } = entryFor(claim, choice, '', url());
        exact.textContent = JSON.stringify(rest, null, 2);
    }
    preview();

    const list = await Basket.all();
    if (list.length) status.textContent = `${list.length} in the jar`;
    add.disabled = false;
    add.addEventListener('click', async () => {
        add.disabled = true;
        const entry = entryFor(claim, choice, note.value.trim(), url());
        let r;
        try {
            r = await Basket.add(entry);
        } catch (e) {
            status.textContent = `Could not save it (${e && e.message || e}). Try again.`;
            add.disabled = false;
            return;
        }
        if (!r.added) {
            status.textContent = `The jar is full (${r.count}). Download it from the panel first.`;
            add.disabled = false;
            return;
        }
        status.textContent = `In the jar: ${r.count}. Download it from the panel.`;
        setTimeout(done, 1200);
    });
    note.focus();
}

show();

// The resize grip (resize.js) zooms this page; the page side sizes the frame to
// match, and the size is kept for the next card.
let lastScale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--popup-scale')) || 1;
let keep = 0;
new MutationObserver(() => {
    const s = parseFloat(document.documentElement.style.getPropertyValue('--popup-scale')) || 1;
    if (s === lastScale) return;
    lastScale = s;
    chrome.runtime.sendMessage({ type: 'report-scale', token, scale: s }).catch(() => {});
    clearTimeout(keep);
    keep = setTimeout(() => chrome.storage.local.set({ bugJarCardScale: s }), 300);
}).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
