"""
Fit study for the hairclip build: the parts as 3D blocks on a perfboard, in KiCad.

Writes one KiCad board per option (option-*/hairclip.kicad_pcb), the blocks' 3D models (3d/*.wrl),
and prints a fit report: what's on the board, what overhangs, what the ESP32 board hides, and how
tall the stack is. Run with plain python3; then render with render.sh.

All sizes in mm. X runs along the board's length, Y across it.
"""
import json
import math
import os
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
PITCH = 2.54
BOARD_T = 1.6

# ---- The parts (from the product dimensions) ----
ESP = dict(name="TENSTAR ESP32 + 1.14in screen", w=51.5, d=25.0, h=8.5)
# RNABAU 603040: 3.7 V 800 mAh, 40 x 30 x 6 mm with its protection board, bare red and black leads.
# Drawn with room for the pouch's tolerance, as the 503040 before it was.
BATT = dict(name="LiPo 603040 3.7V 800mAh", w=42.0, d=30.5, h=6.2)
# The MPU-9250 / 6500 board (GY-9250): 10 pins along one long edge, no header, so it lies flat.
GYRO = dict(name="Gyro MPU-9250/6500 board", w=25.5, d=15.5, h=3.0)
# Not given yet: a typical snap hairclip, "smaller than the perfboard".
CLIP = dict(name="Hairclip (assumed 50 x 10 x 6)", w=50.0, d=10.0, h=6.0)
# The ESP32 board stands on two rows of male pin headers soldered into the perfboard. A standard
# header's plastic strip is 2.5 mm tall, and the board rests on it; a second strip slid onto the
# same pins (or "stacking" headers) lifts it to 5 mm. Rows of 12 pins, 22.86 mm (9 holes) apart,
# along the ESP32 board's long edges, on the perfboard's grid.
HEADER_PLASTIC = 2.5
HEADER_ROWS_APART = 9 * PITCH
HEADER_PINS = 12


# Under the perfboard: the battery on foam tape against a backing plate (perfboard or 1 mm plastic,
# the perfboard's size), the two held together at the corners by M2 standoffs and screws, just past
# the battery's ends. The hairclip is glued or screwed to the plate, not to the battery.
# The battery is taped to the plate, not to the perfboard: the header pins' solder joints are under
# the perfboard, trimmed short and covered in kapton tape, and the pouch keeps 1.9 mm clear of them.
TAPE = dict(name="Double-sided foam tape 0.8 mm", w=38.0, d=26.0, h=0.8)
STANDOFF = dict(name="M2 standoff 10 mm", w=3.5, d=3.5, h=10.0)
JOINTS = dict(name="Header joints, trimmed, under kapton", w=HEADER_PINS * 2.54, d=2.54, h=1.1)
# Cuts the battery's red lead. Under the ESP32 board's far end, its lever out past the perfboard.
# Its block, 3d/slide_switch.wrl, is the C3 build's (gen_c3.py).
SWITCH = dict(name="Right-angle slide switch MSK-12C02", w=7.0, d=3.5, h=1.5)
SCREW_HEAD = dict(name="M2 pan head screw", w=3.8, d=3.8, h=1.3)
PLATE = dict(name="Backing plate 55 x 30 x 1.6", w=55.0, d=30.0, h=1.6)


def header(stack):
    return dict(name=f"Pin header 1x{HEADER_PINS}, {stack} plastic{'s' if stack > 1 else ''}",
                w=HEADER_PINS * PITCH, d=PITCH, h=stack * HEADER_PLASTIC)

# ---- 3D blocks (VRML, KiCad reads it in 0.1 inch units) ----
COLOURS = {
    "esp_pcb": (0.08, 0.08, 0.1),
    "screen": (0.02, 0.05, 0.18),
    "usb": (0.75, 0.75, 0.78),
    "batt": (0.78, 0.78, 0.8),
    "batt_tape": (0.95, 0.78, 0.15),
    "gyro_pcb": (0.1, 0.3, 0.75),
    "chip": (0.05, 0.05, 0.05),
    "clip": (0.55, 0.55, 0.6),
    "plastic": (0.1, 0.1, 0.1),
    "brass": (0.8, 0.65, 0.25),
    "steel": (0.6, 0.6, 0.65),
    "plate": (0.12, 0.35, 0.18),
    "tape": (0.9, 0.9, 0.85),
    "pin": (0.85, 0.7, 0.2),
}


