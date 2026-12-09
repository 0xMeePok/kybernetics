// Updates over the USB cable (usb_update.c), the parts with no ESP-IDF calls,
// so they can be tested on a computer (firmware/test/usb_update_host.c) against
// what the website sends (src/flash/usbUpdate.ts).
//
// For boards whose USB chip can restart the ESP32 but not hold BOOT down, so
// the website's flasher (esptool-js) can't reach the ROM's install mode. The
// running player takes the update itself instead, checked and written just as
// one over Wi-Fi (wifi_update.h).
//
//   website: "update BOARD SIZE SIG\n"   SIZE bytes of player, SIG its signature in hex (r then s)
//   screen:  "update: @ready CHUNK"      or "@failed WHY", and nothing more
//   website: a frame of at most CHUNK bytes, then waits for:
//   screen:  "update: @ack SEQ"          written; send the next
//            "update: @nak SEQ"          damaged or out of step: send SEQ (again)
//   ... until all SIZE bytes are acked, then:
//   screen:  "wifi: @updated VERSION" and it restarts on it, or "wifi: @failed WHY"
//
// One frame at a time, each answered before the next: the screen can't take
// bytes while it writes to its flash, and that way none come then. A frame:
//
//   0xA5                magic: where a frame starts
//   seq     u16 LE      0, 1, 2 ... (wraps)
//   len     u16 LE      1 to UU_CHUNK_MAX bytes of the player
//   data    len bytes
//   crc     u32 LE      CRC-32 (as in zlib) of seq, len and data
//
// A frame cut short (nothing more for UU_GAP_MS) is dropped; the website sends
// it again after UU_RESEND_MS without an answer.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define UU_MAGIC 0xA5
#define UU_CHUNK_MAX 4096
#define UU_HEAD 5 // magic, seq, len
#define UU_FRAME_MAX (UU_HEAD + UU_CHUNK_MAX + 4)
#define UU_GAP_MS 250      // a frame cut short is dropped after this long with nothing more
#define UU_GIVE_UP_MS 10000 // nothing at all for this long: the update is given up
#define UU_BOARD_MAX 24
#define UU_SIG_HEX 128

typedef struct {
    uint8_t buf[UU_FRAME_MAX];
    size_t len; // bytes of the frame so far
} uu_parser_t;

typedef enum {
    UU_MORE,  // all taken; the frame isn't complete yet
    UU_FRAME, // a whole frame, checked: `seq`, `data` (in the parser) and `len`
    UU_BAD,   // a damaged frame, dropped
} uu_result_t;

void uu_reset(uu_parser_t *p);

// True while part of a frame is waiting for the rest.
bool uu_partial(const uu_parser_t *p);

// Takes bytes from `data` (`n` of them) until a frame is complete or damaged;
// `*used` says how many it took, so call again with the rest. Bytes that
// aren't part of a frame, before its magic, are skipped.
uu_result_t uu_feed(uu_parser_t *p, const uint8_t *data, size_t n, size_t *used, uint16_t *seq,
                    const uint8_t **out, uint16_t *len);

// Writes frame `seq` round `data` into `out` (UU_HEAD + len + 4 bytes), as the
// website does. Returns its length, or 0 if `len` isn't 1 to UU_CHUNK_MAX.
size_t uu_frame(uint16_t seq, const uint8_t *data, uint16_t len, uint8_t *out);

// Reads "update BOARD SIZE SIG". False if it isn't one, or a part is missing or
// the wrong shape.
bool uu_parse_command(const char *line, char board[UU_BOARD_MAX], uint32_t *size, char sig[UU_SIG_HEX + 1]);

// What to do with a whole frame numbered `seq` when `expected` is next.
typedef enum {
    UU_WRITE,  // the next one: write it
    UU_REPEAT, // the one before, sent again because its ack was lost: ack it again, don't write it
    UU_WRONG,  // out of step: ask for `expected`
} uu_step_t;

uu_step_t uu_step(uint16_t expected, uint16_t seq);
