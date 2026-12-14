// See battery_core.h.
#include "battery_core.h"

#include <stdlib.h>

// A LiPo's voltage at rest against what it has left. Between the points, a straight line.
static const struct {
    int mv;
    int percent;
} TABLE[] = {
    {4200, 100}, {4000, 80}, {3850, 60}, {3750, 40}, {3650, 20}, {3500, 5}, {3400, 0},
};
#define TABLE_LEN ((int)(sizeof(TABLE) / sizeof(TABLE[0])))

#define SMOOTH 4 // each reading moves the smoothed voltage a quarter of the way to it
#define FALLING_OFF_MV 4200 // on USB but below this and falling: it was unplugged

int battery_percent_for(int mv)
{
    if (mv >= TABLE[0].mv) {
        return 100;
    }
    for (int i = 1; i < TABLE_LEN; i++) {
        if (mv >= TABLE[i].mv) {
            int span = TABLE[i - 1].mv - TABLE[i].mv;
            int gain = TABLE[i - 1].percent - TABLE[i].percent;
            // Rounded to the nearest percent.
            return TABLE[i].percent + ((mv - TABLE[i].mv) * gain + span / 2) / span;
        }
    }
    return 0;
}

void battery_init(battery_t *b)
{
    *b = (battery_t){0};
}

int battery_mv(const battery_t *b)
{
    return b->known ? (int)((b->smooth_x16 + 8) / 16) : 0;
}

static void trend_restart(battery_t *b, int mv)
{
    b->trend[0] = mv;
    b->trend_count = 1;
}

static void trend_add(battery_t *b, int mv)
{
    if (b->trend_count == BATTERY_TREND) {
        for (int i = 1; i < BATTERY_TREND; i++) {
            b->trend[i - 1] = b->trend[i];
        }
        b->trend_count--;
    }
    b->trend[b->trend_count++] = mv;
}

battery_event_t battery_reading(battery_t *b, int mv, uint32_t now_ms)
{
    if (mv < BATTERY_MIN_MV || mv > BATTERY_MAX_MV) {
        return BATTERY_NOTHING; // nothing on the pin, or a bad reading: keep what's known
    }
    int old_percent = b->percent;
    bool old_charging = b->charging, was_known = b->known;

    if (!b->known) {
        b->known = true;
        b->smooth_x16 = mv * 16;
        b->charging = mv >= BATTERY_USB_MV;
        b->percent = battery_percent_for(mv);
        trend_restart(b, mv);
    } else {
        int step = mv - battery_mv(b);
        if (abs(step) >= BATTERY_STEP_MV) {
            // USB in (the charge current lifts it) or out (it drops back): start from here.
            // Still above what a LiPo rests at, it's still on USB (it reads highest just after start-up).
            b->charging = step > 0 || mv >= BATTERY_USB_MV;
            b->smooth_x16 = mv * 16;
            trend_restart(b, mv);
        } else {
            b->smooth_x16 += (mv * 16 - b->smooth_x16) / SMOOTH;
            int now = battery_mv(b);
            trend_add(b, now);
            int rise = now - b->trend[0];
            bool full = b->trend_count == BATTERY_TREND;
            if (now >= BATTERY_USB_MV || (full && rise >= BATTERY_RISE_MV)) {
                b->charging = true;
            } else if (b->charging && full && now < FALLING_OFF_MV && rise < 0) {
                b->charging = false;
            }
        }
        // Moves of one percent either way are noise: only two or more show,
        // or reaching the ends.
        int p = battery_percent_for(battery_mv(b));
        if (abs(p - b->percent) >= 2 || p == 0 || p == 100) {
            b->percent = p;
        }
    }

    battery_event_t event = was_known && b->percent == old_percent && b->charging == old_charging ? BATTERY_NOTHING
                                                                                                   : BATTERY_CHANGED;
    if (b->low && (b->charging || b->percent >= BATTERY_LOW_CLEAR)) {
        b->low = false;
        event = BATTERY_CHANGED;
    } else if (!b->low && !b->charging && b->percent <= BATTERY_LOW_PERCENT) {
        b->low = true;
        event = BATTERY_WENT_LOW;
    }

    if (b->charging || battery_mv(b) >= BATTERY_EMPTY_MV) {
        b->empty_since_set = false;
    } else if (!b->empty_since_set) {
        b->empty_since_set = true;
        b->empty_since = now_ms;
    } else if (now_ms - b->empty_since >= BATTERY_EMPTY_MS) {
        event = BATTERY_EMPTY;
    }
    return event;
}
