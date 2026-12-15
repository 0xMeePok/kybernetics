// Runs the battery's sums (battery_core.c) on a computer for the website's tests.
//
// Reads lines from stdin and answers each on its own line:
//   percent MV       -> the percent a LiPo at rest at MV has left
//   start            -> "ok": a fresh start-up
//   read MV MS       -> a reading of MV at MS: "EVENT PERCENT MV CHARGING LOW", EVENT one of
//                       nothing, changed, low, empty; CHARGING and LOW 0 or 1
//   estimate START MIN RATE -> the percent after MIN minutes on USB from START %
//   rate START END MIN      -> the rate a charge from START to END % in MIN minutes shows, or -1
//   strip                   -> the strip across the top now: none, low or charging
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "battery_core.h"

int main(void)
{
    static const char *const EVENTS[] = {"nothing", "changed", "low", "empty"};
    battery_t b;
    battery_init(&b);
    char line[128];
    while (fgets(line, sizeof(line), stdin)) {
        char *word = strtok(line, " \n");
        if (!word) {
            continue;
        }
        char *a = strtok(NULL, " \n");
        char *c = strtok(NULL, " \n");
        char *d = strtok(NULL, " \n");
        if (strcmp(word, "start") == 0) {
            battery_init(&b);
            puts("ok");
        } else if (strcmp(word, "percent") == 0 && a) {
            printf("%d\n", battery_percent_for(atoi(a)));
        } else if (strcmp(word, "estimate") == 0 && a && c && d) {
            printf("%d\n", battery_charge_estimate(atoi(a), (uint32_t)strtoul(c, NULL, 10), atoi(d)));
        } else if (strcmp(word, "rate") == 0 && a && c && d) {
            printf("%d\n", battery_charge_rate(atoi(a), atoi(c), (uint32_t)strtoul(d, NULL, 10)));
        } else if (strcmp(word, "strip") == 0) {
            static const char *STRIPS[] = {"none", "low", "charging"};
            puts(STRIPS[battery_strip(&b)]);
        } else if (strcmp(word, "read") == 0 && a && c) {
            battery_event_t e = battery_reading(&b, atoi(a), (uint32_t)strtoul(c, NULL, 10));
            printf("%s %d %d %d %d\n", EVENTS[e], b.percent, battery_mv(&b), b.charging, b.low);
        } else {
            puts("?");
        }
    }
    return 0;
}
