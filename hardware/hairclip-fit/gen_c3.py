"""
Fit study for the hairclip build on an ESP32-C3 Super Mini, with a TP4056 charger + 5 V boost board.

The 1.9" screen (62 x 29 mm) is longer than the 55 mm perfboard, and its four M2 holes (57.9 x 25.8
mm apart) only land on a board at least ~63 mm long: so a 25 x 12 hole perfboard (63.5 x 30.5 mm),
just bigger than the screen. Four corner columns hold it all: screen, 10 mm standoff, perfboard,
6 mm standoff, backing plate, M2 screws at both ends.

From the top: the screen on its standoffs; the C3 on its pin headers (one plastic, 2.5 mm) at one
end, USB-C at the front edge; the charger board at the other end, 4 mm up on legs soldered to its
pads, with the gyro flat on the perfboard under it and its micro-USB (for charging) at the front
edge too; the switch and the diode along the back edge. Then the perfboard; under it the battery on
foam tape against the backing plate, and the hairclip on the plate.

Writes c3-option-1-63x30/hairclip.kicad_pcb and the 3D blocks it uses, and prints a fit report.
Uses gen.py's board writer. All sizes in mm; x along the board's length, y across it from the front
edge (where the USB ports are).
"""
import json
import os

import gen

PITCH = gen.PITCH
# A whole 30 x 70 mm perfboard, uncut: 10 x 24 holes, centred (about 5.8 mm clear at each end).
COLS, ROWS = 24, 10
BW, BD = 70.0, 30.0


def gx(i):
    """x of perfboard column i (0..COLS-1)."""
    return BW / 2 + (i - (COLS - 1) / 2) * PITCH


def gy(j):
    """y of perfboard row j (0..ROWS-1)."""
    return BD / 2 + (j - (ROWS - 1) / 2) * PITCH


# ---- Parts ----
C3 = dict(name="ESP32-C3 Super Mini", w=18.0, d=22.52, h=4.2)  # PCB 1.0 + USB-C 3.2
C3_USB_OUT = 1.9  # how far the USB-C sticks out past the C3's board
C3_FIRST_PIN = 1.5  # from the USB end
CHG = dict(name="TP4056 charger + 5V boost", w=33.0, d=23.0, h=5.5)  # PCB 1.0 + inductor 4.5
# The 1.9" module's drawing: PCB 62 x 29 x 1.2, glass 1.43 on top, parts up to 2 mm on the back by the
# pins; M2 holes 57.9 x 25.8 apart, centred. Its 8 pins (GND VCC SCL SDA RES DC CS BLK) are wired, not
# plugged in: pins pointing down would land on the C3.
LCD = dict(name='1.9" ST7789 170x320 screen', w=62.0, d=29.0, h=1.2 + 1.9)
LCD_HOLES = (57.9, 25.8)
LCD_BACK = dict(w=14.0, d=22.0, h=2.0)  # the parts on its back, at the pin end
GYRO = gen.GYRO
BATT = gen.BATT
CLIP = gen.CLIP
PLATE = gen.PLATE
TAPE = gen.TAPE
SWITCH = dict(name="Right-angle slide switch MSK-12C02", w=7.0, d=3.5, h=1.5)
DIODE = dict(name="Diode 1N5817 (DO-41)", w=5.2, d=2.7, h=2.7)

HEADER = 2.5  # one plastic strip
C3_LIFT = HEADER
CHG_LIFT = 4.0  # over the gyro (3.3)
TOP_STANDOFF = dict(name="M2 standoff 10 mm (screen)", w=3.5, d=3.5, h=10.0)
LOW_STANDOFF = dict(name="M2 standoff 6 mm (plate)", w=3.5, d=3.5, h=6.0)
SCREW = gen.SCREW_HEAD


def c3_header():
    return dict(name="Pin header 1x8, 1 plastic", w=PITCH, d=8 * PITCH, h=C3_LIFT)