# See-through, so what's under the ESP32 board shows in the renders.
CLEAR = {"esp_pcb": 0.6, "screen": 0.4}


def wrl(boxes):
    """boxes: (cx, cy, z0, w, d, h, colour) in mm, footprint origin at 0,0 and the board at z 0."""
    out = ["#VRML V2.0 utf8"]
    for cx, cy, z0, w, d, h, colour in boxes:
        r, g, b = COLOURS[colour]
        t = CLEAR.get(colour, 0)
        s = 1 / PITCH
        out.append(
            f"Transform {{ translation {cx * s:.4f} {-cy * s:.4f} {(z0 + h / 2) * s:.4f} children [ Shape {{"
            f" appearance Appearance {{ material Material {{ diffuseColor {r} {g} {b} specularColor 0.3 0.3 0.3 shininess 0.4 transparency {t} }} }}"
            f" geometry Box {{ size {w * s:.4f} {d * s:.4f} {h * s:.4f} }} }} ] }}"
        )
    return "\n".join(out) + "\n"


def models():
    os.makedirs(os.path.join(HERE, "3d"), exist_ok=True)
    e, b, g, c = ESP, BATT, GYRO, CLIP
    files = {
        # The ESP32 board: its PCB and parts, the 1.14" screen (about 25 x 14 mm lit) and USB-C at one end.
        "esp32_tdisplay": [
            (0, 0, 0, e["w"], e["d"], e["h"] - 0.6, "esp_pcb"),
            (-3, 0, e["h"] - 0.6, 30.0, 18.0, 0.6, "screen"),
            (e["w"] / 2 - 3.5, 0, 1.5, 7.5, 9.0, 3.2, "usb"),
        ],
        # The pouch, with the yellow tape over its protection board at the wire end.
        "lipo_603040": [
            (0, 0, 0, b["w"] - 5, b["d"], b["h"], "batt"),
            (b["w"] / 2 - 2.5, 0, 0, 5.0, b["d"] - 2, b["h"] - 0.6, "batt_tape"),
        ],
        # Laid as the firmware expects (BOARD_IMU_QUARTER_TURN): chip up, its ten pins along the edge
        # towards -Y (the ESP32 board's 3V 36 37 row), VCC at +X (the USB-C end).
        "gyro_mpu6500": [
            (0, 0, 0, g["w"], g["d"], 1.6, "gyro_pcb"),
            (0, 1.5, 1.6, 3.0, 3.0, 0.9, "chip"),
            (g["w"] / 2 - 5, 3.5, 1.6, 2.0, 3.0, g["h"] - 1.6, "chip"),
            *[((i - 4.5) * PITCH, -g["d"] / 2 + 1.3, 1.6, 1.4, 1.4, 0.1, "pin") for i in range(10)],
        ],
        "header_joints": [(0, 0, 0, JOINTS["w"], JOINTS["d"], JOINTS["h"], "tape")],
        # Layout 1's headers: two plastics, the pins cut to 1 mm under the perfboard.
        "header_x2_trimmed": [(0, 0, 0, HEADER_PINS * PITCH, PITCH, 2 * HEADER_PLASTIC, "plastic")]
        + [((i - (HEADER_PINS - 1) / 2) * PITCH, 0, -BOARD_T - 1.0, 0.64, 0.64, BOARD_T + 1.0 + 2 * HEADER_PLASTIC + 2.0, "pin")
           for i in range(HEADER_PINS)],
        **{f"header_x{n}": [(0, 0, 0, HEADER_PINS * PITCH, PITCH, n * HEADER_PLASTIC, "plastic")]
           + [((i - (HEADER_PINS - 1) / 2) * PITCH, 0, -BOARD_T - 3.0, 0.64, 0.64, BOARD_T + 3.0 + n * HEADER_PLASTIC + 2.0, "pin")
              for i in range(HEADER_PINS)] for n in (1, 2)},
        "standoff_m2x10": [(0, 0, 0, STANDOFF["w"], STANDOFF["d"], STANDOFF["h"], "brass")],
        "screw_head": [(0, 0, 0, SCREW_HEAD["w"], SCREW_HEAD["d"], SCREW_HEAD["h"], "steel")],
        "plate": [(0, 0, 0, PLATE["w"], PLATE["d"], PLATE["h"], "plate")],
        "foam_tape": [(0, 0, 0, TAPE["w"], TAPE["d"], TAPE["h"], "tape")],
        "hairclip": [
            (0, 0, 0, c["w"], c["d"], 1.0, "clip"),
            (0, 0, 1.0, c["w"] - 4, c["d"] - 3, c["h"] - 1.0, "clip"),
        ],
    }
    for name, boxes in files.items():
        with open(os.path.join(HERE, "3d", f"{name}.wrl"), "w") as f:
            f.write(wrl(boxes))


