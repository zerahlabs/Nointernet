"""Generate the PWA PNG icons (stdlib only). Mirrors public/icon.svg.

Run: python3 scripts/make_icons.py
"""
import math
import struct
import zlib
from pathlib import Path

BG = (31, 29, 26)
RING = (239, 233, 220)
DOT = (217, 164, 65)


def render(size: int) -> bytes:
    cx = cy = size / 2
    ring_r = size * 140 / 512
    ring_w = size * 40 / 512
    dot_r = size * 48 / 512
    corner = size * 96 / 512
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            # rounded-square mask
            dx = max(abs(x + 0.5 - cx) - (cx - corner), 0)
            dy = max(abs(y + 0.5 - cy) - (cy - corner), 0)
            if dx * dx + dy * dy > corner * corner:
                row += bytes((0, 0, 0, 0))
                continue
            d = math.hypot(x + 0.5 - cx, y + 0.5 - cy)
            if abs(d - ring_r) <= ring_w / 2:
                color = RING
            elif d <= dot_r:
                color = DOT
            else:
                color = BG
            row += bytes((*color, 255))
        rows.append(bytes(row))
    raw = b"".join(rows)

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


if __name__ == "__main__":
    out = Path(__file__).resolve().parent.parent / "public"
    for s in (192, 512):
        (out / f"icon-{s}.png").write_bytes(render(s))
        print("wrote", out / f"icon-{s}.png")
