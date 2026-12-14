// See battery.h.
#include "battery.h"
#include "board.h"

#ifndef BOARD_PIN_BATT_ADC

void battery_start(void) {}
void battery_poll(void) {}
int battery_percent(void) { return -1; }
bool battery_charging(void) { return false; }
bool battery_take_changed(void) { return false; }
bool battery_take_uncovered(void) { return false; }
void battery_draw_badge(void) {}
void battery_sleep(void) {}

#else

#ifndef BOARD_PIN_SLEEP_BUTTON
#error "a nearly flat battery sleeps until the sleep button wakes it: give the board one"
#endif

#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include "battery_core.h"
#include "esp_adc/adc_cali.h"
#include "esp_adc/adc_cali_scheme.h"
#include "esp_adc/adc_oneshot.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "media.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "power.h"
#include "screen.h"
#if CONFIG_ESPER_WIFI_UPDATE
#include "wifi_update_core.h" // its font draws the cards
#endif

static const char *TAG = "battery";

#define SAMPLES 16           // averaged for each reading
#define SETTLE_MS 100        // the divider is switched on this long before a reading
#define BLACK 0x0000
#define WHITE 0xFFFF
#define GREY 0x8410
#define GREEN 0x07E0
#define AMBER 0xFD20

static adc_oneshot_unit_handle_t s_adc;
static adc_cali_handle_t s_cali;
static adc_channel_t s_channel;
static bool s_ready;
static battery_t s_battery;
static uint32_t s_due_ms;     // the next reading
static bool s_settling;       // the divider is on, waiting for the reading
static bool s_strip;          // the "BATTERY LOW" strip is up
// Read by the web server's task too.
static atomic_int s_percent = -1;
static atomic_bool s_charging;
static atomic_bool s_changed;
static atomic_bool s_uncovered;

static uint32_t now_ms(void)
{
    return (uint32_t)(esp_timer_get_time() / 1000);
}

static void divider(bool on)
{
    gpio_set_level(BOARD_PIN_BATT_ADC_EN, on);
}

// The pin's voltage in mV, averaged over SAMPLES, or -1.
static int read_pin_mv(void)
{
    int total = 0, n = 0;
    for (int i = 0; i < SAMPLES; i++) {
        int raw, mv;
        if (adc_oneshot_read(s_adc, s_channel, &raw) != ESP_OK) {
            continue;
        }
        if (s_cali && adc_cali_raw_to_voltage(s_cali, raw, &mv) == ESP_OK) {
            total += mv;
        } else {
            total += raw * 3100 / 4095; // uncalibrated: 12 dB spans about 0 to 3.1 V
        }
        n++;
    }
    return n ? (total + n / 2) / n : -1;
}

static void show_strip(bool show);

static void take_reading(uint32_t now)
{
    int pin = read_pin_mv();
    divider(false);
    s_settling = false;
    if (pin < 0) {
        ESP_LOGW(TAG, "couldn't read GPIO %d", BOARD_PIN_BATT_ADC);
        return;
    }
    int mv = pin * BOARD_BATT_DIVIDER;
    battery_event_t event = battery_reading(&s_battery, mv, now);
    if (!s_battery.known) {
        ESP_LOGI(TAG, "GPIO %d reads %d mV (x%d = %d mV): no battery there", BOARD_PIN_BATT_ADC, pin,
                 BOARD_BATT_DIVIDER, mv);
        return;
    }
    // Compare `battery` with a multimeter across the battery's leads.
    ESP_LOGI(TAG, "GPIO %d %d mV x%d = battery %d mV, smoothed %d mV: %d%%%s%s", BOARD_PIN_BATT_ADC, pin,
             BOARD_BATT_DIVIDER, mv, battery_mv(&s_battery), s_battery.percent,
             s_battery.charging ? ", on USB" : "", s_battery.low ? ", low" : "");
    atomic_store(&s_percent, s_battery.percent);
    atomic_store(&s_charging, s_battery.charging);
    if (event != BATTERY_NOTHING) {
        atomic_store(&s_changed, true);
    }
    if (s_battery.low != s_strip) {
        show_strip(s_battery.low);
    }
    if (event == BATTERY_EMPTY) {
        ESP_LOGW(TAG, "below %d mV for %d s: sleeping to protect the battery", BATTERY_EMPTY_MV,
                 BATTERY_EMPTY_MS / 1000);
        power_sleep("Battery empty", "Charge it, then", "press to wake");
    }
}

