// Pocket Sand — QR · encoder
//
// A static QR code: the text itself, in the pattern. No redirect, no short
// link, no server anywhere. It scans the same in twenty years, and nobody
// learns who scanned it.
//
// Byte mode (UTF-8), versions 1–40, the four error-correction levels, and
// the standard mask choice by penalty score (ISO/IEC 18004). Written for
// Pocket Sand from the standard; checked bit for bit against an independent
// encoder across every version and level, and decoded by an independent
// reader (test/qr-check.mjs and test/qr-check.py).
//
// Runs in a page (window.MTQR) and in Node (module.exports), with no
// dependencies.

(function (root) {
    "use strict";

    // Error-correction levels: what survives damage, and the two format bits.
    const ECL = {
        L: { ord: 0, bits: 1 },   // ~7% of the code can be lost
        M: { ord: 1, bits: 0 },   // ~15%
        Q: { ord: 2, bits: 3 },   // ~25%
        H: { ord: 3, bits: 2 },   // ~30%
    };

    // Per level, per version (index 0 unused): ECC codewords in each block,
    // and how many blocks. From the standard's table 9.
    const ECC_PER_BLOCK = [
        [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
        [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
        [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
        [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    ];
    const NUM_BLOCKS = [
        [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
        [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
        [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
        [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
    ];

    // Modules left for data and ECC once the fixed patterns are placed.
    function rawDataModules(ver) {
        let n = (16 * ver + 128) * ver + 64;
        if (ver >= 2) {
            const a = Math.floor(ver / 7) + 2;
            n -= (25 * a - 10) * a - 55;
            if (ver >= 7) n -= 36;
        }
        return n;
    }
    const dataCodewords = (ver, ecl) =>
        Math.floor(rawDataModules(ver) / 8) - ECC_PER_BLOCK[ecl.ord][ver] * NUM_BLOCKS[ecl.ord][ver];

    // Byte-mode capacity, in bytes, of a version at a level.
    function capacity(ver, ecl) {
        const bits = dataCodewords(ver, ecl) * 8 - 4 - (ver <= 9 ? 8 : 16);
        return Math.floor(bits / 8);
    }

    // ── Reed–Solomon over GF(256), polynomial 0x11D ─────────────────────────
    function gfMul(x, y) {
        let z = 0;
        for (let i = 7; i >= 0; i--) {
            z = (z << 1) ^ ((z >>> 7) * 0x11D);
            z ^= ((y >>> i) & 1) * x;
        }
        return z;
    }
    function rsDivisor(degree) {
        const r = new Array(degree).fill(0);
        r[degree - 1] = 1;
        let root = 1;
        for (let i = 0; i < degree; i++) {
            for (let j = 0; j < r.length; j++) {
                r[j] = gfMul(r[j], root);
                if (j + 1 < r.length) r[j] ^= r[j + 1];
            }
            root = gfMul(root, 0x02);
        }
        return r;
    }
    function rsRemainder(data, divisor) {
        const r = new Array(divisor.length).fill(0);
        for (const b of data) {
            const f = b ^ r.shift();
            r.push(0);
            for (let i = 0; i < divisor.length; i++) r[i] ^= gfMul(divisor[i], f);
        }
        return r;
    }

    function utf8(text) {
        if (typeof TextEncoder !== "undefined") return Array.from(new TextEncoder().encode(text));
        return Array.from(Buffer.from(text, "utf8"));
    }

    // ── The symbol ─────────────────────────────────────────────────────────
    function encode(text, level, opts) {
        opts = opts || {};
        const ecl = ECL[level || "M"];
        if (!ecl) throw new Error("level must be L, M, Q or H");
        const bytes = utf8(text);

        let ver = opts.version || 0;
        if (!ver) {
            for (let v = 1; v <= 40 && !ver; v++) if (bytes.length <= capacity(v, ecl)) ver = v;
            if (!ver) {
                const err = new Error("too long for a QR code at this level");
                err.code = "TOO_LONG";
                err.max = capacity(40, ecl);
                err.bytes = bytes.length;
                throw err;
            }
        } else if (bytes.length > capacity(ver, ecl)) {
            throw new Error("too long for version " + ver);
        }

        // Data bits: mode, length, bytes, terminator, padding.
        const bits = [];
        const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
        put(0b0100, 4);
        put(bytes.length, ver <= 9 ? 8 : 16);
        for (const b of bytes) put(b, 8);
        const capBits = dataCodewords(ver, ecl) * 8;
        put(0, Math.min(4, capBits - bits.length));
        put(0, (8 - bits.length % 8) % 8);
        for (let pad = 0xEC; bits.length < capBits; pad ^= 0xEC ^ 0x11) put(pad, 8);
        const data = [];
        for (let i = 0; i < bits.length; i += 8) {
            let b = 0;
            for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
            data.push(b);
        }

        // Split into blocks, add ECC, interleave.
        const nBlocks = NUM_BLOCKS[ecl.ord][ver];
        const eccLen = ECC_PER_BLOCK[ecl.ord][ver];
        const raw = Math.floor(rawDataModules(ver) / 8);
        const nShort = nBlocks - raw % nBlocks;
        const shortLen = Math.floor(raw / nBlocks);
        const div = rsDivisor(eccLen);
        const blocks = [];
        for (let i = 0, k = 0; i < nBlocks; i++) {
            const len = shortLen - eccLen + (i < nShort ? 0 : 1);
            const d = data.slice(k, k + len);
            k += len;
            const ecc = rsRemainder(d, div);
            if (i < nShort) d.push(null);   // placeholder so the columns line up
            blocks.push(d.concat(ecc));
        }
        const codewords = [];
        for (let i = 0; i < blocks[0].length; i++)
            for (const b of blocks) if (b[i] !== null) codewords.push(b[i]);

        // The grid. m[y][x]; fn marks function modules, which data never touches.
        const size = ver * 4 + 17;
        const m = Array.from({ length: size }, () => new Array(size).fill(false));
        const fn = Array.from({ length: size }, () => new Array(size).fill(false));
        const set = (x, y, dark) => { m[y][x] = dark; fn[y][x] = true; };

        for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }

        const finder = (cx, cy) => {
            for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
                const x = cx + dx, y = cy + dy;
                if (x < 0 || y < 0 || x >= size || y >= size) continue;
                const d = Math.max(Math.abs(dx), Math.abs(dy));
                set(x, y, d !== 2 && d !== 4);
            }
        };
        finder(3, 3); finder(size - 4, 3); finder(3, size - 4);

        const align = alignmentPositions(ver);
        const na = align.length;
        for (let i = 0; i < na; i++) for (let j = 0; j < na; j++) {
            if ((i === 0 && j === 0) || (i === 0 && j === na - 1) || (i === na - 1 && j === 0)) continue;
            for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++)
                set(align[i] + dx, align[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }

        drawFormat(m, fn, set, size, ecl, 0);   // reserve; redrawn with the real mask
        if (ver >= 7) {
            let rem = ver;
            for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
            const vb = (ver << 12) | rem;
            for (let i = 0; i < 18; i++) {
                const bit = ((vb >>> i) & 1) === 1;
                const a = size - 11 + i % 3, b = Math.floor(i / 3);
                set(a, b, bit); set(b, a, bit);
            }
        }

        // Codewords, in the zigzag.
        let i = 0;
        for (let right = size - 1; right >= 1; right -= 2) {
            if (right === 6) right = 5;
            for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
                const x = right - j;
                const up = ((right + 1) & 2) === 0;
                const y = up ? size - 1 - v : v;
                if (!fn[y][x] && i < codewords.length * 8) {
                    m[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
                    i++;
                }
            }
        }

        // Mask: the requested one, or the lowest penalty.
        let mask = opts.mask;
        if (mask === undefined || mask === null) {
            let best = Infinity;
            for (let k = 0; k < 8; k++) {
                applyMask(m, fn, size, k);
                drawFormat(m, fn, set, size, ecl, k);
                const p = penalty(m, size);
                if (p < best) { best = p; mask = k; }
                applyMask(m, fn, size, k);   // XOR again undoes it
            }
        }
        applyMask(m, fn, size, mask);
        drawFormat(m, fn, set, size, ecl, mask);

        return { version: ver, size, level: level || "M", mask, bytes: bytes.length,
                 capacity: capacity(ver, ecl), modules: m };
    }

    function alignmentPositions(ver) {
        if (ver === 1) return [];
        const n = Math.floor(ver / 7) + 2;
        const step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
        const out = [6];
        for (let pos = ver * 4 + 10; out.length < n; pos -= step) out.splice(1, 0, pos);
        return out;
    }

    function drawFormat(m, fn, set, size, ecl, mask) {
        const data = (ecl.bits << 3) | mask;
        let rem = data;
        for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
        const bits = ((data << 10) | rem) ^ 0x5412;
        const bit = (i) => ((bits >>> i) & 1) === 1;
        for (let i = 0; i <= 5; i++) set(8, i, bit(i));
        set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
        for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
        for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
        for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
        set(8, size - 8, true);   // the dark module
    }

    const MASKS = [
        (x, y) => (x + y) % 2 === 0,
        (x, y) => y % 2 === 0,
        (x, y) => x % 3 === 0,
        (x, y) => (x + y) % 3 === 0,
        (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
        (x, y) => x * y % 2 + x * y % 3 === 0,
        (x, y) => (x * y % 2 + x * y % 3) % 2 === 0,
        (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0,
    ];
    function applyMask(m, fn, size, k) {
        const f = MASKS[k];
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++)
            if (!fn[y][x] && f(x, y)) m[y][x] = !m[y][x];
    }

    // The standard's four penalty rules. Only used to choose a mask: any mask
    // scans, the lowest score just scans more easily.
    function penalty(m, size) {
        let p = 0;
        const line = (get) => {
            let run = 1, s = 0;
            for (let i = 1; i < size; i++) {
                if (get(i) === get(i - 1)) run++;
                else { if (run >= 5) s += run - 2; run = 1; }
            }
            if (run >= 5) s += run - 2;
            // 1:1:3:1:1 finder-like patterns with four light modules on either side.
            for (let i = 0; i + 11 <= size; i++) {
                const seq = [];
                for (let j = 0; j < 11; j++) seq.push(get(i + j) ? 1 : 0);
                const str = seq.join("");
                if (str === "10111010000" || str === "00001011101") s += 40;
            }
            return s;
        };
        for (let y = 0; y < size; y++) p += line((x) => m[y][x]);
        for (let x = 0; x < size; x++) p += line((y) => m[y][x]);
        let dark = 0;
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
            if (m[y][x]) dark++;
            if (x < size - 1 && y < size - 1) {
                const c = m[y][x];
                if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) p += 3;
            }
        }
        const total = size * size;
        p += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
        return p;
    }

    // ── Output ─────────────────────────────────────────────────────────────
    // SVG: one path, crisp at any size, with the quiet zone (border) included.
    function toSvg(qr, border, dark, light) {
        border = border === undefined ? 4 : border;
        dark = dark || "#000000"; light = light || "#ffffff";
        const n = qr.size + border * 2;
        let d = "";
        for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++)
            if (qr.modules[y][x]) d += `M${x + border},${y + border}h1v1h-1z`;
        return `<?xml version="1.0" encoding="UTF-8"?>\n` +
            `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" ` +
            `shape-rendering="crispEdges">\n` +
            `<rect width="100%" height="100%" fill="${light}"/>\n` +
            `<path d="${d}" fill="${dark}"/>\n</svg>\n`;
    }

    const api = { encode, toSvg, capacity: (ver, level) => capacity(ver, ECL[level]) };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else root.MTQR = api;
})(typeof window !== "undefined" ? window : globalThis);
