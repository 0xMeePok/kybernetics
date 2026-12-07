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
    return n;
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