# ---- 3D blocks ----
gen.COLOURS.update({
    "c3_pcb": (0.05, 0.05, 0.05), "antenna": (0.9, 0.55, 0.55), "button": (0.92, 0.92, 0.92),
    "chg_pcb": (0.15, 0.55, 0.2), "inductor": (0.35, 0.35, 0.38), "lcd_pcb": (0.1, 0.25, 0.6),
    "lcd_glass": (0.03, 0.03, 0.06), "switch": (0.2, 0.2, 0.22), "diode": (0.08, 0.08, 0.08),
})
gen.CLEAR.update({"lcd_pcb": 0.65, "lcd_glass": 0.6})


def models():
    c, k, l = C3, CHG, LCD
    top = -c["d"] / 2  # the C3's USB end, in its own frame (y grows away from the USB end)
    blocks = {
        "c3_supermini": [
            (0, 0, 0, c["w"], c["d"], 1.0, "c3_pcb"),
            (0, top - C3_USB_OUT + 8.3 / 2, 1.0, 9.0, 8.3, 3.2, "usb"),
            (-3.0, top + 9.0, 1.0, 4.0, 3.5, 1.5, "button"),
            (3.0, top + 9.0, 1.0, 4.0, 3.5, 1.5, "button"),
            (0, top + 14.0, 1.0, 5.0, 5.0, 0.9, "chip"),
            (0, c["d"] / 2 - 1.6, 1.0, 7.0, 2.4, 1.0, "antenna"),
        ],
        # Frame: OUT pads at -x, BAT pads at +x, micro-USB on the -y edge, inductor at -x +y.
        "tp4056_boost": [
            (0, 0, 0, k["w"], k["d"], 1.0, "chg_pcb"),
            (-k["w"] / 2 + 9.0, k["d"] / 2 - 5.0, 1.0, 5.8, 5.2, 4.5, "inductor"),
            (-2.0, -k["d"] / 2 + 2.5 - 0.8, 1.0, 7.5, 5.0, 2.5, "usb"),
            (k["w"] / 2 - 8.0, -1.0, 1.0, 5.0, 4.0, 1.5, "chip"),
            (-k["w"] / 2 + 7.0, 1.5, 1.0, 4.5, 3.0, 2.0, "chip"),
        ]
        # Its six pads, roughly as on the board (OUT+, OUT-, IN+, IN-, BAT+, BAT-), each on a leg down
        # to the perfboard: the stiff legs are what hold it up.
        + [(x, y, -CHG_LIFT - gen.BOARD_T - 1.0, 0.8, 0.8, CHG_LIFT + gen.BOARD_T + 1.0 + 1.6, "pin")
           for x, y in [(-15.0, 2.0), (-14.0, -4.5), (-8.0, -9.5), (13.0, -10.0), (12.0, 6.0), (15.0, -2.0)]],
        # Frame: the pin end at -x.
        "lcd_19": [
            (0, 0, 0, l["w"], l["d"], 1.2, "lcd_pcb"),
            (1.5, 0, 1.2, 52.0, 25.8, 1.9, "lcd_glass"),
            (-l["w"] / 2 + 2.5 + LCD_BACK["w"] / 2, 0, -LCD_BACK["h"], LCD_BACK["w"], LCD_BACK["d"], LCD_BACK["h"], "chip"),
        ]
        + [(-l["w"] / 2 + 1.5, (i - 3.5) * PITCH, 1.2, 1.0, 1.0, 0.1, "pin") for i in range(8)],
        "standoff_10": [(0, 0, 0, 3.5, 3.5, TOP_STANDOFF["h"], "brass")],
        "c3_header": [(0, 0, 0, PITCH, 8 * PITCH, C3_LIFT, "plastic")]
        + [(0, (i - 3.5) * PITCH, -gen.BOARD_T - 1.5, 0.64, 0.64, gen.BOARD_T + 1.5 + C3_LIFT + 3.0, "pin") for i in range(8)],
        "plate_c3": [(0, 0, 0, BW, BD, PLATE["h"], "plate")],
        "slide_switch": [(0, 0, 0, SWITCH["w"], SWITCH["d"], SWITCH["h"], "switch"), (0, SWITCH["d"] / 2 + 0.75, 0.3, 1.5, 1.5, 1.0, "button")],
        "diode_do41": [(0, 0, 0, DIODE["w"], DIODE["d"], DIODE["h"], "diode")],
    }
    for name, boxes in blocks.items():
        with open(os.path.join(gen.HERE, "3d", f"{name}.wrl"), "w") as f:
            f.write(gen.wrl(boxes))


