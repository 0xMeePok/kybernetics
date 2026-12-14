// The screen's Wi-Fi (ESPER_WIFI_UPDATE): how a phone reaches the screen, with
// no cable and no buttons.
//
// The screen always makes its own Wi-Fi, ESPER-XXXXXX, with a 12-digit
// password made once and kept (printed on the card in the box; the website
// reads it over USB at preload, and a new screen shows it until something is
// sent to it). A phone joins it and the website, opened from the phone, talks
// to the screen through the screen's own page (update.html), at
// http://192.168.4.1/.
//
// For Boards only, the screen can also join one Wi-Fi network (a phone's
// hotspot or the home Wi-Fi) that it was told about, so a phone on that
// network reaches every screen on it, and the radio between screens works
// on that network's channel. It stays joined whenever the network is there.
// On it, every screen says hello by UDP broadcast every 5 s (port
// WU_HELLO_PORT, wifi_update_core.h) and keeps the screens it hears, so the
// website learns where they all are from any one of them (GET /screens).
//
// Served on both:
//   GET  /         the screen's own page, which the website talks through
//   GET  /info     what this screen is, as JSON (with its own Wi-Fi's password
//                  to a phone on that Wi-Fi only, and "battery" and "charging"
//                  on a board that reads its battery, battery.h, 1.31.0 and newer)
//   GET  /screens  the screens on the network this one hears, itself first,
//                  as JSON (player 1.27.0 and newer; their batteries 1.31.0 and newer)
//   GET  /log?since=N   what the screen has said since byte N (X-Log-Start, X-Log-Next)
//   POST /serial   lines (and "link data" bytes) as if sent over USB (serial_cmd.h)
//   POST /media    a picture, as the website packs it (media_format.h)
//   POST /update?board=ID&sig=HEX   new firmware (esper_player.bin). Taken only
//                  when signed with the Kybernetics update key (update_key.h),
//                  made for this board, and not older than the one running.
//   POST /network  ssid=NAME&password=PASSWORD: join this network from now on
//                  (an empty name forgets it)
//
// Commands (serial_cmd.h), answered with "wifi: @..." log lines:
//   wifi?          -> @own NAME [PASSWORD: over USB only], @network STATE [NAME] [ADDRESS]
//   wifi network ssid=..&password=..   save a network (form-encoded) and join it -> @saved NAME
//   wifi forget    forget it -> @forgot
// As things change:
//   @network none | joining NAME | joined ADDRESS | failed password|not-found|no-answer | paused
//   @guests N      phones and computers on the screen's own Wi-Fi
//   @heard a screen at ADDRESS   a screen on the network said hello for the first time
//   @progress PERCENT   an update arriving
//   @updated VERSION    it checked out: restarting on it
//   @failed WHY         it didn't (lost, damaged, not-ours, unsigned, older, other-board, size, busy, no-room, flash)
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"

// Names the screen's own Wi-Fi and reads its password and saved network, and
// gets Wi-Fi's network side ready. Call after NVS, before the radio starts
// (link_start).
esp_err_t wifi_update_init(void);

// Opens the screen's own Wi-Fi and its pages, and joins the saved network.
// Call once the radio link is running.
void wifi_update_start(void);

// Draws the screen's Wi-Fi name and password over the test card, and a QR
// code a phone's camera joins it with, for a new screen nothing was sent to yet. Call with the media lock held.
void wifi_update_draw_join(void);

// A "wifi ..." line. `usb`: it came over the cable, so the password may be told.
void wifi_update_serial_line(const char *line, bool usb);

// ---- Updates, whichever way they come: POST /update, or the USB cable (usb_update.h) ----
// Each says why it stopped as one word (logged as "@failed WHY" too): other-board,
// unsigned, no-room, size, busy, lost, damaged, not-ours, older or flash.

// Checks an update of `total` bytes is for this board (`board`, or any when
// empty), comes with a signature (`sig_hex`, r then s), and fits, and gets the
// spare slot ready for it with "UPDATING" on the screen. NULL when it's ready
// for the pieces; otherwise why not.
const char *wifi_update_begin(const char *board, const char *sig_hex, uint32_t total);

// The next piece, in order: written to the spare slot as it comes, moving the
// bar along and logging "@progress PERCENT".
esp_err_t wifi_update_write(const uint8_t *data, size_t len);

// Once it has all arrived: checks it's signed with the Kybernetics update key,
// is the player, and isn't older than the one running, and starts it next
// time ("@updated VERSION"; restarting is up to the caller). NULL when it
// did; otherwise why not, and the picture is back.
const char *wifi_update_end(void);

// Gives up part way (`why`), and the picture comes back.
void wifi_update_abort(const char *why);
