// Runs the sleep button's timing (power_core.c) on a computer for the website's tests.
//
// Reads lines from stdin, each a look at the button, and answers each on its own line:
//   start         -> "ok": a fresh start-up (or wake)
//   down MS       -> "sleep" if this look makes a long press, else "-"
//   up MS         -> the same (always "-")
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "power_core.h"

int main(void)
{
    power_button_t b;
    power_button_init(&b);
    char line[128];
    while (fgets(line, sizeof(line), stdin)) {
        char *word = strtok(line, " \n");
        if (!word) {
            continue;
        }
        if (strcmp(word, "start") == 0) {
            power_button_init(&b);
            puts("ok");
            continue;
        }
        char *ms = strtok(NULL, " \n");
        uint32_t now = ms ? (uint32_t)strtoul(ms, NULL, 10) : 0;
        if (strcmp(word, "down") == 0 || strcmp(word, "up") == 0) {
            puts(power_button_step(&b, word[0] == 'd', now) ? "sleep" : "-");
        } else {
            puts("?");
        }
    }
    return 0;
}
