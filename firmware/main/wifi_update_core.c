// See wifi_update_core.h.
#include "wifi_update_core.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// ---- Letters: 5 x 7 dots, digits, A to Z and a few marks (as near_core.c) ----

static const uint8_t DIGITS[10][7] = {
    {0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E}, {0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E},
    {0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F}, {0x1F, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0E},
    {0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02}, {0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E},
    {0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E}, {0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08},
    {0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E}, {0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C},
};

static const uint8_t LETTERS[26][7] = {
    {0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11}, {0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E},
    {0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E}, {0x1E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1E},
    {0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F}, {0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10},
    {0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F}, {0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11},
    {0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E}, {0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0C},
    {0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11}, {0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F},
    {0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11}, {0x11, 0x11, 0x19, 0x15, 0x13, 0x11, 0x11},
    {0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E}, {0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10},
    {0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D}, {0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11},
    {0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E}, {0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04},
    {0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E}, {0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04},
    {0x11, 0x11, 0x11, 0x15, 0x15, 0x15, 0x0A}, {0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11},
    {0x11, 0x11, 0x11, 0x0A, 0x04, 0x04, 0x04}, {0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F},
};

static const uint8_t DASH[7] = {0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00};
static const uint8_t DOT[7] = {0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C};
static const uint8_t COLON[7] = {0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00};
static const uint8_t PERCENT[7] = {0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03};
static const uint8_t SLASH[7] = {0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10};
static const uint8_t APOSTROPHE[7] = {0x04, 0x04, 0x08, 0x00, 0x00, 0x00, 0x00};
static const uint8_t QUESTION[7] = {0x0E, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04};
static const uint8_t BANG[7] = {0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04};

static const uint8_t *glyph(char c)
{
    if (c >= 'a' && c <= 'z') {
        c = (char)(c - 'a' + 'A');
    }
    if (c >= '0' && c <= '9') {
        return DIGITS[c - '0'];
    }
    if (c >= 'A' && c <= 'Z') {
        return LETTERS[c - 'A'];
    }
    switch (c) {
    case '-':
        return DASH;
    case '.':
        return DOT;
    case ':':
        return COLON;
    case '%':
        return PERCENT;
    case '/':
        return SLASH;
    case '\'':
        return APOSTROPHE;
    case '?':
        return QUESTION;
    case '!':
        return BANG;
    default:
        return NULL;
    }
}

// Letters the font can draw, and spaces; anything else (accents, emoji) is left out.
static bool drawn(char c)
{
    return c == ' ' || glyph(c) != NULL;
}

int wu_text_width(const char *text, int scale)
{
    int n = 0;
    for (; *text; text++) {
        n += drawn(*text);
    }
    return n ? (n * 6 - 1) * scale : 0;
}

int wu_fit_scale(const char *text, int most, int width)
{
    for (int scale = most; scale > 1; scale--) {
        if (wu_text_width(text, scale) <= width) {
            return scale;
        }
    }
    return 1;
}

void wu_text_render(const char *text, int scale, uint16_t colour, uint16_t background, uint16_t *pixels, int width)
{
    int rows = 7 * scale;
    for (int i = 0; i < width * rows; i++) {
        pixels[i] = background;
    }
    int x = (width - wu_text_width(text, scale)) / 2;
    if (x < 0) {
        x = 0;
    }
    for (; *text; text++) {
        if (!drawn(*text)) {
            continue;
        }
        const uint8_t *g = glyph(*text);
        for (int row = 0; g && row < 7; row++) {
            for (int col = 0; col < 5; col++) {
                if (!(g[row] & (0x10 >> col))) {
                    continue;
                }
                for (int dy = 0; dy < scale; dy++) {
                    for (int dx = 0; dx < scale; dx++) {
                        int px = x + col * scale + dx;
                        if (px >= 0 && px < width) {
                            pixels[(row * scale + dy) * width + px] = colour;
                        }
                    }
                }
            }
        }
        x += 6 * scale;
    }
}

// ---- The card a new screen shows ----

