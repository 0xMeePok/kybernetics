// The ST7789 screen: set-up and simple drawing. Every call blocks until the
// pixels are on the glass, and must come from one task at a time.
#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#define SCREEN_BACKGROUND 0x2945 // #2A2A2A, the colour round a picture that doesn't fill the screen

// Starts the SPI bus and the screen, with the backlight off.
esp_err_t screen_init(void);

// Turns the backlight on or off.
void screen_backlight(bool on);

// Before deep sleep: the backlight off (held off while asleep) and the
// screen's own sleep, where it draws next to nothing. screen_init() wakes it.
void screen_sleep(void);

// How bright the backlight is when on, 1..100 percent (100 at start).
void screen_brightness(int percent);

// Fills a rectangle with one RGB565 colour.
esp_err_t screen_fill_rect(int x, int y, int w, int h, uint16_t rgb565);

// Fills the whole screen with one RGB565 colour.
esp_err_t screen_fill(uint16_t rgb565);

// Draws w*h pixels of host-order RGB565, row by row, at (x, y). Pixels off
// the screen are clipped.
esp_err_t screen_draw(int x, int y, int w, int h, const uint16_t *rgb565);

// The same, returning as soon as the pixels are copied out of `rgb565` (so it
// can be refilled) while they still go out to the screen: the next part can
// be worked out meanwhile. screen_wait() waits until everything is out.
esp_err_t screen_draw_queued(int x, int y, int w, int h, const uint16_t *rgb565);
void screen_wait(void);

// Keeps the top `rows` rows (0: none) for a notice that stays over whatever
// is drawn, such as the battery's "Battery low" (battery.h): drawing and
// filling leave them out from now on. To draw the notice itself, set 0, draw
// it, then set the rows again.
void screen_keep_top(int rows);

// screen_draw_queued() for a rectangle inside a bigger picture: rows start
// `stride` pixels apart.
esp_err_t screen_draw_queued_stride(int x, int y, int w, int h, const uint16_t *rgb565, int stride);