# ---- Layout ----
def layout():
    parts = []

    def add(ref, part, model, x, y, z0, side, level, rot=0):
        parts.append(dict(ref=ref, part=part, model=model, x=x, y=y, z0=z0, side=side, level=level, rot=rot))

    # The four corner columns, at the screen's holes.
    cx, cy = BW / 2, BD / 2
    corners = [(cx + sx * LCD_HOLES[0] / 2, cy + sy * LCD_HOLES[1] / 2) for sx in (-1, 1) for sy in (-1, 1)]
    for n, (x, y) in enumerate(corners, 1):
        add(f"ST{n}", TOP_STANDOFF, "standoff_10", x, y, 0, "top", 0)
        add(f"SS{n}", SCREW, "screw_head", x, y, TOP_STANDOFF["h"] + LCD["h"], "top", 3)
        add(f"SL{n}", LOW_STANDOFF, "standoff", x, y, 0, "under", 0)
        add(f"SB{n}", SCREW, "screw_head", x, y, LOW_STANDOFF["h"] + PLATE["h"], "under", 3)

    # The screen, pin end over the C3.
    add("DS1", LCD, "lcd_19", cx, cy, TOP_STANDOFF["h"], "top", 2)
    back = dict(name="Screen's parts on its back", w=LCD_BACK["w"], d=LCD_BACK["d"], h=LCD_BACK["h"])
    add("DS1b", back, None, cx - LCD["w"] / 2 + 2.5 + LCD_BACK["w"] / 2, cy, TOP_STANDOFF["h"] - LCD_BACK["h"], "top", 2)

    # The C3: header rows in columns 2 and 8 (15.24 mm apart), clear of the left-hand columns; first
    # pin in row 0, so its USB-C comes to the front edge.
    c3x = (gx(2) + gx(8)) / 2
    c3y = gy(0) - C3_FIRST_PIN + C3["d"] / 2
    pins_y = gy(0) + 3.5 * PITCH
    add("J1", c3_header(), "c3_header", gx(2), pins_y, 0, "top", 0)
    add("J2", c3_header(), "c3_header", gx(8), pins_y, 0, "top", 0)
    add("U1", C3, "c3_supermini", c3x, c3y, C3_LIFT, "top", 1)

    # The charger between the C3 and the right-hand columns, micro-USB at the front, on 4 mm legs;
    # the gyro flat on the perfboard under it.
    kx = (c3x + C3["w"] / 2 + corners[2][0] - 1.75) / 2
    ky = 0.8 + CHG["d"] / 2
    add("U3", CHG, "tp4056_boost", kx, ky, CHG_LIFT, "top", 1)
    add("U2", GYRO, "gyro_mpu6050", kx, ky, 0, "top", 0)

    # Along the back edge: the switch (lever out past the edge) and the diode.
    add("SW1", SWITCH, "slide_switch", 38.0, BD - 0.4 - SWITCH["d"] / 2, 0, "top", 0)
    add("D1", DIODE, "diode_do41", 48.0, BD - 1.0 - DIODE["d"] / 2, 0, "top", 0)

    # Under: battery, tape, backing plate, hairclip.
    b = BATT
    plate = dict(PLATE, name=f"Backing plate {BW:.1f} x {BD:.1f} x 1.6", w=BW, d=BD)
    add("BT1", b, "lipo_503040", cx, cy, 0, "under", 0)
    add("TP1", TAPE, "foam_tape", cx, cy, b["h"], "under", 1)
    add("PL1", plate, "plate_c3", cx, cy, LOW_STANDOFF["h"], "under", 2)
    add("CLIP1", CLIP, "hairclip", cx, cy, LOW_STANDOFF["h"] + PLATE["h"], "under", 3)
    return parts