static int add(wu_line_t *out, int n, int max, int y, int scale, uint16_t colour, const char *text, int width)
{
    if (n >= max) {
        return n;
    }
    wu_line_t *line = &out[n];
    snprintf(line->text, sizeof(line->text), "%s", text);
    line->y = y;
    line->scale = wu_fit_scale(line->text, scale, width - 8);
    line->colour = colour;
    return n + 1;
}

int wu_join_lines(const char *name, const char *password, int width, int top, wu_line_t *out, int max)
{
    int n = 0;
    n = add(out, n, max, top, 2, WU_GREY, "JOIN WI-FI", width);
    n = add(out, n, max, top + 20, 2, WU_WHITE, name, width);
    n = add(out, n, max, top + 46, 2, WU_GREY, "PASSWORD", width);
    n = add(out, n, max, top + 66, 2, WU_AMBER, password, width);
    n = add(out, n, max, top + WU_JOIN_QR_Y + WU_QR_PIXELS + 8, 2, WU_GREY, "SCAN TO JOIN", width);
    return n;
}

// ---- QR code (after Project Nayuki's QR Code generator, MIT licence) ----

#define QR_DATA_BYTES 55 // version 3-L: 70 codewords in one block, 15 of them error correction
#define QR_ECC_BYTES 15

static uint8_t gf_mul(uint8_t x, uint8_t y)
{
    int z = 0;
    for (int i = 7; i >= 0; i--) {
        z = (z << 1) ^ ((z >> 7) * 0x11D);
        z ^= ((y >> i) & 1) * x;
    }
    return (uint8_t)z;
}

// The Reed-Solomon error correction bytes for `data`.
static void qr_ecc(const uint8_t *data, int n, uint8_t ecc[QR_ECC_BYTES])
{
    uint8_t divisor[QR_ECC_BYTES] = {0};
    divisor[QR_ECC_BYTES - 1] = 1;
    uint8_t root = 1;
    for (int i = 0; i < QR_ECC_BYTES; i++) {
        for (int j = 0; j < QR_ECC_BYTES; j++) {
            divisor[j] = gf_mul(divisor[j], root);
            if (j + 1 < QR_ECC_BYTES) {
                divisor[j] ^= divisor[j + 1];
            }
        }
        root = gf_mul(root, 0x02);
    }
    memset(ecc, 0, QR_ECC_BYTES);
    for (int i = 0; i < n; i++) {
        uint8_t factor = data[i] ^ ecc[0];
        memmove(ecc, ecc + 1, QR_ECC_BYTES - 1);
        ecc[QR_ECC_BYTES - 1] = 0;
        for (int j = 0; j < QR_ECC_BYTES; j++) {
            ecc[j] ^= gf_mul(divisor[j], factor);
        }
    }
}

typedef struct {
    uint8_t dark[WU_QR_SIZE][WU_QR_SIZE];     // [y][x]
    uint8_t function[WU_QR_SIZE][WU_QR_SIZE]; // finder, timing, alignment and format modules
} qr_t;

static void qr_set(qr_t *qr, int x, int y, bool dark)
{
    qr->dark[y][x] = dark;
    qr->function[y][x] = 1;
}

static void qr_format(qr_t *qr, int mask)
{
    int data = (1 << 3) | mask; // error correction L is 01
    int rem = data;
    for (int i = 0; i < 10; i++) {
        rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    }
    int bits = ((data << 10) | rem) ^ 0x5412;
    const int n = WU_QR_SIZE;
    for (int i = 0; i <= 5; i++) {
        qr_set(qr, 8, i, (bits >> i) & 1);
    }
    qr_set(qr, 8, 7, (bits >> 6) & 1);
    qr_set(qr, 8, 8, (bits >> 7) & 1);
    qr_set(qr, 7, 8, (bits >> 8) & 1);
    for (int i = 9; i < 15; i++) {
        qr_set(qr, 14 - i, 8, (bits >> i) & 1);
    }
    for (int i = 0; i < 8; i++) {
        qr_set(qr, n - 1 - i, 8, (bits >> i) & 1);
    }
    for (int i = 8; i < 15; i++) {
        qr_set(qr, 8, n - 15 + i, (bits >> i) & 1);
    }
    qr_set(qr, 8, n - 8, true);
}