# ---- KiCad board ----
def uid():
    return str(uuid.uuid4())


def text(kind, value, x, y, layer, size=1.0, mirror=False):
    j = " (justify mirror)" if mirror else ""
    value = value.replace("\\", "\\\\").replace('"', '\\"')  # KiCad strings: escape quotes
    return (
        f'  (property "{kind}" "{value}" (at {x:.3f} {y:.3f} 0) (layer "{layer}") (uuid "{uid()}")'
        f" (effects (font (size {size} {size}) (thickness 0.15)){j}))"
    )


def rect(x1, y1, x2, y2, layer, width=0.12):
    return (
        f"  (fp_rect (start {x1:.3f} {y1:.3f}) (end {x2:.3f} {y2:.3f}) (stroke (width {width}) (type default))"
        f' (fill none) (layer "{layer}") (uuid "{uid()}"))'
    )


def footprint(ref, part, model, x, y, z0, bottom=False, courtyard=True, rot=0):
    """A part as an outline on the Fab layer, a courtyard where it rests on the board, and its block."""
    side = "B" if bottom else "F"
    w, d = (part["w"], part["d"]) if rot % 180 == 0 else (part["d"], part["w"])
    lines = [
        f'(footprint "Fit:{model}" (layer "{side}.Cu") (uuid "{uid()}") (at {x:.3f} {y:.3f})',
        text("Reference", ref, 0, -d / 2 + 1.5, f"{side}.Fab", 1.0, bottom),
        text("Value", part["name"], 0, 0, f"{side}.Fab", 1.0, bottom),
        "  (attr board_only exclude_from_pos_files exclude_from_bom)",
        rect(-w / 2, -d / 2, w / 2, d / 2, f"{side}.Fab"),
    ]
    if courtyard:
        lines.append(rect(-w / 2, -d / 2, w / 2, d / 2, f"{side}.CrtYd", 0.05))
    else:
        # Stacked on something else: shown, but not checked against what's under it.
        lines.append(rect(-w / 2, -d / 2, w / 2, d / 2, "User.1"))
    lines.append(
        f'  (model "${{KIPRJMOD}}/../3d/{model}.wrl" (offset (xyz 0 0 {z0:.3f})) (scale (xyz 1 1 1))'
        f" (rotate (xyz 0 0 {rot})))"
    )
    lines.append(")")
    return "\n".join(lines)


def perfboard(cols, rows, cx, cy):
    """The green perfboard's holes: 1 mm holes with tinned pads on a 2.54 mm grid."""
    lines = [
        f'(footprint "Fit:Perfboard_{cols}x{rows}" (layer "F.Cu") (uuid "{uid()}") (at {cx:.3f} {cy:.3f})',
        text("Reference", "PERF1", 0, 0, "F.Fab"),
        text("Value", f"Perfboard {cols} x {rows} holes", 0, 1.5, "F.Fab"),
        "  (attr board_only exclude_from_pos_files exclude_from_bom)",
    ]
    for i in range(cols):
        for j in range(rows):
            x = (i - (cols - 1) / 2) * PITCH
            y = (j - (rows - 1) / 2) * PITCH
            lines.append(
                f'  (pad "" thru_hole circle (at {x:.3f} {y:.3f}) (size 1.8 1.8) (drill 1.0)'
                f' (layers "*.Cu" "*.Mask") (uuid "{uid()}"))'
            )
    lines.append(")")
    return "\n".join(lines)


