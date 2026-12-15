// Runs the screen's Wi-Fi core (wifi_update_core.c) on a computer for the
// website's tests. Reads one ask per line from stdin and answers each on one
// line (a card answers with one line per line of the card, then "end"):
//
//   join W|NAME|PASSWORD  -> "Y SCALE COLOUR TEXT" for each line of a new
//                            screen's card, then "end" (COLOUR in hex)
//   origin ORIGIN         -> 1 if the site may call the screen, else 0
//   peer ORIGIN           -> 1 if another screen's page may call it, else 0
//   form FORM|KEY         -> the decoded value, or "-" if it isn't there
//   password HEX          -> the password made from these random bytes (hex)
//   network NAME|PASSWORD -> 1 if Wi-Fi allows them, else 0
//   older A|B             -> 1 if version A is older than B, else 0
//   hex HEX|N             -> the N bytes read back as hex, or "-"
//   fit TEXT|MOST|WIDTH   -> the scale it's drawn at
//   render TEXT|SCALE|W   -> "LIT LEFT RIGHT": dots drawn, and the first and
//                            last columns with any
//   qr MASK|TEXT          -> "MASK ROWS": the mask used (-1: too long) and the
//                            QR code's rows of 0 and 1, joined by "/"
//   wifiqr NAME|PASSWORD  -> what a phone's camera reads to join, or "-"
//   hello OWN|BOARD|VER   -> the hello a screen broadcasts, or "-"
//   battery OWN|PERCENT|CHARGING -> its battery hello (CHARGING 0 or 1), or "-"
//   heard MS|ADDRESS|TEXT -> 1 new, 0 known, -1 ignored: a hello heard by this
//                            screen (ESPER-5E1F00), kept from line to line
//   forget MS             -> how many are left once the old ones are gone
//   screens MS            -> GET /screens, this screen (172.20.10.2) first
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "wifi_update_core.h"

// Splits `text` at each '|' in place, keeping empty parts. Returns how many.
static wu_peers_t s_peers;
static const wu_peer_t SELF = {"ESPER-5E1F00", "c3-mini", "1.27.0", "172.20.10.2", 0};

static int split(char *text, char **parts, int max)
{
    int n = 0;
    parts[n++] = text;
    for (char *c = text; *c && n < max; c++) {
        if (*c == '|') {
            *c = '\0';
            parts[n++] = c + 1;
        }
    }
    return n;
}

static void join(char *rest)
{
    char *p[3];
    if (split(rest, p, 3) != 3) {
        puts("end");
        return;
    }
    wu_line_t lines[8];
    int n = wu_join_lines(p[1], p[2], atoi(p[0]), 16, lines, 8);
    for (int i = 0; i < n; i++) {
        printf("%d %d %04x %s\n", lines[i].y, lines[i].scale, lines[i].colour, lines[i].text);
    }
    puts("end");
}

static void render(char *rest)
{
    char *p[3];
    if (split(rest, p, 3) != 3) {
        puts("0 -1 -1");
        return;
    }
    int scale = atoi(p[1]), width = atoi(p[2]);
    uint16_t *pixels = malloc(sizeof(uint16_t) * width * 7 * scale);
    wu_text_render(p[0], scale, 0xFFFF, 0x0000, pixels, width);
    int lit = 0, left = -1, right = -1;
    for (int y = 0; y < 7 * scale; y++) {
        for (int x = 0; x < width; x++) {
            if (pixels[y * width + x]) {
                lit++;
                if (left < 0 || x < left) {
                    left = x;
                }
                if (x > right) {
                    right = x;
                }
            }
        }
    }
    free(pixels);
    printf("%d %d %d\n", lit, left, right);
}

