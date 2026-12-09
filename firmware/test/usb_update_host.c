// Runs the screen's side of updates over USB (usb_update_core.c) on a computer
// for the website's tests (src/flash/usbUpdate.test.tsx). Reads one ask per
// line from stdin and answers each:
//
//   feed PIECE|HEX     -> the bytes fed to one parser PIECE at a time: for each
//                         frame "frame SEQ LEN CRC" (CRC-32 of its data, hex)
//                         or "bad", then "partial 0|1" (part of one waiting)
//   frame SEQ|HEX      -> the frame round these bytes, in hex
//   command LINE       -> "BOARD SIZE" if LINE is an update command, else "-"
//   step EXPECTED|SEQ  -> write, repeat or wrong
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "media_format.h"
#include "usb_update_core.h"

static char s_line[1 << 20];
static uint8_t s_bytes[1 << 19];
static uu_parser_t s_parser;

static size_t from_hex(const char *hex, uint8_t *out)
{
    size_t n = 0;
    while (hex[0] && hex[1]) {
        unsigned value = 0;
        sscanf(hex, "%2x", &value);
        out[n++] = (uint8_t)value;
        hex += 2;
    }
    return n;
}

static void feed(char *rest)
{
    char *bar = strchr(rest, '|');
    if (!bar) {
        return;
    }
    *bar = '\0';
    size_t piece = (size_t)strtoul(rest, NULL, 10);
    size_t n = from_hex(bar + 1, s_bytes);
    uu_reset(&s_parser);
    for (size_t at = 0; at < n;) {
        size_t end = at + piece < n ? at + piece : n;
        while (at < end) {
            size_t used = 0;
            uint16_t seq = 0, len = 0;
            const uint8_t *data = NULL;
            uu_result_t r = uu_feed(&s_parser, s_bytes + at, end - at, &used, &seq, &data, &len);
            at += used;
            if (r == UU_FRAME) {
                printf("frame %u %u %lx\n", seq, len, (unsigned long)media_crc32(0, data, len));
            } else if (r == UU_BAD) {
                printf("bad\n");
            }
        }
    }
    printf("partial %d\n", uu_partial(&s_parser) ? 1 : 0);
}

static void frame(char *rest)
{
    char *bar = strchr(rest, '|');
    if (!bar) {
        return;
    }
    *bar = '\0';
    uint16_t seq = (uint16_t)strtoul(rest, NULL, 10);
    size_t n = from_hex(bar + 1, s_bytes);
    static uint8_t out[UU_FRAME_MAX];
    size_t len = uu_frame(seq, s_bytes, (uint16_t)n, out);
    for (size_t i = 0; i < len; i++) {
        printf("%02x", out[i]);
    }
    printf("\n");
}

int main(void)
{
    while (fgets(s_line, sizeof(s_line), stdin)) {
        s_line[strcspn(s_line, "\r\n")] = '\0';
        if (strncmp(s_line, "feed ", 5) == 0) {
            feed(s_line + 5);
        } else if (strncmp(s_line, "frame ", 6) == 0) {
            frame(s_line + 6);
        } else if (strncmp(s_line, "command ", 8) == 0) {
            char board[UU_BOARD_MAX], sig[UU_SIG_HEX + 1];
            uint32_t size = 0;
            if (uu_parse_command(s_line + 8, board, &size, sig)) {
                printf("%s %lu\n", board, (unsigned long)size);
            } else {
                printf("-\n");
            }
        } else if (strncmp(s_line, "step ", 5) == 0) {
            unsigned expected = 0, seq = 0;
            sscanf(s_line + 5, "%u|%u", &expected, &seq);
            uu_step_t step = uu_step((uint16_t)expected, (uint16_t)seq);
            printf("%s\n", step == UU_WRITE ? "write" : step == UU_REPEAT ? "repeat" : "wrong");
        }
        fflush(stdout);
    }
    return 0;
}
