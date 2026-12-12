"""Pocket Sand — QR · the independent check.

    node test/qr-matrices.mjs | python3 test/qr-check.py

Needs `pip install segno zxing-cpp pillow`. Two separate judges:
  - segno (an independent encoder) must produce the identical matrix for the
    same text, version, level and mask: every version 1-40 at every level.
  - zxing-cpp (an independent reader) must decode our symbols, rendered with
    a 4-module quiet zone, back to the exact text, UTF-8 included.
"""
import json, sys
import segno, zxingcpp
from PIL import Image

# segno 1.6 pads a byte-aligned stream with a whole 0x00 codeword before the
# 0xEC/0x11 pad codewords (`8 - length % 8` is 8 when the remainder is 0). The
# standard (7.4.10) adds padding bits only to reach a codeword boundary. Both
# symbols decode, but they differ wherever a byte-mode payload leaves room for
# the full terminator. Judge against the standard: patch that one function.
import segno.encoder as _enc, segno.consts as _consts
def _write_padding_bits(buff, version, length):
    if version not in (_consts.VERSION_M1, _consts.VERSION_M3):
        buff.extend([0] * ((8 - length % 8) % 8))
_enc.write_padding_bits = _write_padding_bits

cases = json.load(sys.stdin)
fails, checks = [], 0

def render(rows, scale=4, border=4):
    n = len(rows) + 2 * border
    img = Image.new("L", (n * scale, n * scale), 255)
    px = img.load()
    for y, row in enumerate(rows):
        for x, c in enumerate(row):
            if c == "1":
                for dy in range(scale):
                    for dx in range(scale):
                        px[(x + border) * scale + dx, (y + border) * scale + dy] = 0
    return img

for c in cases:
    if c["kind"] == "matrix":
        checks += 1
        ref = segno.make(c["text"].encode("utf-8"), version=c["version"], error=c["level"].lower(),
                         mode="byte", mask=c["mask"], boost_error=False)
        got = ["".join("1" if b else "0" for b in row) for row in ref.matrix]
        if got != c["rows"]:
            diff = sum(a != b for r1, r2 in zip(got, c["rows"]) for a, b in zip(r1, r2))
            fails.append(f"matrix v{c['version']}{c['level']} mask {c['mask']}: {diff} modules differ")
    # every case, matrix ones included, must also decode
    checks += 1
    res = zxingcpp.read_barcodes(render(c["rows"]))
    texts = [r.text for r in res]
    if c["text"] not in texts:
        fails.append(f"decode v{c['version']}{c['level']}: got {[t[:40] for t in texts]!r} for {c['text'][:40]!r}")

print(f"{checks - len(fails)}/{checks} checks pass")
for f in fails[:30]:
    print("FAIL ", f)
sys.exit(1 if fails else 0)
