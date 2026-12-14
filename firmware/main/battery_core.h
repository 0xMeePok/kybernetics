// The T-Display's battery (battery.h), worked out on its own so it can be
// tested on a computer: from readings of the battery's voltage to the percent
// shown, whether it's on USB or charging, when to say it's low, and when to
// sleep before the cell is run flat.
#pragma once

#include <stdbool.h>
#include <stdint.h>

#define BATTERY_EVERY_MS 10000   // a reading this often
#define BATTERY_EMPTY_MV 3350    // below this (smoothed) ...
#define BATTERY_EMPTY_MS 30000   // ... for this long, sleep to protect the cell
#define BATTERY_LOW_PERCENT 20   // this or under, "Battery low"
#define BATTERY_LOW_CLEAR 25     // and that stays until it's back to this, or charging
#define BATTERY_USB_MV 4250      // a LiPo never rests this high: USB is feeding the charger
#define BATTERY_STEP_MV 60       // a jump this big between readings: USB plugged in or out
#define BATTERY_RISE_MV 15       // risen this much over BATTERY_TREND readings: charging
#define BATTERY_TREND 18         // readings looked back over (3 minutes)
#define BATTERY_MIN_MV 2800      // outside these, no battery is wired to the pin
#define BATTERY_MAX_MV 5500      // (or the divider isn't there): say nothing. On USB it reads up to ~4.75 V

typedef struct {
    bool known;                    // a good reading has come in
    int32_t smooth_x16;            // the smoothed voltage, mV x16
    int percent;                   // as shown, with hysteresis
    bool charging;                 // on USB: charging, or charged
    bool low;                      // "Battery low" showing
    int32_t trend[BATTERY_TREND];  // smoothed mV of the last readings, oldest first
    int trend_count;
    bool empty_since_set;
    uint32_t empty_since;          // when it first read below BATTERY_EMPTY_MV (ms)
} battery_t;

typedef enum {
    BATTERY_NOTHING,   // nothing new to show
    BATTERY_CHANGED,   // the percent or charging changed: draw it again
    BATTERY_WENT_LOW,  // just fell to BATTERY_LOW_PERCENT: say so
    BATTERY_EMPTY,     // too low too long: sleep now
} battery_event_t;

void battery_init(battery_t *b);

// The percent a LiPo at rest at `mv` has left: 4200 mV is 100, 3400 and below
// is 0, in straight lines between the points of the table in battery_core.c.
int battery_percent_for(int mv);

// One reading (`mv`, the battery's voltage: the divider's already undone) at
// `now_ms` (any running clock; it may wrap). Says what changed.
battery_event_t battery_reading(battery_t *b, int mv, uint32_t now_ms);

// The smoothed voltage, mV (0 before a good reading).
int battery_mv(const battery_t *b);
