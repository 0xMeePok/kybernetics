// The screen's Wi-Fi (wifi_update.c), the parts with no ESP-IDF calls, so they
// can be tested on a computer (firmware/test/wifi_update_host.c): which sites
// may call the screen, reading the details a form or the website sends, the
// password for the screen's own Wi-Fi, the card a new screen shows, and the
// version check on updates.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// Joining the Wi-Fi network saved for Boards (every screen on one network).
typedef enum {
    WU_NET_NONE,    // none saved: only the screen's own Wi-Fi
    WU_NET_JOINING, // trying
    WU_NET_JOINED,  // on it, at `address`
    WU_NET_FAILED,  // turned away: the problem says why; tries again later
    WU_NET_PAUSED,  // a phone is on the screen's own Wi-Fi, so it doesn't hunt for the network now
} wu_net_t;

// Why a network turned the screen away.
typedef enum {
    WU_PROBLEM_NONE,
    WU_PROBLEM_PASSWORD,  // wrong password
    WU_PROBLEM_NOT_FOUND, // not there: off, too far, or 5 GHz only
    WU_PROBLEM_NO_ANSWER, // there, but it didn't let the screen on
} wu_problem_t;

#define WU_LINE_MAX 24 // characters in one line of the card, with the NUL

typedef struct {
    char text[WU_LINE_MAX];
    int y;     // top, in pixels
    int scale; // each dot of the 5 x 7 letters is this many pixels square
    uint16_t colour;
} wu_line_t;

#define WU_WHITE 0xFFFF
#define WU_GREY 0x8410
#define WU_AMBER 0xFD20
#define WU_BLACK 0x0000

// Where the bar goes while an update or a picture arrives, on a screen `width` wide.
#define WU_BAR_Y 214
#define WU_BAR_H 12
#define WU_BAR_X 16

// The card a new screen shows before anything is sent to it: its own Wi-Fi
// and password, a QR code a phone's camera joins it with, and "SCAN TO JOIN".
// Fills `out` with up to `max` lines for a screen `width` pixels wide, from
// `top` down, and returns how many. The QR code goes between the password and
// "SCAN TO JOIN": WU_JOIN_QR_Y below `top`, WU_QR_PIXELS square with its
// light border, centred. The whole card is WU_JOIN_HEIGHT tall.
int wu_join_lines(const char *name, const char *password, int width, int top, wu_line_t *out, int max);

// ---- QR code ----
// Version 3 (29 x 29 modules), error correction L, one byte-mode segment:
// enough for up to WU_QR_MAX_TEXT bytes, such as the Wi-Fi details below.
#define WU_QR_SIZE 29
#define WU_QR_MAX_TEXT 53
#define WU_QR_SCALE 4 // pixels a module on the screen
#define WU_QR_QUIET 4 // light modules round it, as phones' cameras expect
#define WU_QR_PIXELS ((WU_QR_SIZE + 2 * WU_QR_QUIET) * WU_QR_SCALE) // 148
#define WU_JOIN_QR_Y 90
#define WU_JOIN_HEIGHT (WU_JOIN_QR_Y + WU_QR_PIXELS + 30)

// Makes the QR code for `text` into `modules` (row by row, 1 = dark), with
// mask `mask` (0 to 7), or the one the QR standard scores best when -1.
// Returns the mask used, or -1 if `text` is too long.
int wu_qr(const char *text, int mask, uint8_t modules[WU_QR_SIZE * WU_QR_SIZE]);

// What a phone's camera reads to join a Wi-Fi network:
// "WIFI:T:WPA;S:NAME;P:PASSWORD;;", with \ ; , : and " escaped. False if it
// doesn't fit `size`.
bool wu_wifi_qr_text(const char *name, const char *password, char *out, size_t size);

// How wide `text` is drawn at `scale`, in pixels (letters the font lacks are left out).
int wu_text_width(const char *text, int scale);

// Draws `text` at `scale` into `pixels`, `width` x 7*scale RGB565, centred,
// over `background`.
void wu_text_render(const char *text, int scale, uint16_t colour, uint16_t background, uint16_t *pixels, int width);

// The biggest scale, from `most` down to 1, at which `text` fits `width`.
int wu_fit_scale(const char *text, int most, int width);

#define WU_PASSWORD_LEN 12

// The password for the screen's own Wi-Fi: WU_PASSWORD_LEN digits, easy to
// type on a phone, from WU_PASSWORD_LEN random bytes. Made once and kept.
void wu_password(const uint8_t random[WU_PASSWORD_LEN], char out[WU_PASSWORD_LEN + 1]);

// True when version `a` ("1.24.0") is older than `b`. Missing parts count as 0.
bool wu_version_older(const char *a, const char *b);

// Reads exactly `n` bytes written as 2*n hex digits. False otherwise.
bool wu_hex_bytes(const char *hex, uint8_t *out, size_t n);

// True for the website's own addresses: the live site, its previews, and
// localhost while developing. Keep in step with allowed() in update.html.
bool wu_allowed_origin(const char *origin);

// True for another screen's page on the same network: "http://" and a
// private IPv4 address (10.x, 172.16-31.x, 192.168.x), with an optional port.
// Screens answer those, so one screen's page reaches all of them (Boards).
// Keep in step with peer() in update.html.
bool wu_private_origin(const char *origin);

// Decodes a form value in place: "+" is a space and "%41" is "A".
void wu_form_decode(char *s);

// Finds `key` in "a=1&b=2" (a form body or a command's words) and copies its
// decoded value into `out`. False if it isn't there or doesn't fit.
bool wu_form_value(const char *form, const char *key, char *out, size_t size);

// A network's name and password, as Wi-Fi allows them: a name of 1 to 32
// bytes, and no password or one of 8 to 63 characters.
bool wu_network_ok(const char *name, const char *password);
