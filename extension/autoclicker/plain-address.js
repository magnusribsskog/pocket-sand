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

    return { address, nav, record, pageKey, badNumbers };
})();