int main(void)
{
    char line[512];
    while (fgets(line, sizeof(line), stdin)) {
        line[strcspn(line, "\r\n")] = '\0';
        char *rest = strchr(line, ' ');
        rest = rest ? rest + 1 : line + strlen(line);
        if (strncmp(line, "join ", 5) == 0) {
            join(rest);
        } else if (strncmp(line, "origin ", 7) == 0) {
            printf("%d\n", wu_allowed_origin(rest) ? 1 : 0);
        } else if (strncmp(line, "peer ", 5) == 0) {
            printf("%d\n", wu_private_origin(rest) ? 1 : 0);
        } else if (strncmp(line, "form ", 5) == 0) {
            char *p[2];
            char value[128];
            if (split(rest, p, 2) == 2 && wu_form_value(p[0], p[1], value, sizeof(value))) {
                printf("%s\n", value);
            } else {
                puts("-");
            }
        } else if (strncmp(line, "password ", 9) == 0) {
            uint8_t random[WU_PASSWORD_LEN];
            char out[WU_PASSWORD_LEN + 1];
            if (wu_hex_bytes(rest, random, sizeof(random))) {
                wu_password(random, out);
                printf("%s\n", out);
            } else {
                puts("-");
            }
        } else if (strncmp(line, "network ", 8) == 0) {
            char *p[2];
            int ok = split(rest, p, 2) == 2 && wu_network_ok(p[0], p[1]);
            printf("%d\n", ok);
        } else if (strncmp(line, "older ", 6) == 0) {
            char *p[2];
            printf("%d\n", split(rest, p, 2) == 2 && wu_version_older(p[0], p[1]) ? 1 : 0);
        } else if (strncmp(line, "hex ", 4) == 0) {
            char *p[2];
            uint8_t bytes[128];
            int n = split(rest, p, 2) == 2 ? atoi(p[1]) : 0;
            if (n > 0 && n <= (int)sizeof(bytes) && wu_hex_bytes(p[0], bytes, (size_t)n)) {
                for (int i = 0; i < n; i++) {
                    printf("%02x", bytes[i]);
                }
                puts("");
            } else {
                puts("-");
            }
        } else if (strncmp(line, "fit ", 4) == 0) {
            char *p[3];
            printf("%d\n", split(rest, p, 3) == 3 ? wu_fit_scale(p[0], atoi(p[1]), atoi(p[2])) : 0);
        } else if (strncmp(line, "render ", 7) == 0) {
            render(rest);
        } else if (strncmp(line, "qr ", 3) == 0) {
            char *p[2];
            static uint8_t modules[WU_QR_SIZE * WU_QR_SIZE];
            int mask = split(rest, p, 2) == 2 ? wu_qr(p[1], atoi(p[0]), modules) : -1;
            printf("%d", mask);
            for (int y = 0; mask >= 0 && y < WU_QR_SIZE; y++) {
                putchar(y ? '/' : ' ');
                for (int x = 0; x < WU_QR_SIZE; x++) {
                    putchar('0' + modules[y * WU_QR_SIZE + x]);
                }
            }
            puts("");
        } else if (strncmp(line, "wifiqr ", 7) == 0) {
            char *p[2];
            char out[128];
            puts(split(rest, p, 2) == 2 && wu_wifi_qr_text(p[0], p[1], out, sizeof(out)) ? out : "-");
        } else if (strncmp(line, "hello ", 6) == 0) {
            char *p[3];
            char out[WU_HELLO_MAX];
            puts(split(rest, p, 3) == 3 && wu_hello(p[0], p[1], p[2], out, sizeof(out)) ? out : "-");
        } else if (strncmp(line, "battery ", 8) == 0) {
            char *p[3];
            char out[WU_HELLO_MAX];
            puts(split(rest, p, 3) == 3 && wu_battery_hello(p[0], atoi(p[1]), atoi(p[2]), out, sizeof(out)) ? out : "-");
        } else if (strncmp(line, "heard ", 6) == 0) {
            char *p[3];
            if (split(rest, p, 3) != 3) {
                puts("?");
                continue;
            }
            printf("%d\n", wu_hello_heard(&s_peers, p[2], strlen(p[2]), p[1], SELF.own, atoll(p[0])));
        } else if (strncmp(line, "forget ", 7) == 0) {
            wu_peers_forget_old(&s_peers, atoll(rest));
            printf("%d\n", s_peers.count);
        } else if (strncmp(line, "screens ", 8) == 0) {
            wu_peer_t self = SELF;
            self.heard_ms = atoll(rest);
            char out[2048];
            puts(wu_screens_json(&s_peers, &self, atoll(rest), out, sizeof(out)) ? out : "-");
        } else {
            puts("?");
        }
    }
    return 0;
}
