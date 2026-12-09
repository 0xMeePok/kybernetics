// See usb_update_core.h.
#include "usb_update_core.h"

#include <stdlib.h>
#include <string.h>
#include "media_format.h" // media_crc32

void uu_reset(uu_parser_t *p)
{
    p->len = 0;
}

bool uu_partial(const uu_parser_t *p)
{
    return p->len > 0;
}

static uint16_t u16_at(const uint8_t *b)
{
    return (uint16_t)(b[0] | (b[1] << 8));
}

static uint32_t u32_at(const uint8_t *b)
{
    return (uint32_t)b[0] | ((uint32_t)b[1] << 8) | ((uint32_t)b[2] << 16) | ((uint32_t)b[3] << 24);
}

uu_result_t uu_feed(uu_parser_t *p, const uint8_t *data, size_t n, size_t *used, uint16_t *seq,
                    const uint8_t **out, uint16_t *len)
{
    size_t at = 0;
    while (at < n) {
        uint8_t byte = data[at++];
        if (p->len == 0 && byte != UU_MAGIC) {
            continue; // not a frame's start
        }
        p->buf[p->len++] = byte;
        if (p->len == UU_HEAD) {
            uint16_t size = u16_at(p->buf + 3);
            if (size == 0 || size > UU_CHUNK_MAX) {
                p->len = 0;
                *used = at;
                return UU_BAD;
            }
        }
        if (p->len < UU_HEAD) {
            continue;
        }
        uint16_t size = u16_at(p->buf + 3);
        if (p->len < (size_t)UU_HEAD + size + 4) {
            continue;
        }
        // A whole frame.
        p->len = 0;
        *used = at;
        uint32_t crc = media_crc32(0, p->buf + 1, UU_HEAD - 1 + size);
        if (crc != u32_at(p->buf + UU_HEAD + size)) {
            return UU_BAD;
        }
        *seq = u16_at(p->buf + 1);
        *out = p->buf + UU_HEAD;
        *len = size;
        return UU_FRAME;
    }
    *used = at;
    return UU_MORE;
}

size_t uu_frame(uint16_t seq, const uint8_t *data, uint16_t len, uint8_t *out)
{
    if (len == 0 || len > UU_CHUNK_MAX) {
        return 0;
    }
    out[0] = UU_MAGIC;
    out[1] = (uint8_t)seq;
    out[2] = (uint8_t)(seq >> 8);
    out[3] = (uint8_t)len;
    out[4] = (uint8_t)(len >> 8);
    memcpy(out + UU_HEAD, data, len);
    uint32_t crc = media_crc32(0, out + 1, UU_HEAD - 1 + len);
    for (int i = 0; i < 4; i++) {
        out[UU_HEAD + len + i] = (uint8_t)(crc >> (8 * i));
    }
    return UU_HEAD + len + 4;
}

// Copies the next word of `*text` (up to a space or the end) into `out`, and moves past it and
// the spaces after. False if there's none or it doesn't fit.
static bool next_word(const char **text, char *out, size_t size)
{
    const char *start = *text;
    size_t n = 0;
    while (start[n] && start[n] != ' ') {
        n++;
    }
    if (n == 0 || n >= size) {
        return false;
    }
    memcpy(out, start, n);
    out[n] = '\0';
    *text = start + n;
    while (**text == ' ') {
        (*text)++;
    }
    return true;
}

bool uu_parse_command(const char *line, char board[UU_BOARD_MAX], uint32_t *size, char sig[UU_SIG_HEX + 1])
{
    if (strncmp(line, "update ", 7) != 0) {
        return false;
    }
    const char *rest = line + 7;
    while (*rest == ' ') {
        rest++;
    }
    char number[12];
    if (!next_word(&rest, board, UU_BOARD_MAX) || !next_word(&rest, number, sizeof(number)) ||
        !next_word(&rest, sig, UU_SIG_HEX + 1) || *rest) {
        return false;
    }
    for (const char *c = board; *c; c++) {
        if (!((*c >= 'a' && *c <= 'z') || (*c >= '0' && *c <= '9') || *c == '-')) {
            return false;
        }
    }
    char *end = NULL;
    unsigned long value = strtoul(number, &end, 10);
    if (*end || number[0] < '0' || number[0] > '9' || value == 0 || value > 0xFFFFFFFFul) {
        return false;
    }
    *size = (uint32_t)value;
    if (strlen(sig) != UU_SIG_HEX) {
        return false;
    }
    for (const char *c = sig; *c; c++) {
        if (!((*c >= '0' && *c <= '9') || (*c >= 'a' && *c <= 'f') || (*c >= 'A' && *c <= 'F'))) {
            return false;
        }
    }
    return true;
}

uu_step_t uu_step(uint16_t expected, uint16_t seq)
{
    if (seq == expected) {
        return UU_WRITE;
    }
    if (expected != 0 && seq == (uint16_t)(expected - 1)) {
        return UU_REPEAT;
    }
    return UU_WRONG;
}
