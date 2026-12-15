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
// On USB the T-Display's pin reads the charger's supply, 4.5 to 4.8 V, not the
// battery: a LiPo never gets above 4.2 V. So above BATTERY_USB_MV it's on USB,
// and it's on battery again below BATTERY_USB_OFF_MV.
#define BATTERY_USB_MV 4350
#define BATTERY_USB_OFF_MV 4300
#define BATTERY_SNAP_MV 150      // a jump this big (USB in or out): the smoothing starts again from it
#define BATTERY_MIN_MV 2800      // outside these, no battery is wired to the pin
#define BATTERY_MAX_MV 5500      // (or the divider isn't there): say nothing. On USB it reads up to ~4.75 V

typedef struct {
    bool known;                    // a good reading has come in
    int32_t smooth_x16;            // the smoothed voltage, mV x16
    int percent;                   // as shown, with hysteresis
    bool charging;                 // on USB: charging, or charged
    bool low;                      // "Battery low" showing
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

// The percent left when the board, running, reads `mv`: 4120 mV is 100, 3380
// and below is 0, in straight lines between the points of the table in
// battery_core.c.
int battery_percent_for(int mv);

// One reading (`mv`, the battery's voltage: the divider's already undone) at
// `now_ms` (any running clock; it may wrap). Says what changed.
battery_event_t battery_reading(battery_t *b, int mv, uint32_t now_ms);

// The smoothed voltage, mV (0 before a good reading).
int battery_mv(const battery_t *b);

// The strip across the top of every screen: "BATTERY LOW" (amber) at
// BATTERY_LOW_PERCENT or less on battery, "CHARGING" (green) on USB, the same
// size; none otherwise.
typedef enum { BATTERY_STRIP_NONE, BATTERY_STRIP_LOW, BATTERY_STRIP_CHARGING } battery_strip_t;
battery_strip_t battery_strip(const battery_t *b);

// ---- While charging ----
// On USB the pin reads the charger's supply, not the battery, so the percent
// is worked out: the last one read on battery, plus what the time on USB has
// put in. Charging goes at a steady rate up to BATTERY_TAPER_AT %, then
// BATTERY_TAPER times slower (the charger holds 4.2 V and the current falls).
// The rate is learned from each charge (battery_charge_rate). Only unplugging
// can say it's full, so the estimate stops at BATTERY_ESTIMATE_MAX.
#define BATTERY_RATE_START 40   // % an hour, before a charge has been timed
#define BATTERY_RATE_MIN 5
#define BATTERY_RATE_MAX 200
#define BATTERY_TAPER_AT 80
#define BATTERY_TAPER 3
#define BATTERY_ESTIMATE_MAX 99
#define BATTERY_LEARN_MIN 20    // minutes on USB before a charge can teach the rate

// The percent after `minutes` on USB from `start` %, charging at `rate` % an hour.
int battery_charge_estimate(int start, uint32_t minutes, int rate);

// The rate (% an hour, the same sense as above) that took the battery from
// `start` % to `end` % (read once unplugged) in `minutes` on USB, or -1 when
// that charge can't say: too short, no gain, or it ended full (it may have
// been full a while).
int battery_charge_rate(int start, int end, uint32_t minutes);
