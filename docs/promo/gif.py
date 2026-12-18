"""Builds the README's promo GIF from the PNG frames render.mjs saved.

usage: python3 -I gif.py <frames dir> <out.gif> <ms per frame> [width]
Each frame gets its own 256-colour palette (a shared one drops the small
accent colours: the gold headline, the logo); no dithering, so the flat UI
stays crisp.
"""
import sys
from pathlib import Path

from PIL import Image

src, out, ms = Path(sys.argv[1]), sys.argv[2], int(float(sys.argv[3]))
width = int(sys.argv[4]) if len(sys.argv) > 4 else 800
size = (width, width * 9 // 16)
frames = [Image.open(p).convert("RGB").resize(size, Image.LANCZOS) for p in sorted(src.glob("g*.png"))]
if not frames:
    sys.exit("gif.py: no frames")
quant = [f.quantize(colors=256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE) for f in frames]
quant[0].save(out, save_all=True, append_images=quant[1:], duration=ms, loop=0, optimize=True, disposal=1)
print(f"gif.py: {len(frames)} frames -> {out}")