LAYERS = """  (layers
    (0 "F.Cu" signal) (31 "B.Cu" signal)
    (32 "B.Adhes" user "B.Adhesive") (33 "F.Adhes" user "F.Adhesive")
    (34 "B.Paste" user) (35 "F.Paste" user)
    (36 "B.SilkS" user "B.Silkscreen") (37 "F.SilkS" user "F.Silkscreen")
    (38 "B.Mask" user) (39 "F.Mask" user)
    (40 "Dwgs.User" user "User.Drawings") (41 "Cmts.User" user "User.Comments")
    (42 "Eco1.User" user "User.Eco1") (43 "Eco2.User" user "User.Eco2")
    (44 "Edge.Cuts" user) (45 "Margin" user)
    (46 "B.CrtYd" user "B.Courtyard") (47 "F.CrtYd" user "F.Courtyard")
    (48 "B.Fab" user) (49 "F.Fab" user)
    (50 "User.1" user "Stacked"))"""


def board_file(opt):
    ox, oy = 100.0, 100.0
    bw, bd = opt["board"]
    items = [perfboard(opt["holes"][0], opt["holes"][1], ox + bw / 2, oy + bd / 2)]
    for p in opt["parts"]:
        items.append(
            footprint(p["ref"], p["part"], p["model"], ox + p["x"], oy + p["y"], p["z0"], p["side"] == "under",
                      p["level"] == 0, p.get("rot", 0))
        )
    notes = "\\n".join(opt["notes"])
    return f"""(kicad_pcb (version 20240108) (generator "hairclip-fit") (generator_version "8.0")
  (general (thickness {BOARD_T}) (legacy_teardrops no))
  (paper "A4")
  (title_block (title "Hairclip fit: {opt['title']}"))
{LAYERS}
  (setup (pad_to_mask_clearance 0) (allow_soldermask_bridges_in_footprints no))
  (net 0 "")
  (gr_rect (start {ox:.3f} {oy:.3f}) (end {ox + bw:.3f} {oy + bd:.3f}) (stroke (width 0.1) (type default)) (fill none) (layer "Edge.Cuts") (uuid "{uid()}"))
  (gr_text "{notes}" (at {ox:.3f} {oy + bd + 4:.3f} 0) (layer "Cmts.User") (uuid "{uid()}") (effects (font (size 1.2 1.2) (thickness 0.15)) (justify left top)))
{chr(10).join(items)}
)
"""


def corners(bw, bd, cols, rows, under_level=3):
    """Standoffs in the corner holes past the battery's ends (drilled out to 2.2 mm), a screw head
    on top of the perfboard (under the ESP32 board) and under the plate for each: the second hole in
    from each end and each long edge."""
    xs = [bw / 2 + (i - (cols - 1) / 2) * PITCH for i in (1, cols - 2)]
    ys = [bd / 2 + (j - (rows - 1) / 2) * PITCH for j in (1, rows - 2)]
    out = []
    for n, (x, y) in enumerate([(x, y) for x in xs for y in ys], 1):
        out += [
            dict(ref=f"SO{n}", part=STANDOFF, model="standoff_m2x10", x=x, y=y, z0=0, side="under", level=0),
            dict(ref=f"SH{n}", part=SCREW_HEAD, model="screw_head", x=x, y=y, z0=0, side="top", level=0),
            dict(ref=f"SB{n}", part=SCREW_HEAD, model="screw_head", x=x, y=y, z0=STANDOFF["h"] + PLATE["h"], side="under", level=under_level),
        ]
    return out