# ---- Fit report ----
def box_of(p):
    w, d = p["part"]["w"], p["part"]["d"]
    return (p["x"] - w / 2, p["y"] - d / 2, p["x"] + w / 2, p["y"] + d / 2)


def overlap(a, b):
    return max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))


def area(p):
    x1, y1, x2, y2 = box_of(p)
    return (x2 - x1) * (y2 - y1)


def report(parts):
    lines = [f"ESP32-C3 build on a whole {BW:g} x {BD:g} perfboard ({COLS} x {ROWS} holes)"]
    for p in parts:
        x1, y1, x2, y2 = box_of(p)
        over = max(-x1, -y1, x2 - BW, y2 - BD, 0)
        lines.append(f"  {p['ref']:6} {p['side']:5} {p['part']['name']:38} "
                     + ("within the board" if over <= 0 else f"past the edge by {over:.2f} mm"))
    # Everything on a side, against everything else on that side, in 3D.
    for side in ("top", "under"):
        same = [p for p in parts if p["side"] == side]
        for i in range(len(same)):
            for k in range(i + 1, len(same)):
                a, c = same[i], same[k]
                if not overlap(box_of(a), box_of(c)) or {a["ref"], c["ref"]} == {"DS1", "DS1b"}:
                    continue
                a0, a1 = a["z0"], a["z0"] + a["part"]["h"]
                c0, c1 = c["z0"], c["z0"] + c["part"]["h"]
                gap = max(c0 - a1, a0 - c1)
                if gap < -0.01:
                    lines.append(f"  CLASH: {a['ref']} and {c['ref']} overlap by {-gap:.1f} mm in height")
                elif gap < 1.0:
                    lower, upper = (a, c) if a0 < c0 else (c, a)
                    lines.append(f"  {upper['ref']} " + ("rests on" if gap < 0.01 else f"clears {gap:.1f} mm over")
                                 + f" {lower['ref']}")
    lcd = next(p for p in parts if p["ref"] == "DS1")
    for p in parts:
        if p["side"] == "top" and p["level"] < 2 and not p["ref"].startswith("ST"):
            lines.append(f"  {p['ref']} under the screen: {overlap(box_of(p), box_of(lcd)) / area(p) * 100:.0f}%")
    above = max(p["z0"] + p["part"]["h"] for p in parts if p["side"] == "top")
    below = max(p["z0"] + p["part"]["h"] for p in parts if p["side"] == "under")
    lines.append(f"  height: {above:g} above + {gen.BOARD_T:g} board + {below:g} below = {above + gen.BOARD_T + below:.1f} mm")
    return "\n".join(lines)


def main():
    gen.models()
    models()
    parts = layout()
    opt = dict(
        key="c3-option-1-70x30", title=f"ESP32-C3 Super Mini + TP4056 boost, {BW:.1f} x {BD:.1f}", board=(BW, BD),
        holes=(COLS, ROWS), parts=[p for p in parts if p["model"]],
        notes=["ESP32-C3 build: screen on 10 mm M2 standoffs at its holes; C3 on headers and charger on 4 mm legs",
               "(gyro under it), both USB ports at the front edge; switch and diode at the back. Under: battery,",
               "tape, backing plate on 6 mm standoffs under the same columns, hairclip."],
    )
    folder = os.path.join(gen.HERE, opt["key"])
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(folder, "hairclip.kicad_pcb"), "w") as f:
        f.write(gen.board_file(opt))
    with open(os.path.join(folder, "hairclip.kicad_pro"), "w") as f:
        json.dump({
            "board": {"design_settings": {"rule_severities": {
                "pth_inside_courtyard": "ignore", "npth_inside_courtyard": "ignore",
                "lib_footprint_issues": "ignore", "lib_footprint_mismatch": "ignore",
                "copper_edge_clearance": "ignore",
            }}},
            "meta": {"filename": "hairclip.kicad_pro", "version": 1},
        }, f, indent=2)
    print(report(parts))


if __name__ == "__main__":
    main()
