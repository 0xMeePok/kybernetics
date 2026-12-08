// The radio between boards (ESPER_LINK), for Proximity (near.h): ESP-NOW,
// Wi-Fi frames sent straight from board to board on channel 1 with no router.
// Paired boards sign their frames with the key they agreed (link_core.h).
//
// Before 1.26.0 the board plugged into the website could also add others as
// its "children" and pass them pictures, firmware and commands by radio. Boards
// now go over one Wi-Fi network instead (wifi_update.h), so that is gone; a
// board still on an older player is simply not heard.
//
// The website asks whether the radio is up with one line over USB or Wi-Fi:
//
//   link ?   -> @me MAC free BOARD VERSION - -, then @list
//               (@off while the radio isn't on yet, or didn't start)
#pragma once

#include <stddef.h>
#include "esp_err.h"

// Starts the radio, and Proximity on it. NVS must be ready.
esp_err_t link_start(void);

// A "link ..." line from the website. Always returns 0 (no raw bytes follow).
size_t link_serial_line(const char *line);
