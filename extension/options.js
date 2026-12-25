// Pocket Sand — AutoClicker · the management surface
//
// Kimi named the gap this closes (CONSULTATIONS #12): the popup is a circuit
// breaker, not a management surface — "you can kill the patient; you cannot
// find the one bleeding artery." This page is the artery view. It reads
// storage and nothing else, so it works with no page open, no tab access and
// no host permission: the clickers you cannot reach are exactly the ones you
// most need to manage.
//
// Import is deliberately the least convenient thing here. CONSULTATIONS #6:
// export/import is a community preset system whether we intend it or not
// ("local-only does not survive the clipboard"), and a fingerprint is a
// description of something to click on YOUR screen. The mitigations it asked
// for are all three present: origin-binding (a bundle carries the page it
// came from), armed-not-running (autoStart is stripped on the way in), and an
// explicit confirm before an imported clicker can arm (the `imported` flag,
// which content.js spends on a first refused start that shows the target).

const PAGE_PFX = "mt:";
const FORMAT   = 1;

const $ = (id) => document.getElementById(id);
const io = $("io"), msg = $("msg");

function say(text, bad) {
    msg.textContent = text;
    msg.classList.toggle("bad", !!bad);
}

// What this clicker will actually go after, in one line. The fingerprint is
// the honest answer to "what does this do", and it is what an importer has to
// be shown before anything arms.
function describe(c) {
    if (c.mode === "point") return `freehand point at ${Math.round(c.x)},${Math.round(c.y)}`;
    const fp = c.fp || {};
    const bits = [];
    if (fp.id) bits.push("#" + fp.id);
    else if (fp.css) bits.push(fp.css);
    if (fp.text) bits.push(`"${fp.text}"`);
    if (!bits.length) bits.push(fp.tag ? fp.tag.toLowerCase() : "an element");
    return bits.join(" ");
}

function summarise(c) {
    const what = describe(c);
    const how = c.action === "hold"
        ? `hold${c.holdMs ? " " + c.holdMs + "ms" : " until stopped"}`
        : `every ${c.intervalMs}ms`;
    const stops = [];
    if (c.stopAfterN > 0) stops.push(`stop after ${c.stopAfterN}`);
    if (c.stopAfterMin > 0) stops.push(`stop after ${c.stopAfterMin}m`);
    if (c.sensor) stops.push("sensor-gated");
    return `${what} · ${how}${stops.length ? " · " + stops.join(", ") : ""}`;
}

async function allPages() {
    const all = await chrome.storage.local.get(null);
    const byMtn = new Map(), folded = new Set(Array.isArray(all["mtw:folded"]) ? all["mtw:folded"] : []),
        deleted = new Set(Array.isArray(all["mtw:deleted"]) ? all["mtw:deleted"] : []);
    for (const k of Object.keys(all)) {
        const p = PocketSandPlain.parseMtnKey(k), v = all[k];
        if (!p || !v || typeof v !== "object" || folded.has(p.docId)) continue;
        (byMtn.get(p.pageKey) || byMtn.set(p.pageKey, []).get(p.pageKey)).push(v);
    }
    const keys = new Set([...Object.keys(all).filter(k => k.startsWith(PAGE_PFX)), ...byMtn.keys()]);
    const out = {};
    for (const k of [...keys].sort()) {
        const present = Object.prototype.hasOwnProperty.call(all, k) && all[k] !== undefined;
        if (present && !Array.isArray(all[k])) continue;
        const mtn = byMtn.get(k);
        let list = present ? all[k] : [];
        if (mtn) {
            const ops = [];
            for (const v of mtn) {
                if (Array.isArray(v.ops)) ops.push(...v.ops);
                if (v.c || v.t) ops.push({ op: "fold", clicks: v.c, traps: v.t });
            }
            const r = PocketSandPlain.applyOps(present, all[k], ops, deleted);
            if (r.ok) list = r.list;
        }
        if (list.length) out[k] = list;
    }
    return out;
}

async function mutate(key, ops) {
    try {
        const res = await chrome.runtime.sendMessage({ type: "MT_MUTATE", key, ops });
        if (res && res.ok) return res;
        return { ok: false, err: (res && res.err) || "could not reach Pocket Sand worker" };
    } catch (err) {
        return { ok: false, err: (err && err.message) || "could not reach Pocket Sand worker" };
    }
}

function tag(text, cls) {
    const s = document.createElement("span");
    s.className = "ctag " + cls;
    s.textContent = text;
    return s;
}

