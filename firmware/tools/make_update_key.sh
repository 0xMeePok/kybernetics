#!/usr/bin/env bash
# Makes the Kybernetics update key, once. Screens take firmware over Wi-Fi only
# when it's signed with it (main/wifi_update.h).
#
#   firmware/tools/make_update_key.sh
#
# The private half goes to ~/.kybernetics/update_key.pem (or
# $KYBERNETICS_UPDATE_KEY), outside the repo: keep it safe and never share or
# commit it. Lose it and screens sold with this public key can only be updated
# over USB. The public half goes into main/update_key.h, which is committed and
# built into every player. An existing key is kept, never replaced: this only
# writes main/update_key.h again from it.
set -euo pipefail

firmware="$(cd "$(dirname "$0")/.." && pwd)"
key="${KYBERNETICS_UPDATE_KEY:-$HOME/.kybernetics/update_key.pem}"
test_key="${UPDATE_KEY_TEST:-0}"

if [ -e "$key" ]; then
  echo "Using the update key already at $key"
else
  mkdir -p "$(dirname "$key")"
  chmod 700 "$(dirname "$key")"
  (umask 077 && openssl ecparam -name prime256v1 -genkey -noout -out "$key")
  echo "Made a new update key at $key: keep it safe, and never share or commit it."
fi

# The public key, uncompressed: 0x04, then X and Y (the last 65 bytes of its DER form).
bytes="$(openssl ec -in "$key" -pubout -outform DER 2>/dev/null | tail -c 65 | od -An -v -tx1 |
  tr -s ' \n' ' ' | sed -e 's/^ //' -e 's/ $//' -e 's/\([0-9a-f][0-9a-f]\)/0x\1,/g')"
[ "$(echo "$bytes" | tr -cd ',' | wc -c | tr -d ' ')" = 65 ] || { echo "Couldn't read the public key from $key" >&2; exit 1; }

cat > "$firmware/main/update_key.h" <<HEADER
// The public half of the Kybernetics update key (ECDSA P-256, uncompressed).
// Firmware sent over Wi-Fi is taken only when signed with its private half
// (wifi_update.c). Written by tools/make_update_key.sh: don't edit by hand.
#pragma once

#include <stdint.h>

#define UPDATE_KEY_IS_TEST $test_key

static const uint8_t UPDATE_KEY[65] = {
$(echo "$bytes" | fold -w 96 | sed -e "s/^ */    /" -e "s/ *$//")
};
HEADER
echo "Wrote $firmware/main/update_key.h. Build and publish the firmware with: firmware/tools/build_web.sh"
