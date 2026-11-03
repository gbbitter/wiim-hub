"""Genereert de Android-launchericonen uit public/icon-512.png.

Adaptive icon (108dp): het logo past binnen de veilige cirkel van 66dp, zodat
het op de Pixel (ronde mask) niet wordt afgesneden. Plus een monochrome laag
voor thema-iconen (Android 13+). Draai: python3 scripts/make-icons.py
"""
import math
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
RES = ROOT / "android/app/src/main/res"
LIME = (200, 250, 10)
BG = (0, 0, 0)
SS = 4  # supersampling

src = Image.open(ROOT / "public/icon-512.png").convert("RGB")
# Logo als alfamasker: groenkanaal is 250 voor lime, 0 voor zwart.
mask = src.getchannel("G").point(lambda v: min(255, round(v * 255 / 250)))
mask = mask.crop(mask.point(lambda v: 255 if v > 40 else 0).getbbox())


def logo(color, canvas_px, diag_px):
    """Logo gecentreerd op transparant canvas, diagonaal = diag_px."""
    w, h = mask.size
    s = diag_px / math.hypot(w, h)
    m = mask.resize((round(w * s), round(h * s)), Image.LANCZOS)
    out = Image.new("RGBA", (canvas_px, canvas_px), color + (0,))
    layer = Image.new("RGBA", m.size, color + (255,))
    layer.putalpha(m)
    out.alpha_composite(layer, ((canvas_px - m.width) // 2, (canvas_px - m.height) // 2))
    return out


DENS = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
for name, d in DENS.items():
    out = RES / f"mipmap-{name}"
    fg = round(108 * d)
    # Adaptive lagen: logo-diagonaal 62dp binnen de veilige cirkel (66dp).
    logo(LIME, fg * SS, 62 * d * SS).resize((fg, fg), Image.LANCZOS).save(out / "ic_launcher_foreground.png")
    logo((255, 255, 255), fg * SS, 62 * d * SS).resize((fg, fg), Image.LANCZOS).save(out / "ic_launcher_monochrome.png")
    # Legacy (vóór Android 8): 48dp, vierkant met ronde hoeken en rond.
    lg = round(48 * d) * SS
    for fname, shape in (("ic_launcher.png", "sq"), ("ic_launcher_round.png", "circle")):
        im = Image.new("RGBA", (lg, lg), BG + (0,))
        dr = ImageDraw.Draw(im)
        if shape == "sq":
            dr.rounded_rectangle((0, 0, lg - 1, lg - 1), radius=lg // 6, fill=BG + (255,))
            diag = lg * 0.95
        else:
            dr.ellipse((0, 0, lg - 1, lg - 1), fill=BG + (255,))
            diag = lg * 0.8
        im.alpha_composite(logo(LIME, lg, diag))
        im.resize((lg // SS, lg // SS), Image.LANCZOS).save(out / fname)
print("klaar")
