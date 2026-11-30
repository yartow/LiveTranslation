#!/usr/bin/env python3
"""Draws the two macOS app icons into assets/launcher-icons/ (needs Pillow; run on macOS for iconutil).

live.icns  the app's own icon (Dutch flag, speech bubbles) in the macOS rounded square
dev.icns   the development version: the same two bubbles as neon outlines on a circuit board, marked </> DEV
The .icns files are committed, so this only has to run when the design changes.
"""
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "assets" / "launcher-icons"
SIZE, BODY, RADIUS = 1024, 824, 186  # Apple's icon grid: the shape leaves a margin on the 1024 canvas
S = 2  # supersampling

CYAN, GREEN, TRACE = (56, 226, 255), (92, 255, 160), (38, 118, 140)


def rounded_mask(size):
    mask = Image.new("L", (size * S, size * S), 0)
    inset = (size - BODY) // 2 * S
    ImageDraw.Draw(mask).rounded_rectangle([inset, inset, size * S - inset, size * S - inset], RADIUS * S, fill=255)
    return mask


def finish(body):
    """Cuts a full-canvas picture to the rounded square and adds the soft drop shadow macOS icons have."""
    mask = rounded_mask(SIZE)
    shadow = Image.new("RGBA", body.size, (0, 0, 0, 0))
    shadow.paste((0, 0, 0, 90), (0, 12 * S), mask)
    shadow = shadow.filter(ImageFilter.GaussianBlur(14 * S))
    shadow.paste(body, (0, 0), mask)
    return shadow.resize((SIZE, SIZE), Image.LANCZOS)


def live_icon():
    art = Image.open(ROOT / "client/public/icon-maskable-512.png").convert("RGBA")
    body = Image.new("RGBA", (SIZE * S, SIZE * S), (0, 0, 0, 0))
    inset = (SIZE - BODY) // 2 * S
    body.paste(art.resize((BODY * S, BODY * S), Image.LANCZOS), (inset, inset))
    return finish(body)


def font(path, px):
    return ImageFont.truetype(path, px * S)


def dev_icon():
    px = lambda *v: [x * S for x in v]
    body = Image.new("RGBA", (SIZE * S, SIZE * S))
    d = ImageDraw.Draw(body)
    top, bottom = (14, 24, 42), (5, 9, 18)
    for y in range(SIZE * S):
        t = y / (SIZE * S)
        d.line([(0, y), (SIZE * S, y)], fill=tuple(round(a + (b - a) * t) for a, b in zip(top, bottom)) + (255,))
    for v in range(100, 925, 52):  # faint grid
        d.line(px(v, 100, v, 924), fill=(24, 42, 64, 255), width=1 * S)
        d.line(px(100, v, 924, v), fill=(24, 42, 64, 255), width=1 * S)
    # circuit traces running in from the edges, each ending in a node
    for points in (
        [(100, 232), (170, 232), (214, 188), (330, 188)],
        [(100, 520), (150, 520), (178, 548), (178, 610)],
        [(250, 924), (250, 862), (296, 816)],
        [(924, 262), (872, 262), (828, 218), (828, 170)],
        [(924, 560), (880, 560), (852, 588), (852, 668), (810, 710)],
        [(740, 924), (740, 872), (700, 832), (640, 832)],
        [(520, 100), (520, 146), (556, 182), (668, 182)],
    ):
        d.line([tuple(px(*p)) for p in points], fill=TRACE, width=9 * S, joint="curve")
        x, y = points[-1]
        d.ellipse(px(x - 17, y - 17, x + 17, y + 17), outline=CYAN, width=7 * S, fill=top)

    # the two speech bubbles, drawn on their own layer so they can glow
    neon = Image.new("RGBA", body.size, (0, 0, 0, 0))
    n = ImageDraw.Draw(neon)
    panel = (9, 17, 32, 255)

    def bubble(box, tail, colour):
        n.polygon([tuple(px(*p)) for p in tail], fill=colour)
        n.rounded_rectangle(px(*box), 42 * S, fill=panel, outline=colour, width=16 * S)

    bubble((196, 270, 486, 540), [(270, 530), (362, 530), (338, 628)], CYAN)
    bubble((538, 270, 828, 540), [(662, 530), (754, 530), (686, 628)], GREEN)
    n.text(px(341, 402), "文", font=font("/System/Library/Fonts/Hiragino Sans GB.ttc", 168), fill=CYAN, anchor="mm")
    n.text(px(683, 405), "A", font=font("/System/Library/Fonts/Menlo.ttc", 196), fill=GREEN, anchor="mm",
           stroke_width=3 * S, stroke_fill=GREEN)
    glow = neon.filter(ImageFilter.GaussianBlur(18 * S))
    body.alpha_composite(glow)
    body.alpha_composite(neon)

    d = ImageDraw.Draw(body)
    d.rounded_rectangle(px(252, 664, 772, 804), 30 * S, fill=GREEN)
    d.text(px(512, 736), "</> DEV", font=font("/System/Library/Fonts/SFNSMono.ttf", 94), fill=(5, 14, 24), anchor="mm",
           stroke_width=3 * S, stroke_fill=(5, 14, 24))
    return finish(body)


def write_icns(image, name):
    with tempfile.TemporaryDirectory() as tmp:
        iconset = Path(tmp) / f"{name}.iconset"
        iconset.mkdir()
        for size in (16, 32, 128, 256, 512):
            for scale in (1, 2):
                suffix = "@2x" if scale == 2 else ""
                image.resize((size * scale,) * 2, Image.LANCZOS).save(iconset / f"icon_{size}x{size}{suffix}.png")
        subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(OUT / f"{name}.icns")], check=True)


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    write_icns(live_icon(), "live")
    write_icns(dev_icon(), "dev")
    print(f"Wrote live and dev icons to {OUT}")
