// The T-Display's sleep button (power.h), worked out on its own so it can be
// tested on a computer: when a press has been held long enough to mean "sleep".
#pragma once

#include <stdbool.h>
#include <stdint.h>

#define POWER_HOLD_MS 2000 // held this long, the screen goes to sleep

typedef struct {
    bool armed;       // let go since start-up, or since the last long press
    bool down;        // pressed at the last look
    uint32_t down_at; // when this press started (ms)
} power_button_t;

// Starts unarmed: the press that woke the board may still be held while it
// starts up, and that press mustn't put it straight back to sleep.
void power_button_init(power_button_t *b);

// One look at the button, `down` if pressed, at `now_ms` (any running clock;
// it may wrap). True once, when a press has been held POWER_HOLD_MS; the button
// must be let go before another press counts.
bool power_button_step(power_button_t *b, bool down, uint32_t now_ms);
