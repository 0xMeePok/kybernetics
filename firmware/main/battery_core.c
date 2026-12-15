// See battery_core.h.
#include "battery_core.h"

#include <stdlib.h>

// What the battery has left against its voltage while the board runs on it,
// as the board reads it. Between the points, a straight line.
// Measured on the hairclip's RNABAU 603040 (800 mAh), charged full: 4.14 V on
// its own, 4.12 V running the T-Display, so the board's draw takes 20 mV off.
// The top is that full, running 4.12 V; below it a LiPo's usual curve
// (4.00 V 80 %, 3.85 V 60 %, 3.75 V 40 %, 3.65 V 20 %, 3.50 V 5 %, 3.40 V 0 %
// at rest), each 20 mV lower for the draw. hardware/battery-runs.xlsx works it out.
static const struct {
    int mv;
    int percent;
} TABLE[] = {
    {4120, 100}, {3980, 80}, {3830, 60}, {3730, 40}, {3630, 20}, {3480, 5}, {3380, 0},
};
#define TABLE_LEN ((int)(sizeof(TABLE) / sizeof(TABLE[0])))

#define SMOOTH 4 // each reading moves the smoothed voltage a quarter of the way to it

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

battery_strip_t battery_strip(const battery_t *b)
{
    if (!b->known) {
        return BATTERY_STRIP_NONE;
    }
    return b->low ? BATTERY_STRIP_LOW : b->charging ? BATTERY_STRIP_CHARGING : BATTERY_STRIP_NONE;
}

int battery_mv(const battery_t *b)
{
    return b->known ? (int)((b->smooth_x16 + 8) / 16) : 0;
}

battery_event_t battery_reading(battery_t *b, int mv, uint32_t now_ms)
{
    if (mv < BATTERY_MIN_MV || mv > BATTERY_MAX_MV) {
        return BATTERY_NOTHING; // nothing on the pin, or a bad reading: keep what's known
    }
    int old_percent = b->percent;
    bool old_charging = b->charging, was_known = b->known;

    // On USB: on above BATTERY_USB_MV, off below BATTERY_USB_OFF_MV.
    b->charging = b->known && b->charging ? mv >= BATTERY_USB_OFF_MV : mv >= BATTERY_USB_MV;
    if (!b->known) {
        b->known = true;
        b->smooth_x16 = mv * 16;
        b->percent = battery_percent_for(mv);
    } else {
        if (abs(mv - battery_mv(b)) >= BATTERY_SNAP_MV) {
            b->smooth_x16 = mv * 16; // USB in or out: start from here
        } else {
            b->smooth_x16 += (mv * 16 - b->smooth_x16) / SMOOTH;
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

int battery_charge_estimate(int start, uint32_t minutes, int rate)
{
    if (rate < BATTERY_RATE_MIN) {
        rate = BATTERY_RATE_MIN;
    }
    // In hundredths of a percent, so short times still count.
    int64_t p = (int64_t)start * 100;
    int64_t t = minutes; // left to spend
    if (p < BATTERY_TAPER_AT * 100) {
        int64_t gain = t * rate * 100 / 60;
        if (p + gain <= BATTERY_TAPER_AT * 100) {
            p += gain;
            t = 0;
        } else {
            t -= (BATTERY_TAPER_AT * 100 - p) * 60 / (rate * 100);
            p = BATTERY_TAPER_AT * 100;
        }
    }
    p += t * rate * 100 / (60 * BATTERY_TAPER);
    int percent = (int)(p / 100);
    return percent > BATTERY_ESTIMATE_MAX ? BATTERY_ESTIMATE_MAX : percent < start ? start : percent;
}

int battery_charge_rate(int start, int end, uint32_t minutes)
{
    if (minutes < BATTERY_LEARN_MIN || end <= start || end >= 98 || start < 0) {
        return -1;
    }
    // The time each part took, in "steady" percent: above the taper it counts BATTERY_TAPER times.
    int below = (end < BATTERY_TAPER_AT ? end : BATTERY_TAPER_AT) - (start < BATTERY_TAPER_AT ? start : BATTERY_TAPER_AT);
    int above = (end > BATTERY_TAPER_AT ? end - BATTERY_TAPER_AT : 0) - (start > BATTERY_TAPER_AT ? start - BATTERY_TAPER_AT : 0);
    int steady = below + above * BATTERY_TAPER;
    int rate = (int)((steady * 60 + (int)minutes / 2) / (int)minutes);
    return rate < BATTERY_RATE_MIN ? BATTERY_RATE_MIN : rate > BATTERY_RATE_MAX ? BATTERY_RATE_MAX : rate;
}