# ---- The options ----
# The battery goes under the perfboard in every option: ESP32 board and gyro on top, perfboard,
# battery, hairclip. Each part has a side ("top" or "under") and a level: 0 on the perfboard, 1 on
# the part at level 0.
def options():
    e, b, g, c = ESP, BATT, GYRO, CLIP
    # Cut from a 30 x 70 mm perfboard (10 x 24 holes): 22 holes long, cut between holes, about 56 mm.
    cols, rows = 22, 10
    bw, bd = round(cols * PITCH, 2), 30.0
    out = []

    # 1, the build: the gyro on the perfboard between the header rows, under the ESP32 board. One
    # header plastic (2.5 mm) is lower than the gyro (3 mm), so the headers carry two.
    h2 = header(2)
    rows_y = (bd / 2 - HEADER_ROWS_APART / 2, bd / 2 + HEADER_ROWS_APART / 2)
    out.append(dict(
        key="option-1-gyro-under-esp32-56x30", title="1. Gyro under the ESP32 board, battery under the perfboard",
        board=(bw, bd), holes=(cols, rows),
        parts=[
            dict(ref="U2", part=g, model="gyro_mpu6500", x=bw / 2, y=bd / 2, z0=0, side="top", level=0),
            dict(ref="J1", part=h2, model="header_x2_trimmed", x=bw / 2, y=rows_y[0], z0=0, side="top", level=0),
            dict(ref="J2", part=h2, model="header_x2_trimmed", x=bw / 2, y=rows_y[1], z0=0, side="top", level=0),
            dict(ref="SW1", part=SWITCH, model="slide_switch", x=0.4 + SWITCH["d"] / 2, y=bd / 2, z0=0, side="top", level=0, rot=270),
            dict(ref="U1", part=e, model="esp32_tdisplay", x=bw / 2, y=bd / 2, z0=h2["h"], side="top", level=1),
            dict(ref="JT1", part=JOINTS, model="header_joints", x=bw / 2, y=rows_y[0], z0=0, side="under", level=0),
            dict(ref="JT2", part=JOINTS, model="header_joints", x=bw / 2, y=rows_y[1], z0=0, side="under", level=0),
            dict(ref="BT1", part=b, model="lipo_603040", x=bw / 2, y=bd / 2, z0=STANDOFF["h"] - TAPE["h"] - b["h"], side="under", level=1),
            dict(ref="TP1", part=TAPE, model="foam_tape", x=bw / 2, y=bd / 2, z0=STANDOFF["h"] - TAPE["h"], side="under", level=2),
            dict(ref="PL1", part=PLATE, model="plate", x=bw / 2, y=bd / 2, z0=STANDOFF["h"], side="under", level=3),
            dict(ref="CLIP1", part=c, model="hairclip", x=bw / 2, y=bd / 2, z0=STANDOFF["h"] + PLATE["h"], side="under", level=4),
            *corners(bw, bd, cols, rows, under_level=4),
        ],
        notes=["Option 1 (the build): ESP32 board on its pin headers with two plastics each (5 mm), over the gyro",
               "between the rows; the slide switch under its far end, lever out past the perfboard. Under the perfboard:",
               "the header joints trimmed and under kapton, then the 603040 battery on foam tape on a backing plate, held",
               "by four M2 x 10 mm standoffs at the corners; the hairclip glued or screwed to the plate."],
    ))

    # 2: the ESP32 board flat on the perfboard; the gyro under the battery, beside the clip.
    out.append(dict(
        key="option-2-gyro-by-clip-56x30", title="2. Gyro beside the clip, under the battery",
        board=(bw, bd), holes=(cols, rows),
        parts=[
            dict(ref="J1", part=header(1), model="header_x1", x=bw / 2, y=rows_y[0], z0=0, side="top", level=0),
            dict(ref="J2", part=header(1), model="header_x1", x=bw / 2, y=rows_y[1], z0=0, side="top", level=0),
            dict(ref="U1", part=e, model="esp32_tdisplay", x=bw / 2, y=bd / 2, z0=HEADER_PLASTIC, side="top", level=1),
            dict(ref="BT1", part=b, model="lipo_603040", x=bw / 2, y=bd / 2, z0=0, side="under", level=0),
            dict(ref="U2", part=g, model="gyro_mpu6500", x=bw / 2, y=bd - 1.0 - g["d"] / 2, z0=b["h"], side="under", level=1),
            dict(ref="CLIP1", part=c, model="hairclip", x=bw / 2, y=1.0 + c["d"] / 2, z0=b["h"], side="under", level=1),
        ],
        notes=["Option 2: ESP32 board on standard headers (2.5 mm); battery under the perfboard; gyro and clip side by side",
               "on the battery's underside (clip off-centre, gyro faces the hair)."],
    ))
    return out


# ---- Fit report ----
def box_of(p):
    w, d = (p["part"]["w"], p["part"]["d"]) if p.get("rot", 0) % 180 == 0 else (p["part"]["d"], p["part"]["w"])
    return (p["x"] - w / 2, p["y"] - d / 2, p["x"] + w / 2, p["y"] + d / 2)


def overlap(a, b):
    return max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))


def area(p):
    x1, y1, x2, y2 = box_of(p)
    return (x2 - x1) * (y2 - y1)


