from PIL import Image, ImageDraw, ImageFont
import os

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public")
os.makedirs(OUT, exist_ok=True)

BG = (10, 10, 10, 255)
GOLD = (234, 179, 8, 255)
GOLD_LIGHT = (250, 204, 21, 255)
PINK = (236, 72, 153, 255)
WHITE = (248, 250, 252, 255)

def font(size):
    for p in [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    ]:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()

def draw_icon(size, maskable=False, rounded=True):
    scale = 4
    S = size * scale
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if rounded and not maskable:
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=BG)
    else:
        d.rectangle([0, 0, S, S], fill=BG)

    # Content stays inside the maskable safe zone (central 80%).
    inset = 0.20 if maskable else 0.12
    # Rising chart line (gold) with a pullback that fails to return (FTR)
    pts = [
        (0.16, 0.70),
        (0.30, 0.56),
        (0.40, 0.63),
        (0.56, 0.42),
        (0.66, 0.49),
        (0.84, 0.26),
    ]
    xy = [(x * S, y * S) for x, y in pts]
    w = int(S * 0.045)
    d.line(xy, fill=GOLD, width=w, joint="curve")
    for p in xy:
        d.ellipse([p[0] - w / 2, p[1] - w / 2, p[0] + w / 2, p[1] + w / 2], fill=GOLD)
    # arrow head at the end
    ex, ey = xy[-1]
    a = S * 0.07
    d.polygon([(ex + a * 0.35, ey - a * 0.35), (ex - a * 0.9, ey - a * 0.15), (ex + a * 0.15, ey + a * 0.9)], fill=GOLD_LIGHT)
    # pink marker on the FTR base (the pullback low)
    bx, by = xy[4]
    r = S * 0.035
    d.ellipse([bx - r, by - r, bx + r, by + r], fill=PINK)

    f = font(int(S * (0.20 if not maskable else 0.17)))
    text = "FTR"
    bb = d.textbbox((0, 0), text, font=f)
    tw, th = bb[2] - bb[0], bb[3] - bb[1]
    tx = (S - tw) / 2 - bb[0]
    ty = S * (0.80 if not maskable else 0.78) - th / 2 - bb[1]
    d.text((tx, ty), text, font=f, fill=WHITE)
    return img.resize((size, size), Image.LANCZOS)

draw_icon(192).save(f"{OUT}/pwa-192x192.png")
draw_icon(512).save(f"{OUT}/pwa-512x512.png")
draw_icon(512, maskable=True).save(f"{OUT}/pwa-maskable-512x512.png")
# iOS ignores transparency and applies its own rounding; use a full-bleed square.
draw_icon(180, rounded=False).convert("RGB").save(f"{OUT}/apple-touch-icon.png")
draw_icon(32).save(f"{OUT}/favicon-32x32.png")
print("ok")
