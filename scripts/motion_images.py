#!/usr/bin/env python3
"""Draw the loops DevHub shows as animated images (docs/motion.md, "What may animate").

    python3 scripts/motion_images.py        # needs Pillow (pip install pillow)

A loop drawn by a CSS animation costs the document's thread on every frame
it draws for anything else (each animation's style, pre-paint and
layerisation is worked out again), and React's listeners for
`animationiteration` at its root make every turn a frame of its own. An
animated image is turned by the compositor alone: the document does no work
for it at all. So the spinner and the caret of a growing answer are these
images, used as a mask over their colour token (`background-color`), so
they take the theme's colour as a glyph does:

    apps/desktop/src/shell/styles/motion/spinner.webp        the turning ring
    apps/desktop/src/shell/styles/motion/spinner-still.webp  the ring at rest (Reduce Motion, a button at rest)
    apps/desktop/src/shell/styles/motion/caret.webp          the caret's pulse

Animated WebP, lossless: full alpha (a GIF has one bit), drawn at twice the
CSS size so that it is crisp on a Retina screen. Sizes and the spinner's
period come from the tokens (`tokens.css`); run this again when one of them
moves.
"""

from __future__ import annotations

import math
import re
from pathlib import Path

from PIL import Image

from product_metadata import REPO_ROOT

TOKENS = REPO_ROOT / "apps/desktop/src/shell/styles/tokens.css"
OUT = REPO_ROOT / "apps/desktop/src/shell/styles/motion"

SCALE = 2  # device pixels per CSS pixel: a Retina screen
SUPERSAMPLE = 8
FRAME_MS = 20  # 50 frames a second: a frame per step the eye follows


def token_px(css: str, name: str, unit: str) -> float:
    match = re.search(rf"--{name}:\s*([0-9.]+){unit};", css)
    if match is None:
        raise SystemExit(f"--{name} is not in {TOKENS}")
    return float(match.group(1))


def coverage(size: int, inside) -> Image.Image:
    """An 8-bit coverage mask of `size` device pixels: `inside(x, y)` on a supersampled grid."""
    big = size * SUPERSAMPLE
    mask = Image.new("L", (big, big), 0)
    pixels = mask.load()
    for y in range(big):
        for x in range(big):
            if inside((x + 0.5) / SUPERSAMPLE, (y + 0.5) / SUPERSAMPLE):
                pixels[x, y] = 255
    return mask.resize((size, size), Image.Resampling.BOX)


def as_mask(alpha: Image.Image) -> Image.Image:
    frame = Image.new("RGBA", alpha.size, (255, 255, 255, 0))
    frame.putalpha(alpha)
    return frame


def ring(size: int, border: float, turn: float) -> Image.Image:
    """The spinner as CSS drew it: a ring `border` wide, its top quarter open, turned by `turn` degrees."""
    centre = size / 2
    inner = centre - border

    def inside(x: float, y: float) -> bool:
        dx, dy = x - centre, y - centre
        if not inner <= math.hypot(dx, dy) <= centre:
            return False
        angle = (math.degrees(math.atan2(dx, -dy)) - turn) % 360
        return 45 <= angle <= 315

    return as_mask(coverage(size, inside))


def ease_in_out(t: float) -> float:
    """CSS `ease-in-out`, cubic-bezier(0.42, 0, 0.58, 1)."""
    low, high = 0.0, 1.0
    for _ in range(50):
        s = (low + high) / 2
        x = 3 * (1 - s) ** 2 * s * 0.42 + 3 * (1 - s) * s * s * 0.58 + s**3
        low, high = (s, high) if x < t else (low, s)
    s = (low + high) / 2
    return 3 * (1 - s) * s * s + s**3


def save(frames: list[Image.Image], name: str) -> None:
    path = OUT / name
    frames[0].save(
        path,
        save_all=len(frames) > 1,
        append_images=frames[1:],
        duration=FRAME_MS,
        loop=0,
        lossless=True,
    )
    print(f"{path.relative_to(REPO_ROOT)}: {len(frames)} frames, {path.stat().st_size} bytes")


def main() -> None:
    css = TOKENS.read_text()
    OUT.mkdir(parents=True, exist_ok=True)

    # The spinner: 12 (`--icon-size-small`), a 2px ring, a turn in six
    # `--motion-fast`.
    size = round(token_px(css, "icon-size-small", "px") * SCALE)
    period = 6 * token_px(css, "motion-fast", "ms")
    count = round(period / FRAME_MS)
    if count * FRAME_MS != period:
        raise SystemExit(f"a turn of {period} ms is not a whole number of {FRAME_MS} ms frames")
    save([ring(size, 2 * SCALE, 360 * i / count) for i in range(count)], "spinner.webp")
    save([ring(size, 2 * SCALE, 0)], "spinner-still.webp")

    # The caret of an answer that grows: an 8 dot (`--space-2`) whose
    # opacity goes 0.25 → 1 → 0.25 over 1.1 s, each half `ease-in-out`.
    size = round(token_px(css, "space-2", "px") * SCALE)
    dot = coverage(size, lambda x, y: math.hypot(x - size / 2, y - size / 2) <= size / 2)
    count = round(1100 / FRAME_MS)
    frames = []
    for i in range(count):
        half = 2 * i / count
        rise = ease_in_out(half) if half < 1 else 1 - ease_in_out(half - 1)
        opacity = 0.25 + 0.75 * rise
        frames.append(as_mask(dot.point(lambda v, o=opacity: round(v * o))))
    save(frames, "caret.webp")


if __name__ == "__main__":
    main()
