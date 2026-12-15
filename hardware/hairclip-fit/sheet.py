"""Puts the renders side by side with the fit report's headline for each option (renders/compare.png)."""
import os
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
R = os.path.join(HERE, "renders")
OPTIONS = [
    ("option-1-gyro-under-esp32-56x30", "1. The build: gyro under the ESP32 board", ["603040 800 mAh on the plate; 1.9 mm clear of the trimmed joints", "Four M2 x 10 mm standoffs; switch under the far end; 32.7 mm in all"]),
    ("option-2-gyro-by-clip-56x30", "2. Gyro beside the clip, under the battery", ["Standard headers (2.5 mm); clip off-centre on the battery", "11 above + 1.6 board + 12.2 below = 24.8 mm"]),
]
VIEWS = [("angle", 360), ("side", 220), ("under", 280)]
COL_W, PAD = 620, 20


def font(size, bold=False):
    for path in ["/System/Library/Fonts/Supplemental/Arial Bold.ttf" if bold else "/System/Library/Fonts/Supplemental/Arial.ttf",
                 "/Library/Fonts/Arial.ttf"]:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def fitted(path, w, h):
    im = Image.open(path).convert("RGBA")
    box = im.getchannel("A").point(lambda a: 255 if a > 40 else 0).getbbox() or (0, 0, im.width, im.height)
    im = im.crop(box)
    scale = min(w / im.width, h / im.height)
    return im.resize((int(im.width * scale), int(im.height * scale)), Image.LANCZOS)


def main():
    head_h = 92
    height = PAD + head_h + sum(h + PAD for _, h in VIEWS) + 40
    sheet = Image.new("RGB", (PAD + len(OPTIONS) * (COL_W + PAD), height), "white")
    draw = ImageDraw.Draw(sheet)
    for i, (key, title, lines) in enumerate(OPTIONS):
        x = PAD + i * (COL_W + PAD)
        draw.text((x, PAD), title, fill=(20, 20, 20), font=font(21, True))
        for k, line in enumerate(lines):
            colour = (180, 30, 30) if "not fit" in line else (60, 60, 60)
            draw.text((x, PAD + 32 + k * 24), line, fill=colour, font=font(17))
        y = PAD + head_h
        for view, h in VIEWS:
            im = fitted(os.path.join(R, f"{key}-{view}.png"), COL_W, h)
            sheet.paste(im, (x + (COL_W - im.width) // 2, y + (h - im.height) // 2), im)
            y += h + PAD
    draw.text((PAD, height - 32), "From above (ESP32 board see-through), the side, and underneath. 603040 battery under the perfboard; hairclip assumed 50 x 10 x 6 mm.",
              fill=(90, 90, 90), font=font(16))
    sheet.save(os.path.join(R, "compare.png"))


if __name__ == "__main__":
    main()
