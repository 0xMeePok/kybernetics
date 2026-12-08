// See link_core.h.
#include "link_core.h"

#include <ctype.h>
#include <stdio.h>
#include <string.h>

// ---- SHA-256 (FIPS 180-4) ----

static const uint32_t K[64] = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
};

static uint32_t ror(uint32_t x, int n)
{
    return (x >> n) | (x << (32 - n));
}

static void compress(uint32_t h[8], const uint8_t block[64])
{
    uint32_t w[64];
    for (int i = 0; i < 16; i++) {
        w[i] = (uint32_t)block[i * 4] << 24 | (uint32_t)block[i * 4 + 1] << 16 |
               (uint32_t)block[i * 4 + 2] << 8 | block[i * 4 + 3];
    }
    for (int i = 16; i < 64; i++) {
        uint32_t s0 = ror(w[i - 15], 7) ^ ror(w[i - 15], 18) ^ (w[i - 15] >> 3);
        uint32_t s1 = ror(w[i - 2], 17) ^ ror(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7];
    for (int i = 0; i < 64; i++) {
        uint32_t t1 = k + (ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i];
        uint32_t t2 = (ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
        k = g;
        g = f;
        f = e;
        e = d + t1;
        d = c;
        c = b;
        b = a;
        a = t1 + t2;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += k;
}

void link_sha256_init(link_sha256_t *s)
{
    static const uint32_t start[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                                      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
    memcpy(s->h, start, sizeof(start));
    s->bytes = 0;
    s->used = 0;
}

void link_sha256_update(link_sha256_t *s, const void *data, size_t len)
{
    const uint8_t *p = data;
    s->bytes += len;
    while (len) {
        size_t n = 64 - s->used;
        if (n > len) {
            n = len;
        }
        memcpy(s->block + s->used, p, n);
        s->used += n;
        p += n;
        len -= n;
        if (s->used == 64) {
            compress(s->h, s->block);
            s->used = 0;
        }
    }
}

void link_sha256_final(link_sha256_t *s, uint8_t out[32])
{
    uint64_t bits = s->bytes * 8;
    uint8_t pad = 0x80;
    link_sha256_update(s, &pad, 1);
    pad = 0;
    while (s->used != 56) {
        link_sha256_update(s, &pad, 1);
    }
    uint8_t length[8];
    for (int i = 0; i < 8; i++) {
        length[i] = (uint8_t)(bits >> (56 - 8 * i));
    }
    link_sha256_update(s, length, 8);
    for (int i = 0; i < 8; i++) {
        out[i * 4] = (uint8_t)(s->h[i] >> 24);
        out[i * 4 + 1] = (uint8_t)(s->h[i] >> 16);
        out[i * 4 + 2] = (uint8_t)(s->h[i] >> 8);
        out[i * 4 + 3] = (uint8_t)s->h[i];
    }
}

void link_sha256(const void *data, size_t len, uint8_t out[32])
{
    link_sha256_t s;
    link_sha256_init(&s);
    link_sha256_update(&s, data, len);
    link_sha256_final(&s, out);
}

// ---- HMAC-SHA256 (RFC 2104) ----

void link_hmac_init(link_hmac_t *m, const uint8_t *key, size_t key_len)
{
    uint8_t block[64] = {0};
    if (key_len > 64) {
        link_sha256(key, key_len, block);
    } else {
        memcpy(block, key, key_len);
    }
    uint8_t inner_key[64];
    for (int i = 0; i < 64; i++) {
        inner_key[i] = block[i] ^ 0x36;
        m->outer_key[i] = block[i] ^ 0x5c;
    }
    link_sha256_init(&m->inner);
    link_sha256_update(&m->inner, inner_key, 64);
}

void link_hmac_update(link_hmac_t *m, const void *data, size_t len)
{
    link_sha256_update(&m->inner, data, len);
}

void link_hmac_final(link_hmac_t *m, uint8_t out[32])
{
    uint8_t inner[32];
    link_sha256_final(&m->inner, inner);
    link_sha256_t outer;
    link_sha256_init(&outer);
    link_sha256_update(&outer, m->outer_key, 64);
    link_sha256_update(&outer, inner, 32);
    link_sha256_final(&outer, out);
}

// ---- Keys and frames ----

static void link_put_u32(uint8_t *p, uint32_t v)
{
    for (int i = 0; i < 4; i++) {
        p[i] = (uint8_t)(v >> (8 * i));
    }
}

static uint32_t link_get_u32(const uint8_t *p)
{
    return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

void link_derive_key(const uint8_t secret[32], const uint8_t a_mac[LINK_MAC_LEN],
                     const uint8_t b_mac[LINK_MAC_LEN], const uint8_t a_pub[LINK_PUB_LEN],
                     const uint8_t b_pub[LINK_PUB_LEN], uint8_t key[LINK_KEY_LEN])
{
    static const char LABEL[] = "esper-link 1";
    link_sha256_t s;
    link_sha256_init(&s);
    link_sha256_update(&s, LABEL, sizeof(LABEL) - 1);
    link_sha256_update(&s, secret, 32);
    link_sha256_update(&s, a_mac, LINK_MAC_LEN);
    link_sha256_update(&s, b_mac, LINK_MAC_LEN);
    link_sha256_update(&s, a_pub, LINK_PUB_LEN);
    link_sha256_update(&s, b_pub, LINK_PUB_LEN);
    link_sha256_final(&s, key);
}

size_t link_frame_build(uint8_t *out, uint8_t type, uint32_t seq, uint32_t nonce, const void *payload,
                        size_t payload_len)
{
    if (payload_len > LINK_PAYLOAD_MAX) {
        return 0;
    }
    out[0] = 'E';
    out[1] = 'L';
    out[2] = LINK_VERSION;
    out[3] = type;
    link_put_u32(out + 4, seq);
    link_put_u32(out + 8, nonce);
    if (payload_len) {
        memcpy(out + LINK_HEADER_LEN, payload, payload_len);
    }
    return LINK_HEADER_LEN + payload_len;
}

void link_tag(const uint8_t key[LINK_KEY_LEN], const uint8_t from[LINK_MAC_LEN], const uint8_t to[LINK_MAC_LEN],
              const uint8_t *frame, size_t len, uint8_t tag[LINK_TAG_LEN])
{
    uint8_t full[32];
    link_hmac_t m;
    link_hmac_init(&m, key, LINK_KEY_LEN);
    link_hmac_update(&m, from, LINK_MAC_LEN);
    link_hmac_update(&m, to, LINK_MAC_LEN);
    link_hmac_update(&m, frame, len);
    link_hmac_final(&m, full);
    memcpy(tag, full, LINK_TAG_LEN);
}

bool link_tag_equal(const uint8_t a[LINK_TAG_LEN], const uint8_t b[LINK_TAG_LEN])
{
    // Every byte, so how long the check takes says nothing about the tag.
    uint8_t diff = 0;
    for (int i = 0; i < LINK_TAG_LEN; i++) {
        diff |= a[i] ^ b[i];
    }
    return diff == 0;
}

size_t link_sign(const uint8_t key[LINK_KEY_LEN], const uint8_t from[LINK_MAC_LEN],
                 const uint8_t to[LINK_MAC_LEN], uint8_t *frame, size_t len)
{
    link_tag(key, from, to, frame, len, frame + len);
    return len + LINK_TAG_LEN;
}

// Offers go to anyone, and a presence frame carries a tag for each board it's for.
static bool signed_type(uint8_t type)
{
    return type != LINK_PAIR && type != LINK_PRESENCE;
}

bool link_frame_parse(const uint8_t *frame, size_t len, link_frame_t *out)
{
    if (len < LINK_HEADER_LEN || len > LINK_FRAME_MAX || frame[0] != 'E' || frame[1] != 'L' ||
        frame[2] != LINK_VERSION || frame[3] < LINK_PAIR || frame[3] > LINK_PRESENCE) {
        return false;
    }
    size_t tag = signed_type(frame[3]) ? LINK_TAG_LEN : 0;
    if (len < LINK_HEADER_LEN + tag) {
        return false;
    }
    out->type = frame[3];
    out->seq = link_get_u32(frame + 4);
    out->nonce = link_get_u32(frame + 8);
    out->payload = frame + LINK_HEADER_LEN;
    out->payload_len = len - LINK_HEADER_LEN - tag;
    return true;
}

bool link_verify(const uint8_t key[LINK_KEY_LEN], const uint8_t from[LINK_MAC_LEN],
                 const uint8_t to[LINK_MAC_LEN], const uint8_t *frame, size_t len)
{
    if (len < LINK_HEADER_LEN + LINK_TAG_LEN) {
        return false;
    }
    uint8_t tag[LINK_TAG_LEN];
    link_tag(key, from, to, frame, len - LINK_TAG_LEN, tag);
    return link_tag_equal(tag, frame + len - LINK_TAG_LEN);
}

// ---- Small helpers ----

void link_put_text(uint8_t *field, size_t size, const char *text)
{
    memset(field, 0, size);
    size_t n = strlen(text);
    if (n > size - 1) {
        n = size - 1;
        // Back off to the start of a character rather than keep half of one.
        while (n > 0 && ((uint8_t)text[n] & 0xC0) == 0x80) {
            n--;
        }
    }
    memcpy(field, text, n);
}

void link_get_text(const uint8_t *field, size_t size, char *out)
{
    size_t n = 0;
    while (n < size && field[n]) {
        out[n] = (char)field[n];
        n++;
    }
    out[n] = '\0';
}

void link_mac_text(const uint8_t mac[LINK_MAC_LEN], char out[18])
{
    snprintf(out, 18, "%02x:%02x:%02x:%02x:%02x:%02x", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
}

static int hex_digit(char c)
{
    if (c >= '0' && c <= '9') {
        return c - '0';
    }
    c = (char)tolower((unsigned char)c);
    return c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;
}

bool link_mac_parse(const char *text, uint8_t mac[LINK_MAC_LEN])
{
    for (int i = 0; i < LINK_MAC_LEN; i++) {
        int hi = hex_digit(text[0]), lo = hi < 0 ? -1 : hex_digit(text[1]);
        if (hi < 0 || lo < 0) {
            return false;
        }
        mac[i] = (uint8_t)(hi << 4 | lo);
        text += 2;
        if (i < LINK_MAC_LEN - 1) {
            if (*text != ':') {
                return false;
            }
            text++;
        }
    }
    return *text == '\0' || *text == ' ';
}

void link_default_name(const uint8_t mac[LINK_MAC_LEN], char out[LINK_NAME_LEN])
{
    snprintf(out, LINK_NAME_LEN, "ESPER-%02X%02X", mac[4], mac[5]);
}
