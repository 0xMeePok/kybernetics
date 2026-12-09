#!/usr/bin/env python3
"""Copies a finished build into the website, ready for "Put it on my screen".

    python tools/web_firmware.py build ../public/firmware/esper-1.9/devkit-38 devkit-38

Writes the bootloader, partition table and player, plus manifest.json in the
ESP Web Tools format (builds -> chipFamily -> parts with path and offset), with
each part's size and SHA-256 and the board it was built for. The website checks
every download against the manifest, that the board matches the one picked,
and that the media partition is where it writes pictures. Run it through
tools/build_web.sh.

The player is signed with the update key (tools/make_update_key.sh), read from
$KYBERNETICS_UPDATE_KEY or ~/.kybernetics/update_key.pem: its signature goes in
the manifest, and screens take it over Wi-Fi only with that (wifi_update.h).
"""

import csv
import os
import hashlib
import json
import re
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent


def media_offset(partitions_csv: Path) -> int:
    rows = (line for line in partitions_csv.read_text().splitlines() if line.strip() and not line.startswith("#"))
    for row in csv.reader(rows):
        cells = [cell.strip() for cell in row]
        if cells[0] == "media":
            return int(cells[3], 0)
    sys.exit(f"No media partition in {partitions_csv}")


def firmware_version() -> str:
    header = (HERE / "main" / "version.h").read_text()
    match = re.search(r'#define ESPER_FIRMWARE_VERSION "([^"]+)"', header)
    if not match:
        sys.exit("ESPER_FIRMWARE_VERSION not found in main/version.h")
    return match.group(1)


def update_key():
    path = Path(os.environ.get("KYBERNETICS_UPDATE_KEY", Path.home() / ".kybernetics" / "update_key.pem"))
    if not path.exists():
        sys.exit(f"No update key at {path}: make one with tools/make_update_key.sh (or set KYBERNETICS_UPDATE_KEY)")
    from cryptography.hazmat.primitives import serialization

    key = serialization.load_pem_private_key(path.read_bytes(), None)
    public = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    built_in = bytes(int(b, 16) for b in re.findall(r"0x([0-9a-f]{2})", (HERE / "main" / "update_key.h").read_text()))
    if public != built_in:
        sys.exit(f"The key at {path} isn't the one in main/update_key.h: run tools/make_update_key.sh, then build again")
    return key


def sign(key, data: bytes) -> str:
    """ECDSA P-256 over SHA-256, as r then s (32 bytes each), in hex."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec, utils

    r, s = utils.decode_dss_signature(key.sign(data, ec.ECDSA(hashes.SHA256())))
    return (r.to_bytes(32, "big") + s.to_bytes(32, "big")).hex()


def app_offset(partitions_csv: Path) -> int:
    rows = (line for line in partitions_csv.read_text().splitlines() if line.strip() and not line.startswith("#"))
    for row in csv.reader(rows):
        cells = [cell.strip() for cell in row]
        if cells[0] == "ota_0":
            return int(cells[3], 0)
    sys.exit(f"No ota_0 partition in {partitions_csv}")


# esptool's chip name -> the name ESP Web Tools and esptool-js use.
CHIP_FAMILIES = {"esp32": "ESP32", "esp32c3": "ESP32-C3"}


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    build, out, board = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
    args = json.loads((build / "flasher_args.json").read_text())
    chip = args["extra_esptool_args"]["chip"]
    if chip not in CHIP_FAMILIES:
        sys.exit(f"Expected an ESP32 or ESP32-C3 build, not {chip}")

    sdkconfig = (build / "sdkconfig").read_text() if (build / "sdkconfig").exists() else ""
    flag = "CONFIG_ESPER_BOARD_" + board.upper().replace("-", "_") + "=y"
    if flag not in sdkconfig:
        sys.exit(f"{build} was not built for {board} (no {flag} in its sdkconfig)")
    table = re.search(r'CONFIG_PARTITION_TABLE_CUSTOM_FILENAME="([^"]+)"', sdkconfig)
    partitions = HERE / (table.group(1) if table else "partitions.media.csv")

    key = update_key()
    player_at = app_offset(partitions)

    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("*.bin"):
        old.unlink()
    parts = []
    for offset, name in sorted(args["flash_files"].items(), key=lambda item: int(item[0], 16)):
        source = build / name
        target = Path(name).name
        shutil.copyfile(source, out / target)
        data = source.read_bytes()
        part = {
            "path": target,
            "offset": int(offset, 16),
            "size": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
        }
        if part["offset"] == player_at:
            # Screens compare this version before taking an update: it has to be the player's own.
            stamped = data[0x30:0x50].split(b"\0")[0].decode(errors="replace")
            if stamped != firmware_version():
                sys.exit(f"The player says it's version {stamped!r}, not {firmware_version()}: build it again")
            part["signature"] = sign(key, data)
        parts.append(part)
    if not any("signature" in part for part in parts):
        sys.exit(f"No player at 0x{player_at:x} to sign")

    manifest = {
        "name": "ESPER player",
        "version": firmware_version(),
        "screen": "1.9",
        "board": board,
        "mediaOffset": media_offset(partitions),
        "new_install_prompt_erase": False,
        "builds": [{"chipFamily": CHIP_FAMILIES[chip], "parts": parts}],
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    total = sum(part["size"] for part in parts)
    print(f"Wrote {out} for {board} ({len(parts)} files, {total // 1024} KB, media at 0x{manifest['mediaOffset']:x})")


if __name__ == "__main__":
    main()
