// Pocket Sand — QR · dump matrices for the independent check (test/qr-check.py).
//
// For every version 1–40 at every level: a payload that fills the version
// nearly to capacity, encoded at a fixed mask so the reference encoder can be
// told the same mask. Plus a handful of real-world strings at automatic
// version and mask, for decoding. Prints JSON.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const QR = require("../pocket-sand/qr/qrcode.js");

const cases = [];
for (const level of ["L", "M", "Q", "H"]) {
  for (let v = 1; v <= 40; v++) {
    const cap = QR.capacity(v, level);
    const prev = v > 1 ? QR.capacity(v - 1, level) : 0;
    const n = Math.max(prev + 1, cap - (v % 3));        // forces exactly this version
    let s = "";
    for (let i = 0; s.length < n; i++) s += "Pocket Sand-qr/" + v + level + i + "?";
    s = s.slice(0, n);
    const mask = (v + level.charCodeAt(0)) % 8;
    const q = QR.encode(s, level, { mask });
    if (q.version !== v) throw new Error(`expected version ${v}, got ${q.version}`);
    cases.push({ kind: "matrix", text: s, level, version: v, mask, rows: q.modules.map(r => r.map(b => b ? 1 : 0).join("")) });
  }
}
for (const [text, level] of [
  ["https://github.com/magnusribsskog/pocket-sand", "M"],
  ["Blåbærsyltetøy på brødskiva, takk! 🫐", "Q"],
  ["WIFI:T:WPA;S:Kaffe;P:hemmelig;;", "H"],
  ["x", "L"],
  ["a".repeat(2953), "L"],
]) {
  const q = QR.encode(text, level);
  cases.push({ kind: "decode", text, level, version: q.version, mask: q.mask, rows: q.modules.map(r => r.map(b => b ? 1 : 0).join("")) });
}
process.stdout.write(JSON.stringify(cases));
