// Runs the battery's sums (battery_core.c) on a computer for the website's tests.
//
// Reads lines from stdin and answers each on its own line:
//   percent MV       -> the percent a LiPo at rest at MV has left
//   start            -> "ok": a fresh start-up
//   read MV MS       -> a reading of MV at MS: "EVENT PERCENT MV CHARGING LOW", EVENT one of
//                       nothing, changed, low, empty; CHARGING and LOW 0 or 1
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
        if (strcmp(word, "start") == 0) {
            battery_init(&b);
            puts("ok");
        } else if (strcmp(word, "percent") == 0 && a) {
            printf("%d\n", battery_percent_for(atoi(a)));
        } else if (strcmp(word, "read") == 0 && a && c) {
            battery_event_t e = battery_reading(&b, atoi(a), (uint32_t)strtoul(c, NULL, 10));
            printf("%s %d %d %d %d\n", EVENTS[e], b.percent, battery_mv(&b), b.charging, b.low);
        } else {
            puts("?");
        }
    }
    return 0;
}
