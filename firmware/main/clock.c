// See clock.h.
#include "clock.h"
#include <stdlib.h>
#include <string.h>
#include "board.h"
#include "clock_core.h"
#include "esp_check.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "screen.h"

static const char *TAG = "clock";

#define BAND_PIXELS (80 * CLOCK_W) // 80 rows upright, 42 sideways
#define ASK_EVERY_MS 5000 // while it doesn't know the time, it says so this often

// The time: set over USB, then counted on from the ESP32's own timer.
static portMUX_TYPE s_time_lock = portMUX_INITIALIZER_UNLOCKED;
static bool s_known;
static int64_t s_epoch_ms; // the time it was told
static int64_t s_told_us;  // when, by esp_timer
static int s_offset_min;

static bool s_open;
static bool s_twelve;
static int s_turn; // how the screen stands (clock_core.h)
static uint16_t *s_band;
static clock_face_t s_shown;
static bool s_shown_dots;
static int64_t s_asked_us;

void clock_set_time(int64_t epoch_ms, int offset_min)
{
    portENTER_CRITICAL(&s_time_lock);
    s_epoch_ms = epoch_ms;
    s_told_us = esp_timer_get_time();
    s_offset_min = offset_min;
    s_known = true;
    portEXIT_CRITICAL(&s_time_lock);
    ESP_LOGI(TAG, "time set (%+d min from UTC)", offset_min);
}

bool clock_time_now(int64_t *epoch_ms, int *offset_min)
{
    portENTER_CRITICAL(&s_time_lock);
    bool known = s_known;
    if (known) {
        *epoch_ms = s_epoch_ms + (esp_timer_get_time() - s_told_us) / 1000;
        *offset_min = s_offset_min;
    }
    portEXIT_CRITICAL(&s_time_lock);
    return known;
}

// The local time in milliseconds, or -1 when it doesn't know it.
static int64_t local_ms(void)
{
    portENTER_CRITICAL(&s_time_lock);
    int64_t ms = s_known ? s_epoch_ms + (esp_timer_get_time() - s_told_us) / 1000 + (int64_t)s_offset_min * 60000 : -1;
    portEXIT_CRITICAL(&s_time_lock);
    return ms;
}

void clock_close(void)
{
    free(s_band);
    s_band = NULL;
    s_open = false;
}

esp_err_t clock_open(const esp_partition_t *part, uint32_t offset, uint32_t length)
{
    clock_close();
    uint8_t payload[CLOCK_PAYLOAD_BYTES];
    ESP_RETURN_ON_FALSE(length >= sizeof(payload), ESP_ERR_INVALID_SIZE, TAG, "too short");
    ESP_RETURN_ON_ERROR(esp_partition_read(part, offset, payload, sizeof(payload)), TAG, "read");
    int offset_min = 0;
    int turn = 0;
    int twelve = clock_parse(payload, sizeof(payload), &offset_min, &turn);
    ESP_RETURN_ON_FALSE(twelve >= 0, ESP_ERR_INVALID_STATE, TAG, "not a clock");
    s_band = malloc(BAND_PIXELS * sizeof(uint16_t));
    ESP_RETURN_ON_FALSE(s_band, ESP_ERR_NO_MEM, TAG, "no memory");
    s_twelve = twelve == 1;
    s_turn = turn;
    s_open = true;
    return ESP_OK;
}

static void face_now(clock_face_t *f, bool *dots)
{
    int64_t ms = local_ms();
    if (ms < 0) {
        memset(f, 0, sizeof(*f));
        *dots = false;
        return;
    }
    clock_face_at(ms / 1000, s_twelve, f);
    *dots = ms % 1000 < 500; // on for the first half of each second
}

// Draws the clock's rows [top, bottom), a band at a time, each turned onto the
// screen the way it stands.
static esp_err_t draw_rows(const clock_face_t *f, bool dots, int top, int bottom)
{
    const int per_band = BAND_PIXELS / clock_width(s_turn);
    for (int y = top; y < bottom; y += per_band) {
        int rows = bottom - y < per_band ? bottom - y : per_band;
        clock_place_t at = clock_place(s_turn, y, rows);
        clock_render(f, dots, s_turn, y, rows, s_band + at.start, at.row_step, at.x_step);
        ESP_RETURN_ON_ERROR(screen_draw(at.x, at.y, at.w, at.h, s_band), TAG, "draw");
    }
    return ESP_OK;
}

// How long until the separator next blinks: the next half second.
static uint32_t until_next(void)
{
    int64_t ms = local_ms();
    if (ms < 0) {
        return 500;
    }
    uint32_t left = 500 - (uint32_t)(ms % 500);
    return left < 20 ? 20 : left;
}

static void ask_for_time(int64_t now)
{
    s_asked_us = now;
    ESP_LOGI(TAG, "needs the time: connect over USB on the website's Pictures page");
}

esp_err_t clock_show(uint32_t *delay_ms)
{
    ESP_RETURN_ON_FALSE(s_open, ESP_ERR_INVALID_STATE, TAG, "not open");
    face_now(&s_shown, &s_shown_dots);
    ESP_RETURN_ON_ERROR(draw_rows(&s_shown, s_shown_dots, 0, clock_height(s_turn)), TAG, "draw");
    ESP_LOGI(TAG, "drew clock %dx%d, turn %d", clock_width(s_turn), clock_height(s_turn), s_turn);
    if (!s_shown.known) {
        ask_for_time(esp_timer_get_time());
    }
    *delay_ms = until_next();
    return ESP_OK;
}

esp_err_t clock_next(uint32_t *delay_ms)
{
    ESP_RETURN_ON_FALSE(s_open, ESP_ERR_INVALID_STATE, TAG, "not open");
    clock_face_t f;
    bool dots;
    face_now(&f, &dots);
    if (f.known != s_shown.known) {
        // Told the time (or forgot it): everything changes.
        ESP_RETURN_ON_ERROR(draw_rows(&f, dots, 0, clock_height(s_turn)), TAG, "draw");
    } else {
        // Only what changed, so the rest of the screen stays still.
        bool changed[CLOCK_PARTS] = {
            [CLOCK_HOURS] = f.hour != s_shown.hour,
            [CLOCK_DOTS] = dots != s_shown_dots,
            [CLOCK_MINUTES] = f.minute != s_shown.minute,
            [CLOCK_DETAIL] = s_twelve ? (f.hour < 12) != (s_shown.hour < 12) : f.second != s_shown.second,
            [CLOCK_DATE] = f.day != s_shown.day || f.month != s_shown.month,
        };
        for (int part = 0; part < CLOCK_PARTS; part++) {
            if (changed[part]) {
                int top, bottom;
                clock_part_rows(s_turn, (clock_part_t)part, &top, &bottom);
                ESP_RETURN_ON_ERROR(draw_rows(&f, dots, top, bottom), TAG, "draw");
            }
        }
    }
    s_shown = f;
    s_shown_dots = dots;
    int64_t now = esp_timer_get_time();
    if (!f.known && (now - s_asked_us) / 1000 >= ASK_EVERY_MS) {
        ask_for_time(now);
    }
    *delay_ms = until_next();
    return ESP_OK;
}