static void qr_finder(qr_t *qr, int cx, int cy)
{
    for (int dy = -4; dy <= 4; dy++) {
        for (int dx = -4; dx <= 4; dx++) {
            int x = cx + dx, y = cy + dy;
            int dist = abs(dx) > abs(dy) ? abs(dx) : abs(dy);
            if (x >= 0 && x < WU_QR_SIZE && y >= 0 && y < WU_QR_SIZE) {
                qr_set(qr, x, y, dist != 2 && dist != 4);
            }
        }
    }
}

static bool qr_masked(int mask, int x, int y)
{
    switch (mask) {
    case 0: return (x + y) % 2 == 0;
    case 1: return y % 2 == 0;
    case 2: return x % 3 == 0;
    case 3: return (x + y) % 3 == 0;
    case 4: return (x / 3 + y / 2) % 2 == 0;
    case 5: return x * y % 2 + x * y % 3 == 0;
    case 6: return (x * y % 2 + x * y % 3) % 2 == 0;
    default: return ((x + y) % 2 + x * y % 3) % 2 == 0;
    }
}

static void qr_mask(qr_t *qr, int mask)
{
    for (int y = 0; y < WU_QR_SIZE; y++) {
        for (int x = 0; x < WU_QR_SIZE; x++) {
            if (!qr->function[y][x] && qr_masked(mask, x, y)) {
                qr->dark[y][x] ^= 1;
            }
        }
    }
}

// The finder-like-pattern part of the score: a run history of 7 runs.
static void qr_history_add(int run, int history[7])
{
    if (history[0] == 0) {
        run += WU_QR_SIZE; // the light border before the first run
    }
    memmove(history + 1, history, 6 * sizeof(int));
    history[0] = run;
}

static int qr_history_count(const int h[7])
{
    int n = h[1];
    bool core = n > 0 && h[2] == n && h[3] == n * 3 && h[4] == n && h[5] == n;
    return (core && h[0] >= n * 4 && h[6] >= n) + (core && h[6] >= n * 4 && h[0] >= n);
}

static int qr_history_end(bool dark, int run, int history[7])
{
    if (dark) {
        qr_history_add(run, history);
        run = 0;
    }
    qr_history_add(run + WU_QR_SIZE, history);
    return qr_history_count(history);
}

// How bad a mask looks to a camera, as the QR standard scores it: lower is better.
static long qr_penalty(const qr_t *qr)
{
    const int n = WU_QR_SIZE;
    long score = 0;
    for (int pass = 0; pass < 2; pass++) { // rows, then columns
        for (int a = 0; a < n; a++) {
            bool colour = false;
            int run = 0, history[7] = {0};
            for (int b = 0; b < n; b++) {
                bool dark = pass == 0 ? qr->dark[a][b] : qr->dark[b][a];
                if (dark == colour) {
                    run++;
                    if (run == 5) {
                        score += 3;
                    } else if (run > 5) {
                        score++;
                    }
                } else {
                    qr_history_add(run, history);
                    if (!colour) {
                        score += qr_history_count(history) * 40;
                    }
                    colour = dark;
                    run = 1;
                }
            }
            score += qr_history_end(colour, run, history) * 40;
        }
    }
    int dark = 0;
    for (int y = 0; y < n; y++) {
        for (int x = 0; x < n; x++) {
            dark += qr->dark[y][x];
            if (y + 1 < n && x + 1 < n) {
                uint8_t c = qr->dark[y][x];
                if (c == qr->dark[y][x + 1] && c == qr->dark[y + 1][x] && c == qr->dark[y + 1][x + 1]) {
                    score += 3;
                }
            }
        }
    }
    int total = n * n;
    score += ((abs(dark * 20 - total * 10) + total - 1) / total - 1) * 10;
    return score;
}