void battery_start(void)
{
    gpio_hold_dis(BOARD_PIN_BATT_ADC_EN); // held low through deep sleep
    gpio_config_t en = {
        .pin_bit_mask = 1ULL << BOARD_PIN_BATT_ADC_EN,
        .mode = GPIO_MODE_OUTPUT,
    };
    gpio_config(&en);
    divider(false);

    adc_unit_t unit;
    adc_oneshot_unit_init_cfg_t unit_cfg = {.unit_id = ADC_UNIT_1};
    adc_oneshot_chan_cfg_t chan_cfg = {.atten = ADC_ATTEN_DB_12, .bitwidth = ADC_BITWIDTH_DEFAULT};
    esp_err_t err = adc_oneshot_io_to_channel(BOARD_PIN_BATT_ADC, &unit, &s_channel);
    if (err == ESP_OK) {
        unit_cfg.unit_id = unit;
        err = adc_oneshot_new_unit(&unit_cfg, &s_adc);
    }
    if (err == ESP_OK) {
        err = adc_oneshot_config_channel(s_adc, s_channel, &chan_cfg);
    }
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "can't read GPIO %d (%s): no battery level", BOARD_PIN_BATT_ADC, esp_err_to_name(err));
        return;
    }
    // The chip's own calibration, burned in at the factory, if it has one.
#if ADC_CALI_SCHEME_CURVE_FITTING_SUPPORTED
    adc_cali_curve_fitting_config_t cali = {.unit_id = unit, .chan = s_channel, .atten = chan_cfg.atten,
                                            .bitwidth = chan_cfg.bitwidth};
    err = adc_cali_create_scheme_curve_fitting(&cali, &s_cali);
#elif ADC_CALI_SCHEME_LINE_FITTING_SUPPORTED
    adc_cali_line_fitting_config_t cali = {.unit_id = unit, .atten = chan_cfg.atten, .bitwidth = chan_cfg.bitwidth,
                                           .default_vref = 1100};
    err = adc_cali_create_scheme_line_fitting(&cali, &s_cali);
#else
    err = ESP_ERR_NOT_SUPPORTED;
#endif
    if (err != ESP_OK) {
        s_cali = NULL;
        ESP_LOGW(TAG, "no ADC calibration (%s): the voltage is a guess", esp_err_to_name(err));
    }
    s_ready = true;
    battery_init(&s_battery);

    // The first reading now, so the join card shows it.
    divider(true);
    vTaskDelay(pdMS_TO_TICKS(SETTLE_MS));
    take_reading(now_ms());
    s_due_ms = now_ms() + BATTERY_EVERY_MS;
}

void battery_poll(void)
{
    if (!s_ready) {
        return;
    }
    uint32_t now = now_ms();
    int32_t left = (int32_t)(s_due_ms - now);
    if (!s_settling && left <= SETTLE_MS) {
        divider(true); // read at the next look after it has settled
        s_settling = true;
    } else if (s_settling && left <= 0) {
        s_due_ms = now + BATTERY_EVERY_MS;
        take_reading(now);
    }
}

int battery_percent(void)
{
    return atomic_load(&s_percent);
}

bool battery_charging(void)
{
    return atomic_load(&s_charging);
}

bool battery_take_changed(void)
{
    return atomic_exchange(&s_changed, false);
}

bool battery_take_uncovered(void)
{
    return atomic_exchange(&s_uncovered, false);
}

