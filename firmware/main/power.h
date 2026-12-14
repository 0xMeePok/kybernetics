// A soft off on boards with a spare button (BOARD_PIN_SLEEP_BUTTON in board.h,
// the T-Display's right-hand button): held for 2 seconds, the screen shows
// "Sleeping", then the backlight, the screen, the gyro board and the ESP32
// itself go to sleep. Pressing the button again wakes it, and it starts up as
// if just switched on. A battery switch is still the true off: asleep, the
// board still draws a little.
//
// On other boards these do nothing.
#pragma once

// Sets the button up, and says in the log if a press of it woke the board.
void power_start(void);

// Looks at the button, and goes to sleep after a long press (never returns
// then). Only from the main loop, between frames, without the media lock.
void power_poll(void);

// Shows `title` and two smaller lines, waits until the button is let go, then
// sleeps as a long press does (never returns): the battery uses it when it's
// nearly flat. Only from the main loop, without the media lock.
void power_sleep(const char *title, const char *line1, const char *line2);