int wu_qr(const char *text, int mask, uint8_t modules[WU_QR_SIZE * WU_QR_SIZE])
{
    size_t len = strlen(text);
    if (len > WU_QR_MAX_TEXT || mask < -1 || mask > 7) {
        return -1;
    }
    // The data: byte mode (0100), an 8-bit count, the bytes, up to 4 zero
    // bits, then the pad bytes 0xEC and 0x11 in turn.
    uint8_t code[QR_DATA_BYTES + QR_ECC_BYTES] = {0};
    int bit = 0;
#define PUT(value, count)                                                     \
    for (int i_ = (count) - 1; i_ >= 0; i_--, bit++) {                        \
        code[bit >> 3] |= (uint8_t)((((value) >> i_) & 1) << (7 - (bit & 7))); \
    }
    PUT(0x4, 4);
    PUT((int)len, 8);
    for (size_t i = 0; i < len; i++) {
        PUT((uint8_t)text[i], 8);
    }
#undef PUT
    bit += 4; // the terminator, which always fits here
    int used = (bit + 7) / 8;
    for (int i = used; i < QR_DATA_BYTES; i++) {
        code[i] = (i - used) % 2 == 0 ? 0xEC : 0x11;
    }
    qr_ecc(code, QR_DATA_BYTES, code + QR_DATA_BYTES);

    static qr_t qr; // about 1.7 KB: kept off the stack
    memset(&qr, 0, sizeof(qr));
    const int n = WU_QR_SIZE;
    for (int i = 0; i < n; i++) {
        qr_set(&qr, 6, i, i % 2 == 0);
        qr_set(&qr, i, 6, i % 2 == 0);
    }
    qr_finder(&qr, 3, 3);
    qr_finder(&qr, n - 4, 3);
    qr_finder(&qr, 3, n - 4);
    for (int dy = -2; dy <= 2; dy++) { // version 3's one alignment pattern, at (22, 22)
        for (int dx = -2; dx <= 2; dx++) {
            qr_set(&qr, 22 + dx, 22 + dy, (abs(dx) > abs(dy) ? abs(dx) : abs(dy)) != 1);
        }
    }
    qr_format(&qr, 0); // marks the format modules; drawn for real below

    // The codewords, zigzagging up and down two columns at a time from the right.
    int i = 0, total = (int)sizeof(code) * 8;
    for (int right = n - 1; right >= 1; right -= 2) {
        if (right == 6) {
            right = 5;
        }
        for (int vert = 0; vert < n; vert++) {
            for (int j = 0; j < 2; j++) {
                int x = right - j;
                bool upward = ((right + 1) & 2) == 0;
                int y = upward ? n - 1 - vert : vert;
                if (!qr.function[y][x] && i < total) {
                    qr.dark[y][x] = (code[i >> 3] >> (7 - (i & 7))) & 1;
                    i++;
                }
            }
        }
    }

    if (mask < 0) {
        long best = 0;
        for (int m = 0; m < 8; m++) {
            qr_mask(&qr, m);
            qr_format(&qr, m);
            long score = qr_penalty(&qr);
            if (mask < 0 || score < best) {
                mask = m;
                best = score;
            }
            qr_mask(&qr, m); // undoes it
        }
    }
    qr_mask(&qr, mask);
    qr_format(&qr, mask);
    for (int y = 0; y < n; y++) {
        memcpy(modules + y * n, qr.dark[y], n);
    }
    return mask;
}

bool wu_wifi_qr_text(const char *name, const char *password, char *out, size_t size)
{
    size_t at = 0;
    const char *parts[] = {"WIFI:T:WPA;S:", name, ";P:", password, ";;"};
    for (int p = 0; p < 5; p++) {
        for (const char *c = parts[p]; *c; c++) {
            bool escape = (p == 1 || p == 3) && strchr("\\;,:\"", *c);
            if (at + escape + 1 >= size) {
                return false;
            }
            if (escape) {
                out[at++] = '\\';
            }
            out[at++] = *c;
        }
    }
    out[at] = '\0';
    return true;
}

// ---- Details ----

