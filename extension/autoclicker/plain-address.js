// Pocket Sand — AutoClicker · what may be kept of an address
//
// A query can carry a search, a name or a login token, a fragment can too, and an
// address can hold a password. None of that belongs in storage or in a file that
// is passed on. This is the one rule for it, used by the page (content.js, on
// every save) and by the settings page (options.js, on every import and export).
globalThis.PocketSandPlain = (() => {
    "use strict";

    // Host and path. "" for anything that isn't a web address or a local file.
    function address(to) {
        try {
            const u = new URL(to);
            if (/^https?:$/.test(u.protocol)) return u.origin + u.pathname;
            return u.protocol === "file:" ? "file://" + u.pathname : "";
        } catch (_) { return ""; }
    }

    // Where a click leads, as it was noted when the target was picked. The kind is
    // what the warning needs. A jump within the page keeps no address at all: the
    // whole of it is a fragment.
    function nav(n) {
        if (!n || typeof n !== "object") return null;
        const guard = n.guard !== false;
        if (/^(link|newtab|submit)$/.test(n.kind)) return { kind: n.kind, to: address(n.to), guard };
        if (n.kind === "handler") return { kind: "handler", to: /^[a-z][a-z0-9+.-]*$/i.test(n.to) ? n.to : "", guard };
        if (n.kind === "anchor") return { kind: "anchor", to: "", guard: false };
        return null;
    }

    // The link a target sits in, in the form content.js compares it.
    const hpath = (p) => /^https?:/i.test(p) ? address(p).replace(/\/+$/, "") || null : null;

    // A whole saved clicker. Fingerprints sit in several places in it (the target,
    // the target as first picked, the sensor, the surface under a pin), and a record
    // that could not be loaded may have any shape, so every level is looked at.
    function record(r) {
        if (Array.isArray(r)) return r.map(record);
        if (!r || typeof r !== "object") return r;
        const out = {};
        for (const [k, v] of Object.entries(r))
            out[k] = k === "nav" ? nav(v) : k === "hpath" ? hpath(v) : record(v);
        return out;
    }

    // The storage key of a page: "mt:" and its origin and path. null if it names no page.
    function pageKey(key) {
        const page = typeof key === "string" && key.startsWith("mt:") ? key.slice(3) : "";
        if (/^null[\w-]*$/.test(page)) return key;         // a frame without an address of its own
        const plain = address(page);
        return plain ? "mt:" + plain : null;
    }

    // Numeric fields on a clicker record and their lowest allowed value
    // (null = any finite number). Absent fields use AutoClicker's defaults;
    // any supplied value that isn't a finite number (or falls below its floor)
    // is refused, never quietly replaced.
    const NUM_FIELDS = [
        ["intervalMs", 30, false],
        ["jitterMs", 0, false],
        ["stopAfterN", 0, false],
        ["stopAfterMin", 0, false],
        ["holdMs", 0, false],
        ["x", null, false],
        ["y", null, false],
        ["heals", 0, false],
        ["lifetime", 0, false],
        ["trust", 0, true],
        ["ringFull", 1, true]
    ];

    function badNumbers(r) {
        if (!r || typeof r !== "object" || Array.isArray(r)) return [];
        const bad = [];
        for (const [field, min, nullable] of NUM_FIELDS) {
            const v = r[field];
            if (v === undefined) {
                if (r.mode === "point" && (field === "x" || field === "y"))
                    bad.push({ field, value: v, why: "must be a number" });
                continue;
            }
            if (v === null && nullable) continue;
            if (typeof v !== "number" || !Number.isFinite(v)) {
                bad.push({ field, value: v, why: "must be a number" });
            } else if (min !== null && v < min) {
                bad.push({ field, value: v, why: min === 0 ? "must be 0 or greater" : `must be at least ${min}` });
            }
        }
        if (r.rel !== undefined && r.rel !== null) {
            if (typeof r.rel !== "object" || Array.isArray(r.rel)) {
                bad.push({ field: "rel", value: r.rel, why: "must be an object" });
            } else {
                for (const k of ["dx", "dy", "fx", "fy"]) {
                    const v = r.rel[k];
                    if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v)))
                        bad.push({ field: "rel." + k, value: v, why: "must be a number" });
                }
            }
        }
        return bad;
    }

    const isSafeId = (id) => Number.isSafeInteger(id) && id > 0;
    const cleanNum = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0) ? v : 0;
    const clone = (v) => v && typeof v === "object" ? JSON.parse(JSON.stringify(v)) : v;
    const newUid = () => "u" + (typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
        : Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
    const clickerKey = (r) => (!r || typeof r !== "object" || Array.isArray(r)) ? null
        : (typeof r.uid === "string" && r.uid ? r.uid : (isSafeId(r.id) ? "#" + r.id : null));
    const canonJson = (v) => (v === null || typeof v !== "object") ? JSON.stringify(v)
        : Array.isArray(v) ? "[" + v.map(x => x === undefined ? "null" : canonJson(x)).join(",") + "]"
        : "{" + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ":" + canonJson(v[k])).join(",") + "}";
    function configOf(r) {
        const out = record(r);
        if (!out || typeof out !== "object" || Array.isArray(out)) return out;
        if ("trapped" in out) out.trapped = !!(r.trapped && r.trapV === 2);
        delete out.trapV; delete out.lifetime;
        return out;
    }
    const mtnKey = (pk, docId) => "mtn:" + pk.slice(3) + ":" + docId;
    function parseMtnKey(k) {
        const i = typeof k === "string" && k.startsWith("mtn:") ? k.lastIndexOf(":") : -1;
        return i > 4 && i < k.length - 1 ? { pageKey: "mt:" + k.slice(4, i), docId: k.slice(i + 1) } : null;
    }
    const isMtnFor = (k, pk) => parseMtnKey(k)?.pageKey === pk;

    // Apply idempotent delta ops to a page's stored clicker array; never resurrects deleted clickers.
    function applyOps(present, currentVal, ops, deletedUids = null) {
        let corrupt = !!(present && !Array.isArray(currentVal)), changed = false;
        let list = Array.isArray(currentVal) ? currentVal.map(clone) : [];
        const idMap = {}, del = deletedUids ? new Set(deletedUids) : new Set(), deleted = [], droppedCreates = [];
        const markDel = (u) => {
            if (typeof u === "string" && u && !u.startsWith("#") && !del.has(u)) { del.add(u); deleted.push(u); }
        };
        for (const op of ops || []) {
            if (!op || typeof op !== "object") continue;
            if (corrupt) {
                if (op.op === "removePage") { corrupt = false; list = []; changed = true; continue; }
                return { ok: false, corrupt: true, list: [], changed: false, idMap, deleted, droppedCreates };
            }
            if (op.op === "removePage") {
                if (!op.onlyIfCorrupt && (list.length || present)) {
                    for (const r of list) if (r && r.uid) markDel(r.uid);
                    list = []; changed = true;
                }
            } else if (op.op === "create") {
                const rec = record(clone(op.record));
                if (!rec || typeof rec !== "object" || Array.isArray(rec)) continue;
                if (rec.uid && del.has(rec.uid)) { droppedCreates.push(rec.uid); continue; }
                const dup = rec.uid && list.find(r => r && r.uid === rec.uid);
                if (dup) { if (isSafeId(dup.id)) idMap[rec.uid] = dup.id; continue; }
                const used = new Set(list.filter(r => r && isSafeId(r.id)).map(r => r.id));
                let id = isSafeId(rec.id) && !used.has(rec.id) ? rec.id : Math.max(0, ...used) + 1;
                while (!isSafeId(id) || used.has(id)) id = id < Number.MAX_SAFE_INTEGER ? id + 1 : 1;
                rec.id = id; rec.lifetime = cleanNum(rec.lifetime);
                if (rec.uid) idMap[rec.uid] = id;
                list.push(rec); changed = true;
            } else if (op.op === "patch") {
                const t = list.find(r => clickerKey(r) === op.cid);
                if (!t || !op.fields || typeof op.fields !== "object") continue;
                const fields = record(clone(op.fields));
                for (const [k, v] of Object.entries(fields)) {
                    if (k === "lifetime" || k === "uid" || k === "id") continue;
                    if (k === "heals" || k === "trapSeq") {
                        const prev = cleanNum(t[k]), n = Math.max(prev, cleanNum(v));
                        if (n !== prev) {
                            t[k] = n; changed = true;
                            if (k === "trapSeq" && fields.trapped !== true && t.trapped) t.trapped = false;
                        }
                    } else if (canonJson(t[k]) !== canonJson(v)) { t[k] = v; changed = true; }
                }
                if (fields.trapped === true && t.trapV !== 2) { t.trapV = 2; changed = true; }
            } else if (op.op === "remove") {
                const cids = new Set(op.cids || []), sigs = op.rawSigs?.length ? new Set(op.rawSigs) : null;
                for (const k of cids) markDel(k);
                const next = [];
                for (const r of list) {
                    if (cids.has(clickerKey(r)) || (sigs && sigs.has(canonJson(record(r))))) {
                        if (r && r.uid) markDel(r.uid);
                    } else next.push(r);
                }
                if (next.length !== list.length) { list = next; changed = true; }
            } else if (op.op === "import") {
                let max = list.reduce((m, r) => r && isSafeId(r.id) ? Math.max(m, r.id) : m, 0);
                for (const raw of op.records || []) {
                    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
                    const rec = record(clone(raw));
                    if (rec.uid && list.some(r => r && r.uid === rec.uid)) continue;
                    rec.id = ++max; rec.uid = (!rec.uid || del.has(rec.uid)) ? newUid() : rec.uid;
                    rec.autoStart = false; rec.trapped = false; rec.imported = true; delete rec.trapSeq;
                    list.push(rec); changed = true;
                }
            } else if (op.op === "fold") {
                for (const [cid, n] of Object.entries(op.clicks || {})) {
                    const t = (typeof n === "number" && Number.isFinite(n) && n > 0) && list.find(r => clickerKey(r) === cid);
                    if (t) { t.lifetime = cleanNum(t.lifetime) + n; changed = true; }
                }
                for (const [cid, seq] of Object.entries(op.traps || {})) {
                    const t = list.find(r => clickerKey(r) === cid);
                    if (t && cleanNum(t.trapSeq) === cleanNum(seq) && (!t.trapped || t.trapV !== 2)) {
                        t.trapped = true; t.trapV = 2; changed = true;
                    }
                }
            }
        }
        return { ok: true, corrupt: false, list, changed, idMap, deleted, droppedCreates };
    }

    return { address, nav, record, pageKey, badNumbers, isSafeId, newUid, clickerKey, canonJson, configOf, mtnKey, parseMtnKey, isMtnFor, applyOps };
})();