async function draw() {
    const pages = await allPages();
    const host = $("pages");
    host.textContent = "";
    const keys = Object.keys(pages);
    if (!keys.length) {
        const d = document.createElement("div");
        d.className = "empty";
        d.textContent = "No saved clickers on any page.";
        host.appendChild(d);
        return;
    }
    for (const key of keys) {
        const list = pages[key];
        const url = key.slice(PAGE_PFX.length);

        const box = document.createElement("div");
        box.className = "page";

        const head = document.createElement("div");
        head.className = "phead";
        const u = document.createElement("span");
        u.className = "url";
        // textContent throughout: every string on this page came from a site
        // the user visited, and none of it is ours to trust as markup.
        u.textContent = url;
        u.title = url;
        const n = document.createElement("span");
        n.className = "n";
        n.textContent = list.length + (list.length === 1 ? " clicker" : " clickers");

        const exBtn = document.createElement("button");
        exBtn.textContent = "export";
        exBtn.addEventListener("click", () => {
            io.value = JSON.stringify(bundle({ [key]: list }), null, 2);
            say(`Exported ${list.length} clicker(s) from this page into the box.`);
        });

        const rmBtn = document.createElement("button");
        rmBtn.className = "danger";
        rmBtn.textContent = "remove page";
        rmBtn.addEventListener("click", async () => {
            const r = await mutate(key, [{ op: "removePage" }]);
            if (!r.ok) return say(`Could not remove clickers: ${r.err}.`, true);
            say(`Removed every clicker on ${url}.`);
            draw();
        });

        head.append(u, n, exBtn, rmBtn);
        box.appendChild(head);

        const clist = document.createElement("div");
        clist.className = "clist";
        for (const c of list) {
            const row = document.createElement("div");
            row.className = "crow";

            const id = document.createElement("span");
            id.className = "cid";
            id.textContent = "#" + c.id;

            const what = document.createElement("span");
            what.className = "cwhat";
            what.textContent = summarise(c);
            what.title = what.textContent;

            row.append(id, what);
            if (c.autoStart) row.appendChild(tag("restart-on-load", "t-auto"));
            if (c.trapped)  row.appendChild(tag("auto-start refused", "t-trap"));
            if (c.imported) row.appendChild(tag("imported — unconfirmed", "t-imp"));

            const del = document.createElement("button");
            del.className = "danger";
            del.textContent = "remove";
            del.addEventListener("click", async () => {
                const cid = PocketSandPlain.clickerKey(c);
                const r = await mutate(key, [{ op: "remove", cids: cid ? [cid] : [],
                    rawSigs: cid ? [] : [PocketSandPlain.canonJson(PocketSandPlain.record(c))] }]);
                if (!r.ok) return say(`Could not remove clicker #${c.id}: ${r.err}.`, true);
                say(`Removed clicker #${c.id} from ${url}.`);
                draw();
            });
            row.appendChild(del);
            clist.appendChild(row);
        }
        box.appendChild(clist);
        host.appendChild(box);
    }
}

function bundle(pages) {
    // Every way out goes through here, and a record that no page could load goes the
    // same way. A page key that names no page is left out: nothing could use it.
    const clean = {};
    for (const [k, list] of Object.entries(pages)) {
        const key = PocketSandPlain.pageKey(k);
        if (key) clean[key] = (clean[key] || []).concat(PocketSandPlain.record(list).map(r => {
            if (r && typeof r === "object" && !Array.isArray(r)) { delete r.uid; delete r.trapSeq; }
            return r;
        }));
    }
    return {
        // Import also accepts the marker used before the rename, so older exports still work.
        pocketsand: "autoclicker",
        formatVersion: FORMAT,
        exportedAt: new Date().toISOString(),
        // Origin-binding (CONSULTATIONS #6): the page key IS the origin plus
        // path, so a bundle can never be silently about a different site than
        // the one it came from. Import shows these before it writes anything.
        pages: clean
    };
}

$("ex-all").addEventListener("click", async () => {
    const pages = await allPages();
    const n = Object.values(pages).reduce((a, l) => a + l.length, 0);
    if (!n) return say("Nothing to export.", true);
    const b = bundle(pages), lists = Object.values(b.pages), sent = lists.reduce((a, l) => a + l.length, 0);
    io.value = JSON.stringify(b, null, 2);
    say(`Exported ${sent} clicker(s) across ${lists.length} page(s).`
        + (sent < n ? ` ${n - sent} left out: no page could load them.` : ""));
});

