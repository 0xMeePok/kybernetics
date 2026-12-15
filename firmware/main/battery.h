// The battery, on boards that can read it (BOARD_PIN_BATT_ADC in board.h, the
// T-Display): every 10 seconds its voltage, averaged and smoothed, becomes a
// percent (battery_core.h). The join card shows it at the top, with
// "CHARGING" on USB. At 20 % or less a thin orange "BATTERY LOW" strip sits
// across the top of whatever shows (screen_keep_top), until it's charging; on
// USB a green "CHARGING" strip of the same size sits there instead.
// Below 3.35 V for 30 seconds the board goes to sleep as a long press of its
// button does (power.h), before the cell is run flat. The website reads it
// from the screen's Wi-Fi (GET /info, GET /screens).
//
// Each reading goes in the log with the pin's raw voltage, so the sums can be
// checked against a multimeter on the battery.
//
// On other boards, and when nothing is wired to the pin, these say nothing.
#pragma once

#include <stdbool.h>

// The join card's battery line, between the top and the Wi-Fi details
// (wifi_update_draw_join moves them down to make room).
#define BATTERY_BADGE_Y 20
#define BATTERY_BADGE_H 14
// The "BATTERY LOW" strip's height, from the top of the screen.
#define BATTERY_LOW_ROWS 16

// Sets the ADC up and takes the first reading. After media_init().
void battery_start(void);

// Reads the battery when it's due. Only from the main loop, between frames,
// without the media lock: it draws the "BATTERY LOW" strip with it, and when
// the battery is nearly flat it goes to sleep from here (never returns then).
void battery_poll(void);

// A battery is there and being read.
bool battery_present(void);

// The percent left, 0..100, or -1 when this board can't say. On USB it's
// worked out (the pin reads the charger, not the battery): from the percent
// before it was plugged in and the time since, at most 99 %, or -1 with
// nothing to work from (battery_core.h).
int battery_percent(void);

// On USB: charging, or charged.
bool battery_charging(void);

// True once each time the percent or charging changed, so the join card can
// draw its battery line again.
bool battery_take_changed(void);

// True once when the "BATTERY LOW" strip went away: what's under it needs
// drawing again.
bool battery_take_uncovered(void);

// The join card's battery line. With the media lock.
void battery_draw_badge(void);

// Before deep sleep: the strip let go, and the divider off and held off.
void battery_sleep(void);
