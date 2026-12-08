// Runs the radio link's core (link_core.c) on a computer for the website's
// tests, which check it against Node's own SHA-256 and HMAC. One job per run:
//
//   link_host sha256 HEX
//   link_host hmac KEY_HEX MESSAGE_HEX
//   link_host derive SECRET_HEX A_MAC B_MAC A_PUB_HEX B_PUB_HEX
//   link_host sign KEY_HEX FROM_MAC TO_MAC TYPE SEQ NONCE PAYLOAD_HEX
//   link_host verify KEY_HEX FROM_MAC TO_MAC FRAME_HEX
//   link_host text SIZE TEXT
//   link_host mac TEXT
//
// Prints the answer on one line: hex, or words.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "link_core.h"

static uint8_t s_buf[4][4096];

static size_t from_hex(const char *hex, uint8_t *out)
{
    size_t n = strlen(hex) / 2;
    for (size_t i = 0; i < n; i++) {
        unsigned v;
        sscanf(hex + 2 * i, "%2x", &v);
        out[i] = (uint8_t)v;
    }
    return n;
}

static void print_hex(const uint8_t *p, size_t n)
{
    for (size_t i = 0; i < n; i++) {
        printf("%02x", p[i]);
    }
    printf("\n");
}

static void mac(const char *text, uint8_t out[LINK_MAC_LEN])
{
    if (!link_mac_parse(text, out)) {
        fprintf(stderr, "bad MAC %s\n", text);
        exit(2);
    }
}

int main(int argc, char **argv)
{
    if (argc < 2) {
        return 2;
    }
    const char *job = argv[1];
    uint8_t out[32];
    if (strcmp(job, "sha256") == 0 && argc == 3) {
        size_t n = from_hex(argv[2], s_buf[0]);
        link_sha256(s_buf[0], n, out);
        print_hex(out, 32);
    } else if (strcmp(job, "hmac") == 0 && argc == 4) {
        size_t k = from_hex(argv[2], s_buf[0]);
        size_t n = from_hex(argv[3], s_buf[1]);
        link_hmac_t m;
        link_hmac_init(&m, s_buf[0], k);
        link_hmac_update(&m, s_buf[1], n);
        link_hmac_final(&m, out);
        print_hex(out, 32);
    } else if (strcmp(job, "derive") == 0 && argc == 7) {
        uint8_t a[LINK_MAC_LEN], b[LINK_MAC_LEN];
        from_hex(argv[2], s_buf[0]);
        mac(argv[3], a);
        mac(argv[4], b);
        from_hex(argv[5], s_buf[1]);
        from_hex(argv[6], s_buf[2]);
        link_derive_key(s_buf[0], a, b, s_buf[1], s_buf[2], out);
        print_hex(out, 32);
    } else if (strcmp(job, "sign") == 0 && argc == 9) {
        uint8_t from[LINK_MAC_LEN], to[LINK_MAC_LEN];
        from_hex(argv[2], s_buf[0]);
        mac(argv[3], from);
        mac(argv[4], to);
        size_t n = from_hex(argv[8], s_buf[1]);
        size_t len = link_frame_build(s_buf[2], (uint8_t)atoi(argv[5]), (uint32_t)strtoul(argv[6], NULL, 10),
                                      (uint32_t)strtoul(argv[7], NULL, 10), s_buf[1], n);
        if (!len) {
            printf("too long\n");
            return 0;
        }
        len = link_sign(s_buf[0], from, to, s_buf[2], len);
        print_hex(s_buf[2], len);
    } else if (strcmp(job, "verify") == 0 && argc == 6) {
        uint8_t from[LINK_MAC_LEN], to[LINK_MAC_LEN];
        from_hex(argv[2], s_buf[0]);
        mac(argv[3], from);
        mac(argv[4], to);
        size_t len = from_hex(argv[5], s_buf[1]);
        link_frame_t f;
        if (!link_frame_parse(s_buf[1], len, &f)) {
            printf("not a frame\n");
        } else if (f.type != LINK_PAIR && f.type != LINK_PRESENCE && !link_verify(s_buf[0], from, to, s_buf[1], len)) {
            printf("bad tag\n");
        } else {
            printf("ok %u %u %u ", f.type, (unsigned)f.seq, (unsigned)f.nonce);
            print_hex(f.payload, f.payload_len);
        }
    } else if (strcmp(job, "text") == 0 && argc == 4) {
        size_t size = (size_t)atoi(argv[2]);
        char back[256];
        link_put_text(s_buf[0], size, argv[3]);
        link_get_text(s_buf[0], size, back);
        printf("%s\n", back);
    } else if (strcmp(job, "mac") == 0 && argc == 3) {
        uint8_t m[LINK_MAC_LEN];
        if (!link_mac_parse(argv[2], m)) {
            printf("bad\n");
            return 0;
        }
        char text[18], name[LINK_NAME_LEN];
        link_mac_text(m, text);
        link_default_name(m, name);
        printf("%s %s\n", text, name);
    } else {
        fprintf(stderr, "unknown job\n");
        return 2;
    }
    return 0;
}
