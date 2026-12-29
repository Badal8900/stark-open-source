"""Draws every Stark picture from one design: a sharp S of two interlocking halves
inside a broken orbit. The warm half is Badal, who made him; the electric half is Stark.

    python scripts/make_brand.py

Writes the window's icons, the desktop and Android app icons, the logo and the banner.
"""

from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1]
SAFFRON, GOLD, CREAM = (255, 138, 46), (255, 198, 92), (255, 244, 224)
EMBER = (255, 96, 24)
ICE, ELECTRIC = (120, 240, 255), (24, 120, 255)
NIGHT, INDIGO = (7, 8, 24), (38, 28, 96)
N = 1024


def _blend(a, b, t):  # noqa: ANN001, ANN202
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def _down(top, bottom, size=N):  # noqa: ANN001, ANN202
    """A picture shading from one colour at the top to another at the bottom."""
    strip = Image.new("RGB", (1, size))
    for y in range(size):
        strip.putpixel((0, y), _blend(top, bottom, y / (size - 1)))
    return strip.resize((size, size))


def _mask(draw_it) -> Image.Image:  # noqa: ANN001
    m = Image.new("L", (N * 2, N * 2), 0)  # drawn at double size for smooth edges
    draw_it(ImageDraw.Draw(m))
    return m.resize((N, N), Image.LANCZOS)


def _band(points, width):  # noqa: ANN001, ANN202
    """The outline of a line with sharp, mitred corners."""
    left, right = [], []
    for i, (x, y) in enumerate(points):
        ways = []
        for j in (i - 1, i):
            if 0 <= j < len(points) - 1:
                (ax, ay), (bx, by) = points[j], points[j + 1]
                far = math.hypot(bx - ax, by - ay)
                ways.append((-(by - ay) / far, (bx - ax) / far))
        nx, ny = (sum(w[k] for w in ways) / len(ways) for k in (0, 1))
        s = width / 2 / (nx * nx + ny * ny)
        left.append((x + nx * s, y + ny * s))
        right.append((x - nx * s, y - ny * s))
    return left + right[::-1]


def mark(scale: float = 1.0, ring: bool = True) -> Image.Image:
    """The S and its orbit on nothing, ready to be put on any background."""
    c, k = N, 2 * scale

    def at(points):  # noqa: ANN001, ANN202
        return [(c + (x - 512) * k, c + (y - 512) * k) for x, y in points]

    # One hook, and the same one turned half way round: together they make an S.
    top = [(748, 296), (392, 296), (312, 392), (484, 495)]
    low = [(1024 - x, 1024 - y) for x, y in top]
    img = Image.new("RGBA", (N, N), (0, 0, 0, 0))

    def put(shape, look):  # noqa: ANN001, ANN202
        img.alpha_composite(Image.merge("RGBA", (*look.split(), shape)))

    warm, cold = _down(GOLD, EMBER), _down(ICE, ELECTRIC)
    if ring:

        def arcs(spans):  # noqa: ANN001, ANN202
            r = 452 * k
            return _mask(
                lambda d: [
                    d.arc((c - r, c - r, c + r, c + r), s, e, 255, round(20 * k))
                    for s, e in spans
                ]
            )

        put(arcs([(150, 232), (240, 250), (258, 318)]), warm)
        put(arcs([(-30, 52), (60, 70), (78, 138)]), cold)
    put(_mask(lambda d: d.polygon(at(_band(top, 112)), 255)), warm)
    put(_mask(lambda d: d.polygon(at(_band(low, 112)), 255)), cold)
    return img