void wu_password(const uint8_t random[WU_PASSWORD_LEN], char out[WU_PASSWORD_LEN + 1])
{
    for (int i = 0; i < WU_PASSWORD_LEN; i++) {
        out[i] = (char)('0' + random[i] % 10);
    }
    out[WU_PASSWORD_LEN] = '\0';
}

bool wu_version_older(const char *a, const char *b)
{
    for (int part = 0; part < 3; part++) {
        unsigned long x = strtoul(a, (char **)&a, 10), y = strtoul(b, (char **)&b, 10);
        if (x != y) {
            return x < y;
        }
        a += *a == '.';
        b += *b == '.';
    }
    return false;
}

static int nibble(char c)
{
    return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
}

bool wu_hex_bytes(const char *hex, uint8_t *out, size_t n)
{
    if (strlen(hex) != 2 * n) {
        return false;
    }
    for (size_t i = 0; i < n; i++) {
        int hi = nibble(hex[2 * i]), lo = nibble(hex[2 * i + 1]);
        if (hi < 0 || lo < 0) {
            return false;
        }
        out[i] = (uint8_t)(hi << 4 | lo);
    }
    return true;
}

#define SITE "https://kybernetics.vercel.app"
#define PREVIEW_PREFIX "https://kybernetics-"
#define PREVIEW_SUFFIX ".vercel.app"

static bool digits_or_empty_port(const char *rest)
{
    if (*rest == '\0') {
        return true;
    }
    if (*rest++ != ':' || *rest == '\0') {
        return false;
    }
    for (; *rest; rest++) {
        if (!isdigit((unsigned char)*rest)) {
            return false;
        }
    }
    return true;
}

bool wu_private_origin(const char *origin)
{
    if (strncmp(origin, "http://", 7) != 0) {
        return false;
    }
    const char *p = origin + 7;
    int part[4];
    for (int i = 0; i < 4; i++) {
        if (!isdigit((unsigned char)*p)) {
            return false;
        }
        int value = 0, digits = 0;
        while (isdigit((unsigned char)*p)) {
            value = value * 10 + (*p++ - '0');
            if (++digits > 3) {
                return false;
            }
        }
        if (value > 255 || (digits > 1 && p[-digits] == '0')) {
            return false;
        }
        part[i] = value;
        if (i < 3 && *p++ != '.') {
            return false;
        }
    }
    bool private_net = part[0] == 10 || (part[0] == 172 && part[1] >= 16 && part[1] <= 31) ||
                       (part[0] == 192 && part[1] == 168);
    return private_net && digits_or_empty_port(p);
}

bool wu_allowed_origin(const char *origin)
{
    if (strcmp(origin, SITE) == 0) {
        return true;
    }
    size_t len = strlen(origin), pre = strlen(PREVIEW_PREFIX), suf = strlen(PREVIEW_SUFFIX);
    if (len > pre + suf && strncmp(origin, PREVIEW_PREFIX, pre) == 0 &&
        strcmp(origin + len - suf, PREVIEW_SUFFIX) == 0) {
        for (size_t i = pre; i < len - suf; i++) {
            char c = origin[i];
            if (!(islower((unsigned char)c) || isdigit((unsigned char)c) || c == '-')) {
                return false;
            }
        }
        return true;
    }
    if (strncmp(origin, "http://localhost", 16) == 0) {
        return digits_or_empty_port(origin + 16);
    }
    if (strncmp(origin, "http://127.0.0.1", 16) == 0) {
        return digits_or_empty_port(origin + 16);
    }
    return false;
}

void wu_form_decode(char *s)
{
    char *out = s;
    for (; *s; s++) {
        if (*s == '+') {
            *out++ = ' ';
        } else if (*s == '%' && isxdigit((unsigned char)s[1]) && isxdigit((unsigned char)s[2])) {
            char hex[3] = {s[1], s[2], 0};
            *out++ = (char)strtol(hex, NULL, 16);
            s += 2;
        } else {
            *out++ = *s;
        }
    }
    *out = '\0';
}

