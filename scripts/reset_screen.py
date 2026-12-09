#!/usr/bin/env python3
"""Puts an ESPER screen back the way it came: only the join card.

Erases the whole flash over USB, then writes the player from public/firmware for the screen's
board. Everything else goes: the picture or playlist, the network it was put on, paired boards,
shot counts and its own Wi-Fi password (it makes a new one). It starts on the join card, with its
own Wi-Fi name, the new password and a QR code.

    npm run reset-screen                                  # finds the port and the board
    npm run reset-screen -- --port /dev/cu.usbmodem1101
    npm run reset-screen -- --board devkit-38             # a blank or unreadable DevKit
    npm run reset-screen -- --yes                         # don't ask first

Needs esptool for this Python: pip install esptool
"""

from __future__ import annotations

import argparse
import glob
import hashlib
import json
import re
import subprocess
import sys
import time
from pathlib import Path

FIRMWARE = Path(__file__).resolve().parent.parent / "public" / "firmware" / "esper-1.9"
BOARDS = sorted(p.name for p in FIRMWARE.iterdir() if (p / "manifest.json").exists())
PORT_PATTERNS = [
    "/dev/cu.usbmodem*", "/dev/cu.usbserial*", "/dev/cu.SLAB_USBtoUART*", "/dev/cu.wchusbserial*",
    "/dev/ttyACM*", "/dev/ttyUSB*",
]


def fail(message: str) -> None:
    print(f"\n{message}", file=sys.stderr)
    sys.exit(1)


def find_port() -> str:
    ports = sorted({p for pattern in PORT_PATTERNS for p in glob.glob(pattern)})
    if not ports:
        fail("No screen found on USB. Plug it in with a data cable (not a charge-only one).")
    if len(ports) > 1:
        fail("More than one USB serial port: pick one with --port\n  " + "\n  ".join(ports))
    return ports[0]


def port_in_use(port: str) -> str | None:
    """The program holding the port open, if lsof can tell."""
    try:
        out = subprocess.run(["lsof", "-Fc", port], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.TimeoutExpired):
        return None
    names = [line[1:] for line in out.splitlines() if line.startswith("c")]
    return names[0] if names else None


def board_from_log(port: str) -> str | None:
    """Restarts the screen and reads the "board <id>:" line the player logs at start-up."""
    import serial  # comes with esptool

    try:
        with serial.Serial(port, 115200, timeout=0.2) as s:
            s.dtr = False
            s.rts = True  # holds EN low: a restart, with BOOT left alone
            time.sleep(0.1)
            s.rts = False
            log = b""
            until = time.time() + 5
            while time.time() < until:
                log += s.read(4096)
                match = re.search(rb"board ([a-z0-9]+-[a-z0-9]+): ", log)
                if match:
                    return match.group(1).decode()
    except serial.SerialException as e:
        fail(f"Couldn't open {port}: {e}")
    return None


def esptool(command: str, *args: str, port: str, capture: bool = False) -> str:
    """Runs one esptool command; esptool before 5 spells them with underscores."""
    import esptool as tool

    if int(tool.__version__.split(".")[0]) < 5:
        command = command.replace("-", "_")
    result = subprocess.run(
        [sys.executable, "-m", "esptool", "--port", port, "--baud", "460800", command, *args],
        capture_output=capture,
        text=True,
    )
    if result.returncode != 0:
        if capture:
            print(result.stdout + result.stderr, file=sys.stderr)
        # "Wrong boot mode": the board restarted but its auto-reset didn't hold BOOT (GPIO 0)
        # low, as on some 30-pin USB-C DevKits. Only the BOOT button gets those into install mode.
        fail(
            "esptool stopped: see above. Unplug the screen, plug it back in and try again. If it said"
            " \"Wrong boot mode\", hold the BOOT button on the board while it connects, and let go"
            " once it's writing."
        )
    return result.stdout if capture else ""


def board_from_chip(port: str) -> str | None:
    """Only the C3 is one board for one chip; a plain ESP32 could be either DevKit."""
    out = esptool("chip-id", port=port, capture=True)
    return "c3-mini" if "ESP32-C3" in out else None


def ask_board() -> str:
    devkits = [b for b in BOARDS if b.startswith("devkit")]
    if not sys.stdin.isatty():
        fail(f"Couldn't tell which board this is: pick one with --board ({', '.join(devkits)})")
    print("Couldn't read the board from the screen. It's an ESP32 DevKit; which one?")
    for i, board in enumerate(devkits, 1):
        print(f"  {i}. {board}")
    answer = input("Number: ").strip()
    if not answer.isdigit() or not 1 <= int(answer) <= len(devkits):
        fail("No board picked: nothing was changed.")
    return devkits[int(answer) - 1]


def parts_for(board: str) -> tuple[str, list[str]]:
    """The manifest's version, and esptool's offset/file pairs, each file checked against it."""
    folder = FIRMWARE / board
    manifest = json.loads((folder / "manifest.json").read_text())
    pairs: list[str] = []
    for part in manifest["builds"][0]["parts"]:
        path = folder / part["path"]
        data = path.read_bytes()
        if len(data) != part["size"] or hashlib.sha256(data).hexdigest() != part["sha256"]:
            fail(f"{path} doesn't match its manifest: rebuild with firmware/tools/build_web.sh")
        pairs += [hex(part["offset"]), str(path)]
    return manifest["version"], pairs


def main() -> None:
    parser = argparse.ArgumentParser(description="Erase an ESPER screen back to only its join card.")
    parser.add_argument("--port", help="the screen's USB serial port (found by itself if there's one)")
    parser.add_argument("--board", choices=BOARDS, help="skip reading the board from the screen")
    parser.add_argument("--yes", action="store_true", help="don't ask before erasing")
    args = parser.parse_args()

    try:
        import esptool as _  # noqa: F401
    except ImportError:
        fail(f"esptool isn't installed for {sys.executable}: pip install esptool")

    port = args.port or find_port()
    holder = port_in_use(port)
    if holder:
        fail(f"{port} is open in {holder}. Close the website tab or serial monitor using it, then try again.")

    board = args.board
    if not board:
        print(f"Reading the board from the screen on {port}...")
        board = board_from_log(port) or board_from_chip(port) or ask_board()
    if board not in BOARDS:
        fail(f"This screen says it's a {board}, and there's no firmware for that here ({', '.join(BOARDS)}).")
    version, pairs = parts_for(board)

    print(f"\nScreen on {port}: {board}. It gets ESPER player {version} and nothing else.")
    print("Erased: the picture or playlist, the network it was put on, paired boards, shot counts,")
    print("and its own Wi-Fi password (it makes a new one). This can't be undone.")
    if not args.yes:
        if not sys.stdin.isatty() or input("Erase it? [y/N] ").strip().lower() not in ("y", "yes"):
            fail("Nothing was changed.")

    esptool("erase-flash", port=port)
    esptool("write-flash", *pairs, port=port)
    print("\nDone. The screen restarts on its join card: its own Wi-Fi name, a new password and a QR code.")


if __name__ == "__main__":
    main()
