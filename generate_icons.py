"""Run after replacing static/icons/logo.png:  python generate_icons.py"""
from pathlib import Path
from PIL import Image

D = Path(__file__).parent / "static" / "icons"
logo = Image.open(D / "logo.png").convert("RGB")
bg = logo.getpixel((0, 0))
side = max(logo.size)
sq = Image.new("RGB", (side, side), bg)
sq.paste(logo, ((side - logo.width) // 2, (side - logo.height) // 2))
for name, size, scale in [("icon-192.png", 192, 1), ("icon-512.png", 512, 1),
                          ("apple-touch-icon.png", 180, 1), ("maskable-512.png", 512, .8)]:
    out = Image.new("RGB", (size, size), bg)
    n = int(size * scale)
    out.paste(sq.resize((n, n), Image.LANCZOS), ((size - n) // 2,) * 2)
    out.save(D / name, optimize=True)
    print("wrote", name)
