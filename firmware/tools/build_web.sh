#!/usr/bin/env bash
# Builds the player once per board and puts what the website flashes into
# public/firmware/esper-1.9/<board>/, one manifest per board (like ESPVerse:
# the person picks their board, and gets the build made for its wiring).
# Run from an ESP-IDF terminal (idf.py on the PATH), then commit the result.
set -euo pipefail

firmware="$(cd "$(dirname "$0")/.." && pwd)"
cd "$firmware"
out="$firmware/../public/firmware/esper-1.9"
# Every board, or only the ones named (tools/build_web.sh t-display): the others' builds stay.
boards=("$@")
[ ${#boards[@]} -eq 0 ] && boards=(devkit-38 devkit-30 c3-mini t-display)
for board in "${boards[@]}"; do
  [ -f "sdkconfig.board.$board" ] || { echo "No board called $board (no sdkconfig.board.$board)" >&2; exit 1; }
  rm -rf "${out:?}/$board"
  build="build-web-$board"
  target=esp32
  [ "$board" = c3-mini ] && target=esp32c3
  # A board on another chip needs a fresh build folder, not just a new sdkconfig.
  if [ -f "$build/sdkconfig" ] && ! grep -q "^CONFIG_IDF_TARGET=\"$target\"" "$build/sdkconfig"; then
    rm -rf "$build"
  fi
  rm -f "$build/sdkconfig"
  idf.py -B "$build" -D IDF_TARGET="$target" -D SDKCONFIG="$build/sdkconfig" \
    -D SDKCONFIG_DEFAULTS="sdkconfig.defaults;sdkconfig.board.$board" build
  python3 tools/web_firmware.py "$build" "$out/$board" "$board"
done