bool wu_form_value(const char *form, const char *key, char *out, size_t size)
{
    size_t klen = strlen(key);
    const char *p = form;
    while (p && *p) {
        const char *end = strchr(p, '&');
        size_t len = end ? (size_t)(end - p) : strlen(p);
        if (len > klen && strncmp(p, key, klen) == 0 && p[klen] == '=') {
            char raw[256];
            size_t vlen = len - klen - 1;
            if (vlen >= sizeof(raw)) {
                return false;
            }
            memcpy(raw, p + klen + 1, vlen);
            raw[vlen] = '\0';
            wu_form_decode(raw);
            size_t n = strlen(raw);
            if (n >= size) {
                return false;
            }
            memcpy(out, raw, n + 1);
            return true;
        }
        p = end ? end + 1 : NULL;
    }
    return false;
}

bool wu_network_ok(const char *name, const char *password)
{
    size_t n = strlen(name), p = strlen(password);
    return n >= 1 && n <= 32 && (p == 0 || (p >= 8 && p <= 63));
}

// ---- Finding each other on the network ----

#define HELLO_MARK "ESPER1"
#define BATTERY_MARK "ESPER1-BATTERY"

size_t wu_hello(const char *own, const char *board, const char *version, char *out, size_t size)
{
    int n = snprintf(out, size, HELLO_MARK " %s %s %s", own, board, version);
    return n > 0 && (size_t)n < size && (size_t)n < WU_HELLO_MAX ? (size_t)n : 0;
}

size_t wu_battery_hello(const char *own, int percent, bool charging, char *out, size_t size)
{
    if (percent < 0 || percent > 100) {
        return 0;
    }
    int n = snprintf(out, size, BATTERY_MARK " %s %d %s", own, percent, charging ? "charging" : "battery");
    return n > 0 && (size_t)n < size && (size_t)n < WU_HELLO_MAX ? (size_t)n : 0;
}

// "0" to "100", nothing else. -1 if it isn't.
static int percent_word(const char *s)
{
    size_t len = strlen(s);
    if (len < 1 || len > 3 || (len > 1 && s[0] == '0')) {
        return -1;
    }
    for (size_t i = 0; i < len; i++) {
        if (!isdigit((unsigned char)s[i])) {
            return -1;
        }
    }
    int n = atoi(s);
    return n <= 100 ? n : -1;
}

// "ESPER-" and six capital hex digits, as wifi_update.c names its own Wi-Fi.
static bool own_name(const char *s)
{
    if (strncmp(s, "ESPER-", 6) != 0 || strlen(s) != 12) {
        return false;
    }
    for (int i = 6; i < 12; i++) {
        if (!isdigit((unsigned char)s[i]) && !(s[i] >= 'A' && s[i] <= 'F')) {
            return false;
        }
    }
    return true;
}

// A board id or a version: letters, digits, '.', '-', '_' only, so it goes into JSON as it is.
static bool plain_word(const char *s)
{
    if (!*s) {
        return false;
    }
    for (; *s; s++) {
        if (!isalnum((unsigned char)*s) && *s != '.' && *s != '-' && *s != '_') {
            return false;
        }
    }
    return true;
}

// Digits and dots only, as the screen writes the address the hello came from.
static bool address_ok(const char *s)
{
    size_t n = strlen(s);
    if (n < 7 || n > 15) {
        return false;
    }
    for (; *s; s++) {
        if (!isdigit((unsigned char)*s) && *s != '.') {
            return false;
        }
    }
    return true;
}