#if CONFIG_ESPER_WIFI_UPDATE
static void draw_text(const char *text, int x, int y, int w, int scale, uint16_t colour, uint16_t background)
{
    uint16_t *band = malloc(w * 7 * scale * sizeof(uint16_t));
    if (band) {
        wu_text_render(text, scale, colour, background, band, w);
        screen_draw(x, y, w, 7 * scale, band);
        free(band);
    }
}
#endif

// A battery drawn with rectangles, `w` x `h` and its nub on the right (3 more
// pixels), filled to `percent` in `colour`, over `background`.
static void draw_icon(int x, int y, int w, int h, int percent, uint16_t colour, uint16_t outline, uint16_t background)
{
    int nub = h / 3;
    screen_fill_rect(x, y, w, h, outline);
    screen_fill_rect(x + 2, y + 2, w - 4, h - 4, background);
    screen_fill_rect(x + w, y + nub, 3, h - 2 * nub, outline);
    int inner = w - 8;
    int lit = (inner * percent + 50) / 100;
    if (lit < 1 && percent > 0) {
        lit = 1;
    }
    if (lit > 0) {
        screen_fill_rect(x + 4, y + 4, lit, h - 8, colour);
    }
}

// The "BATTERY LOW" strip, or the rows given back.
static void show_strip(bool show)
{
    media_lock();
    screen_keep_top(0);
    if (show) {
        screen_fill_rect(0, 0, BOARD_LCD_WIDTH, BATTERY_LOW_ROWS, AMBER);
#if CONFIG_ESPER_WIFI_UPDATE
        draw_text("BATTERY LOW", 0, 1, BOARD_LCD_WIDTH, 2, BLACK, AMBER);
#endif
        screen_keep_top(BATTERY_LOW_ROWS);
        ESP_LOGW(TAG, "battery low (%d%%): the strip is up", s_battery.percent);
    } else {
        atomic_store(&s_uncovered, true); // the main loop draws what was under it
        ESP_LOGI(TAG, "the battery low strip is down");
    }
    s_strip = show;
    media_unlock();
}

void battery_draw_badge(void)
{
    int percent = battery_percent();
    if (percent < 0) {
        return;
    }
    bool charging = battery_charging();
    // Across the join card's top, on black: the battery and its percent, centred.
    char text[32];
    snprintf(text, sizeof(text), "%d%%%s", percent, charging ? " CHARGING" : "");
    const int icon_w = 22, icon_h = BATTERY_BADGE_H, gap = 6, scale = 2;
    screen_fill_rect(0, BATTERY_BADGE_Y, BOARD_LCD_WIDTH, BATTERY_BADGE_H, BLACK);
    uint16_t colour = charging ? GREEN : percent <= BATTERY_LOW_PERCENT ? AMBER : WHITE;
#if CONFIG_ESPER_WIFI_UPDATE
    int text_w = wu_text_width(text, scale);
    int icon_room = icon_w + 3 + gap;
    bool icon = icon_room + text_w <= BOARD_LCD_WIDTH - 4; // "100% CHARGING" goes without
    int x = (BOARD_LCD_WIDTH - (icon ? icon_room : 0) - text_w) / 2;
    if (icon) {
        draw_icon(x, BATTERY_BADGE_Y, icon_w, icon_h, percent, colour, GREY, BLACK);
        x += icon_room;
    }
    draw_text(text, x, BATTERY_BADGE_Y, text_w, scale, colour, BLACK);
#else
    draw_icon((BOARD_LCD_WIDTH - icon_w) / 2, BATTERY_BADGE_Y, icon_w, icon_h, percent, colour, GREY, BLACK);
#endif
}

void battery_sleep(void)
{
    screen_keep_top(0);
    if (!s_ready) {
        return;
    }
    divider(false);
    gpio_hold_en(BOARD_PIN_BATT_ADC_EN); // asleep, the pin lets go: hold it off
}

#endif
