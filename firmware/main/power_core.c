// See power_core.h.
#include "power_core.h"

void power_button_init(power_button_t *b)
{
    b->armed = false;
    b->down = false;
    b->down_at = 0;
}

bool power_button_step(power_button_t *b, bool down, uint32_t now_ms)
{
    if (!down) {
        b->armed = true;
        b->down = false;
        return false;
    }
    if (!b->armed) {
        return false;
    }
    if (!b->down) {
        b->down = true; // a bounce as it goes down only starts the count again
        b->down_at = now_ms;
    }
    if (now_ms - b->down_at < POWER_HOLD_MS) {
        return false;
    }
    b->armed = false; // once per press
    return true;
}