int wu_hello_heard(wu_peers_t *peers, const char *hello, size_t len, const char *address, const char *self, int64_t now_ms)
{
    char text[WU_HELLO_MAX];
    if (len == 0 || len >= sizeof(text) || !address_ok(address)) {
        return -1;
    }
    memcpy(text, hello, len);
    text[len] = '\0';
    // Exactly four words, one space between each.
    char *word[5];
    int n = 0;
    for (char *p = text; n < 5;) {
        word[n++] = p;
        char *space = strchr(p, ' ');
        if (!space) {
            break;
        }
        *space = '\0';
        p = space + 1;
    }
    if (n != 4 || !own_name(word[1]) || (self && strcmp(word[1], self) == 0)) {
        return -1;
    }
    if (strcmp(word[0], BATTERY_MARK) == 0) {
        int percent = percent_word(word[2]);
        bool charging = strcmp(word[3], "charging") == 0;
        if (percent < 0 || (!charging && strcmp(word[3], "battery") != 0)) {
            return -1;
        }
        for (int i = 0; i < peers->count; i++) {
            wu_peer_t *p = &peers->peer[i];
            if (strcmp(p->own, word[1]) == 0 && strcmp(p->address, address) == 0) {
                p->has_battery = true;
                p->battery = (uint8_t)percent;
                p->charging = charging;
                return 0;
            }
        }
        return -1; // its first hello says where it is
    }
    if (strcmp(word[0], HELLO_MARK) != 0) {
        return -1;
    }
    for (int i = 2; i < 4; i++) {
        if (!plain_word(word[i]) || strlen(word[i]) >= WU_WORD_MAX) {
            return -1;
        }
    }
    wu_peer_t *slot = NULL;
    int found = 0;
    for (int i = 0; i < peers->count; i++) {
        if (strcmp(peers->peer[i].own, word[1]) == 0) {
            slot = &peers->peer[i];
            found = 1;
            break;
        }
    }
    if (!slot && peers->count < WU_PEERS_MAX) {
        slot = &peers->peer[peers->count++];
    }
    if (!slot) {
        slot = &peers->peer[0];
        for (int i = 1; i < peers->count; i++) {
            if (peers->peer[i].heard_ms < slot->heard_ms) {
                slot = &peers->peer[i];
            }
        }
    }
    if (!found) {
        slot->has_battery = false; // until it says
    }
    snprintf(slot->own, sizeof(slot->own), "%s", word[1]);
    snprintf(slot->board, sizeof(slot->board), "%s", word[2]);
    snprintf(slot->version, sizeof(slot->version), "%s", word[3]);
    snprintf(slot->address, sizeof(slot->address), "%s", address);
    slot->heard_ms = now_ms;
    return found ? 0 : 1;
}

void wu_peers_forget_old(wu_peers_t *peers, int64_t now_ms)
{
    int kept = 0;
    for (int i = 0; i < peers->count; i++) {
        if (now_ms - peers->peer[i].heard_ms < WU_PEER_GONE_MS) {
            peers->peer[kept++] = peers->peer[i];
        }
    }
    peers->count = kept;
}

static size_t screen_json(const wu_peer_t *p, int64_t now_ms, char *out, size_t size)
{
    long ago = (long)((now_ms - p->heard_ms) / 1000);
    char battery[40] = "";
    if (p->has_battery) {
        snprintf(battery, sizeof(battery), ",\"battery\":%u,\"charging\":%s", p->battery, p->charging ? "true" : "false");
    }
    int n = snprintf(out, size, "{\"own\":\"%s\",\"address\":\"%s\",\"board\":\"%s\",\"version\":\"%s\",\"heard\":%ld%s}",
                     p->own, p->address, p->board, p->version, ago < 0 ? 0 : ago, battery);
    return n > 0 && (size_t)n < size ? (size_t)n : 0;
}

size_t wu_screens_json(const wu_peers_t *peers, const wu_peer_t *self, int64_t now_ms, char *out, size_t size)
{
    size_t at = 0;
    int n = snprintf(out, size, "{\"screens\":[");
    if (n <= 0 || (size_t)n >= size) {
        return 0;
    }
    at = (size_t)n;
    for (int i = -1; i < peers->count; i++) {
        const wu_peer_t *p = i < 0 ? self : &peers->peer[i];
        if (!p) {
            continue;
        }
        if (out[at - 1] != '[') {
            if (at + 1 >= size) {
                return 0;
            }
            out[at++] = ',';
        }
        size_t m = screen_json(p, now_ms, out + at, size - at);
        if (!m) {
            return 0;
        }
        at += m;
    }
    if (at + 3 > size) {
        return 0;
    }
    memcpy(out + at, "]}", 3);
    return at + 2;
}
