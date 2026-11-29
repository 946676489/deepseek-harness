#!/usr/bin/env python3
"""Render macOS-style rounded (squircle) icons from the Desktop app artwork.

The source art is a full-bleed square; macOS application icons are a rounded square inset
from the canvas edge, so this masks the artwork with a rounded rectangle and exports the
sizes an icon theme needs.
"""
import argparse
import os
import sys

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
PACKAGE_ROOT = os.path.dirname(HERE)
REPO_ROOT = os.path.dirname(os.path.dirname(PACKAGE_ROOT))
SOURCE = os.path.join(REPO_ROOT, "apps", "desktop", "resources", "icon.png")

SIZES = (1024, 512, 256, 128, 64, 48)
# Fraction of the canvas left transparent on each side, and the corner radius as a fraction of
# the canvas — both matched to the WhiteSur/macOS icon set installed on this machine.
INSET = 0.03
RADIUS = 0.23
SUPERSAMPLE = 4


def rounded(source: Image.Image, size: int) -> Image.Image:
    """Mask one size of the artwork into a macOS-style rounded square."""
    art = source.convert("RGBA").resize((size, size), Image.LANCZOS)
    scale = SUPERSAMPLE
    mask = Image.new("L", (size * scale, size * scale), 0)
    draw = ImageDraw.Draw(mask)
    inset = round(size * INSET * scale)
    radius = round(size * RADIUS * scale)
    draw.rounded_rectangle(
        (inset, inset, size * scale - inset - 1, size * scale - inset - 1),
        radius=radius,
        fill=255,
    )
    mask = mask.resize((size, size), Image.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(art, (0, 0), mask)
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", default=os.path.join(PACKAGE_ROOT, "build", "icons"),
                        help="icon root directory (default: build/icons)")
    parser.add_argument("--source", default=SOURCE, help="source PNG artwork")
    args = parser.parse_args()

    if not os.path.exists(args.source):
        print(f"make-icons: missing source artwork {args.source}", file=sys.stderr)
        return 1
    source = Image.open(args.source)
    rendered = {size: rounded(source, size) for size in SIZES}

    # Theme tree: <out>/<size>x<size>/apps/dsh-harness.png, consumed as /usr/share/icons/hicolor.
    for size, image in rendered.items():
        target = os.path.join(args.out, f"{size}x{size}", "apps")
        os.makedirs(target, exist_ok=True)
        image.save(os.path.join(target, "dsh-harness.png"), optimize=True)
    # Electron window and packaging icon.
    os.makedirs(args.out, exist_ok=True)
    rendered[1024].save(os.path.join(args.out, "icon.png"), optimize=True)
    print(f"make-icons: wrote {len(SIZES)} sizes to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