$("copy").addEventListener("click", async () => {
    if (!io.value.trim()) return say("The box is empty.", true);
    try { await navigator.clipboard.writeText(io.value); say("Copied."); }
    catch (_) { io.select(); say("Could not reach the clipboard — selected instead, copy by hand.", true); }
});

$("clear").addEventListener("click", () => { io.value = ""; say(""); });

$("im").addEventListener("click", async () => {
    let data;
    try { data = JSON.parse(io.value); }
    catch (_) { return say("That is not valid JSON.", true); }
    if (!data || (data.pocketsand ?? data.mousetools) !== "autoclicker" || !data.pages)
        return say("That JSON is not a Pocket Sand AutoClicker export.", true);
    if (data.formatVersion !== FORMAT)
        return say(`That bundle is format v${data.formatVersion}; this build reads v${FORMAT}.`, true);

    function showValue(v) {
        if (v === undefined) return "missing";
        try {
            const s = JSON.stringify(v);
            if (s !== undefined) return s.length > 40 ? s.slice(0, 37) + "…" : s;
        } catch (_) {}
        return String(v).slice(0, 40);
    }

    const pending = new Map();
    const problems = [];
    for (const [from, list] of Object.entries(data.pages)) {
        const key = PocketSandPlain.pageKey(from);
        if (!key || !Array.isArray(list)) continue;
        const url = key.slice(PAGE_PFX.length);
        const cur = pending.get(key) || [];
        let idx = 0;
        for (const raw of list) {
            idx++;
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
            const bad = PocketSandPlain.badNumbers(raw);
            if (bad.length) {
                const who = typeof raw.id === "number" && Number.isFinite(raw.id)
                    ? `#${raw.id}` : `entry ${idx}`;
                for (const b of bad)
                    problems.push(`${b.field} on clicker ${who} (${url}) ${b.why} (got ${showValue(b.value)})`);
                continue;
            }
            cur.push(Object.assign(PocketSandPlain.record(raw), {
                uid: PocketSandPlain.newUid(),
                autoStart: false,   // armed-not-running, always
                trapped: false,     // the sender's trap history is not ours
                imported: true      // spends itself on the first start
            }));
        }
        if (cur.length) pending.set(key, cur);
    }
    if (problems.length) {
        const shown = problems.slice(0, 4).join("; ");
        const more = problems.length > 4 ? `; and ${problems.length - 4} more` : "";
        return say(`Import refused — ${shown}${more}.`, true);
    }
    let added = 0;
    for (const [key, records] of pending) {
        const r = await mutate(key, [{ op: "import", records }]);
        if (!r.ok) return say(`Import failed: ${r.err}.`, true);
        added += records.length;
    }
    if (!added) return say("Nothing in that bundle could be imported.", true);
    say(`Imported ${added} clicker(s) across ${pending.size} page(s), stopped and `
        + `unconfirmed. Open each page and start them by hand.`);
    draw();
});

// ── Site lists: Unlock (Pocket Sand 0.7.0) and GrammarFixer ──────────────────
// The lists the popup's switches write. Forgetting a site here switches the tool off in
// every open tab at once: each page follows its list through onChanged.
const SITE_LISTS = { "unlock:sites": ["unlocked", "No unlocked sites."], "grammar:sites": ["grammar", "GrammarFixer is off everywhere."] };
async function drawSites(key) {
    const [id, none] = SITE_LISTS[key];
    const sites = (await chrome.storage.local.get(key))[key] || [];
    const host = $(id);
    host.textContent = "";
    if (!sites.length) {
        const d = document.createElement("div");
        d.className = "empty";
        d.textContent = none;
        host.appendChild(d);
        return;
    }
    for (const site of sites) {
        const row = document.createElement("div");
        row.className = "crow";
        const u = document.createElement("span");
        u.className = "cwhat";
        u.style.color = "#ddd";
        u.textContent = site;   // textContent: a site's origin, not ours to trust
        const b = document.createElement("button");
        b.className = "danger";
        b.textContent = "forget";
        b.addEventListener("click", async () => {
            const cur = (await chrome.storage.local.get(key))[key] || [];
            await chrome.storage.local.set({ [key]: cur.filter(x => x !== site) });
        });
        row.append(u, b);
        host.appendChild(row);
    }
}
chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local") return;
    for (const key of Object.keys(SITE_LISTS)) if (ch[key]) drawSites(key);
    if (Object.keys(ch).some(k => k.startsWith(PAGE_PFX))) draw();
});

draw();
Object.keys(SITE_LISTS).forEach(drawSites);