def report(opt):
    bw, bd = opt["board"]
    lines = [f"{opt['title']}  (board {bw:g} x {bd:g} mm, {opt['holes'][0]} x {opt['holes'][1]} holes)"]
    parts = opt["parts"]
    for p in parts:
        x1, y1, x2, y2 = box_of(p)
        over = max(-x1, -y1, x2 - bw, y2 - bd, 0)
        where = "within the board" if over <= 0 else f"past the board's edge by {over:.2f} mm"
        lines.append(f"  {p['ref']:6} {p['side']:5} {p['part']['name']:34} {where}")
    levels = range(max(p["level"] for p in parts) + 1)
    for side in ("top", "under"):
        for level in levels:
            same = [p for p in parts if p["side"] == side and p["level"] == level]
            for i in range(len(same)):
                for k in range(i + 1, len(same)):
                    a = overlap(box_of(same[i]), box_of(same[k]))
                    if a:
                        lines.append(f"  CLASH: {same[i]['ref']} and {same[k]['ref']} overlap by {a:.1f} mm2")
        # What sits on lower parts: how much of it they hold up (those whose tops it touches), and how
        # far it clears the ones it passes over.
        for p in parts:
            if p["side"] == side and p["level"] > 0:
                lower = [q for q in parts if q["side"] == side and q["level"] < p["level"] and overlap(box_of(p), box_of(q))]
                base = [q for q in lower if abs(q["z0"] + q["part"]["h"] - p["z0"]) < 0.05]
                def between(q):
                    top = q["z0"] + q["part"]["h"]
                    return any(r is not q and r["z0"] >= top - 0.05 and overlap(box_of(r), box_of(q))
                               for r in lower)

                for q in lower:
                    if q not in base and q["z0"] + q["part"]["h"] > p["z0"] - 3 and not between(q):
                        gap = p["z0"] - (q["z0"] + q["part"]["h"])
                        lines.append(f"  {p['ref']} clears {q['ref']} by {gap:.1f} mm" if gap > 0 else
                                     f"  CLASH: {p['ref']} sits {-gap:.1f} mm into {q['ref']}")
                held = sum(overlap(box_of(p), box_of(q)) for q in base) / area(p)
                if base:
                    names = " and ".join(q["ref"] for q in base)
                    lines.append(f"  {p['ref']} rests on {names}, under {held * 100:.0f}% of its area")
                else:
                    below = [q["ref"] for q in parts if q["side"] == side and abs(q["z0"] - p["z0"] - p["part"]["h"]) < 0.05
                             and overlap(box_of(p), box_of(q))]
                    lines.append(f"  {p['ref']} is held by {' and '.join(below) or 'nothing'} under it, clear of what's above")
    esp = next(p for p in parts if p["ref"] == "U1")
    gyro = next(p for p in parts if p["ref"] == "U2")
    if gyro["side"] == "top":
        lines.append(f"  on standard headers ({HEADER_PLASTIC:g} mm) U1 would sit "
                     f"{gyro['part']['h'] - HEADER_PLASTIC:.1f} mm into U2")
    for p in parts:
        if p["side"] == "top" and p is not esp:
            lines.append(f"  {p['ref']} hidden under the ESP32 board: {overlap(box_of(p), box_of(esp)) / area(p) * 100:.0f}%")
    above = max(p["z0"] + p["part"]["h"] for p in parts if p["side"] == "top")
    below = max(p["z0"] + p["part"]["h"] for p in parts if p["side"] == "under")
    lines.append(f"  height: {above:g} above + {BOARD_T:g} board + {below:g} below = {above + BOARD_T + below:.1f} mm")
    return "\n".join(lines)


def main():
    models()
    for opt in options():
        folder = os.path.join(HERE, opt["key"])
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, "hairclip.kicad_pcb"), "w") as f:
            f.write(board_file(opt))
        with open(os.path.join(folder, "hairclip.kicad_pro"), "w") as f:
            # Parts sit on the perfboard's holes on purpose, and their footprints live only in this
            # board: DRC checks only what matters here, parts on the same side overlapping.
            json.dump({
                "board": {"design_settings": {"rule_severities": {
                    "pth_inside_courtyard": "ignore", "npth_inside_courtyard": "ignore",
                    "lib_footprint_issues": "ignore", "lib_footprint_mismatch": "ignore",
                    "copper_edge_clearance": "ignore",  # a real perfboard's holes run close to its cut edge
                }}},
                "meta": {"filename": "hairclip.kicad_pro", "version": 1},
            }, f, indent=2)
        print(report(opt) + "\n")


if __name__ == "__main__":
    main()
