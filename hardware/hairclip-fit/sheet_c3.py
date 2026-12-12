"""The ESP32-C3 build's renders on one sheet (renders/c3-compare.png)."""
import os
from PIL import Image, ImageDraw

from sheet import fitted, font

R = os.path.join(os.path.dirname(os.path.abspath(__file__)), "renders")
KEY = "c3-option-1-70x30"
VIEWS = [
    ("angle", "Back edge: switch lever and diode (screen see-through)"),
    ("ports", "Front edge: C3 USB-C (power, flashing) and charger micro-USB (charging)"),
    ("side", "From the back: screen on 10 mm standoffs, C3 on headers, charger on legs over the gyro"),
    ("under", "Underneath: backing plate and hairclip, screws at the corners"),
]
W, H, PAD = 680, 420, 20
sheet = Image.new("RGB", (PAD + 2 * (W + PAD), 110 + 2 * (H + 50 + PAD)), "white")
d = ImageDraw.Draw(sheet)
d.text((PAD, PAD), "ESP32-C3 hairclip build on a whole 30 x 70 mm perfboard (10 x 24 holes)", fill=(20, 20, 20), font=font(24, True))
d.text((PAD, PAD + 36), "Fits with nothing overlapping. 14.4 mm above + 1.6 board + 13.6 below = 29.6 mm, with the hairclip assumed 50 x 10 x 6 mm.",
       fill=(60, 60, 60), font=font(17))
for n, (view, caption) in enumerate(VIEWS):
    x = PAD + (n % 2) * (W + PAD)
    y = 110 + (n // 2) * (H + 50 + PAD)
    im = fitted(os.path.join(R, f"{KEY}-{view}.png"), W, H)
    sheet.paste(im, (x + (W - im.width) // 2, y + (H - im.height) // 2), im)
    d.text((x, y + H + 10), caption, fill=(60, 60, 60), font=font(16))
sheet.save(os.path.join(R, "c3-compare.png"))