def night(size=(N, N), glow=(0.5, 0.42)) -> Image.Image:  # noqa: ANN001
    """The dark indigo sky behind the mark, with a warm light in the middle."""
    w, h = size
    small = Image.new("RGB", (max(1, w // 8), max(1, h // 8)))
    for y in range(small.height):
        for x in range(small.width):
            dx = (x / small.width - glow[0]) * w / max(w, h)
            dy = (y / small.height - glow[1]) * h / max(w, h)
            far = min(1.0, math.hypot(dx, dy) * 1.7)
            c = _blend(INDIGO, NIGHT, far)
            small.putpixel((x, y), _blend(c, SAFFRON, 0.20 * max(0, 1 - far * 1.9)))
    return small.resize(size, Image.BICUBIC).convert("RGBA")


def _glow(img: Image.Image, radius: int) -> Image.Image:
    halo = img.filter(ImageFilter.GaussianBlur(radius))
    halo.putalpha(halo.getchannel("A").point(lambda a: a * 6 // 10))
    return halo


def icon(shape: str = "square", scale: float = 0.92, ring: bool = True) -> Image.Image:
    base, m = night(), mark(scale, ring)
    base.alpha_composite(_glow(m, 48))
    base.alpha_composite(m)
    if shape == "full":
        return base
    r = N if shape == "round" else N * 0.225
    cut = _mask(
        lambda d: d.rounded_rectangle((0, 0, 2 * N - 1, 2 * N - 1), r, fill=255)
    )
    base.putalpha(cut)
    return base


def banner() -> Image.Image:
    img = night((1600, 480), (0.18, 0.45))
    m = mark().resize((400, 400), Image.LANCZOS)
    img.alpha_composite(_glow(m, 22), (90, 40))
    img.alpha_composite(m, (90, 40))
    d = ImageDraw.Draw(img)
    fonts = Path("C:/Windows/Fonts")
    big = ImageFont.truetype(str(fonts / "segoeuib.ttf"), 170)
    small = ImageFont.truetype(str(fonts / "segoeui.ttf"), 40)
    d.text((560, 110), "STARK", font=big, fill=CREAM)
    d.text(
        (570, 318), "A personal AI assistant. Created by Badal.", font=small, fill=GOLD
    )
    return img


def main() -> None:
    square, full, circle = icon(), icon("full", 0.8), icon("round", 0.8)
    tiny = icon(scale=1.45, ring=False)  # the orbit is only noise at these sizes

    def save(img: Image.Image, path: str, size: int) -> None:
        img = tiny if size <= 48 and img is square else img
        img.resize((size, size), Image.LANCZOS).save(ROOT / path, optimize=True)

    public, tauri = "frontend/public", "frontend/src-tauri/icons"
    save(square, f"{public}/pwa-192x192.png", 192)
    save(square, f"{public}/pwa-512x512.png", 512)
    save(full, f"{public}/apple-touch-icon.png", 180)
    ico = [(s, s) for s in (16, 24, 32, 48, 64, 128, 256)]
    small = [tiny.resize(s, Image.LANCZOS) for s in ico if s[0] <= 48]
    for path in (f"{public}/favicon.ico", f"{tauri}/icon.ico"):
        square.save(ROOT / path, sizes=ico, append_images=small)
    square.save(ROOT / tauri / "icon.icns")
    for name, size in (("32x32", 32), ("128x128", 128), ("128x128@2x", 256)):
        save(square, f"{tauri}/{name}.png", size)
    save(square, f"{tauri}/256x256.png", 256)
    save(square, f"{tauri}/icon.png", 512)
    save(square, "android/src-tauri/icons/icon.png", 512)
    res = "android/src-tauri/gen/android/app/src/main/res"
    for name, size in (("m", 48), ("h", 72), ("xh", 96), ("xxh", 144), ("xxxh", 192)):
        folder = f"{res}/mipmap-{name}dpi"
        save(square, f"{folder}/ic_launcher.png", size)
        save(circle, f"{folder}/ic_launcher_round.png", size)
        # Android cuts the outer third of this layer away
        save(mark(0.58), f"{folder}/ic_launcher_foreground.png", size * 9 // 4)
    save(square, "assets/stark-logo.png", 512)
    save(square, "assets/stark-slack-icon.png", 512)
    save(square, "src/stark/stark_icon.png", 64)
    banner().convert("RGB").save(ROOT / "assets/stark-banner.png", optimize=True)


if __name__ == "__main__":
    main()
