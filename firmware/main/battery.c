// See battery.h.
#include "battery.h"
#include "board.h"

#ifndef BOARD_PIN_BATT_ADC

void battery_start(void) {}
void battery_poll(void) {}
int battery_percent(void) { return -1; }
bool battery_present(void) { return false; }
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
#include "nvs.h"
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
// The strip across the top (battery_core.h).
typedef battery_strip_t strip_t;
#define STRIP_NONE BATTERY_STRIP_NONE
#define STRIP_LOW BATTERY_STRIP_LOW
#define STRIP_CHARGING BATTERY_STRIP_CHARGING
static strip_t s_strip;
static int s_strip_percent;  // the percent the charging strip's battery shows

// The battery run: how long it has run on battery since it was last unplugged,
// and its voltage every 5 minutes, kept in NVS so a reset or the sleep button
// doesn't lose it, and read back in the log at start-up (how long a charge
// lasts, and the curve it ran down). A save takes a few milliseconds every 5
// minutes: next to nothing beside the screen and Wi-Fi.
#define RUN_SAVE_MS (5 * 60 * 1000) // saved, and a point of the curve, this often while on battery
#define RUN_POINTS 144              // 12 hours of points
#define RUN_PER_LINE 12             // points on each line of the log
typedef struct {
    uint32_t minutes;   // on battery, awake
    uint16_t start_mv;  // smoothed, when it was unplugged
    uint16_t last_mv;   // smoothed, when last saved
    uint8_t ended;      // RUN_* below
    uint8_t spare;
    uint16_t points;    // in `curve`
    uint16_t curve[RUN_POINTS]; // smoothed mV: at the start, then every RUN_SAVE_MS
} run_t;
enum { RUN_GOING = 0, RUN_EMPTY = 1, RUN_USB = 2 };
static run_t s_run;
static bool s_have_run;     // s_run holds a run (from NVS, or started now)
static bool s_running;      // counting now
static uint32_t s_run_from; // now_ms() when this boot's count started
static uint32_t s_run_base; // minutes counted before it
static uint32_t s_run_saved;
static bool s_was_usb;      // the last reading was on USB
// Read by the web server's task too.
static atomic_int s_percent = -1;   // as shown: read, or worked out while charging
static atomic_bool s_present;       // a battery is there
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

static void run_save(void)
{
    nvs_handle_t h;
    if (nvs_open("battery", NVS_READWRITE, &h) != ESP_OK) {
        return;
    }
    nvs_set_blob(h, "run", &s_run, sizeof(s_run));
    nvs_commit(h);
    nvs_close(h);
}

static void run_load(void)
{
    nvs_handle_t h;
    size_t size = sizeof(s_run);
    s_have_run = false;
    if (nvs_open("battery", NVS_READONLY, &h) == ESP_OK) {
        s_have_run = nvs_get_blob(h, "run", &s_run, &size) == ESP_OK && size == sizeof(s_run);
        nvs_close(h);
    }
    if (!s_have_run) {
        return;
    }
    static const char *const how[] = {"still going (reset or woken on battery)", "ended by \"Battery empty\"",
                                      "ended by plugging in USB"};
    ESP_LOGI(TAG, "@run last battery run: %lu min (%luh %02lum) on battery, %u -> %u mV, %s",
             (unsigned long)s_run.minutes, (unsigned long)s_run.minutes / 60, (unsigned long)s_run.minutes % 60,
             s_run.start_mv, s_run.last_mv, s_run.ended <= RUN_USB ? how[s_run.ended] : "?");
    // The curve, a line of the log for each hour: "@run curve 60 min: 3990 3981 ..." (mV, 5 min apart).
    int points = s_run.points < RUN_POINTS ? s_run.points : RUN_POINTS;
    for (int i = 0; i < points; i += RUN_PER_LINE) {
        char line[RUN_PER_LINE * 6 + 1];
        int at = 0;
        for (int j = i; j < points && j < i + RUN_PER_LINE; j++) {
            at += snprintf(line + at, sizeof(line) - at, " %u", s_run.curve[j]);
        }
        ESP_LOGI(TAG, "@run curve %d min:%s", i * (RUN_SAVE_MS / 60000), line);
    }
}

// Adds a point to the curve, if there's room.
static void run_point(uint16_t mv)
{
    if (s_run.points < RUN_POINTS) {
        s_run.curve[s_run.points++] = mv;
    }
}

// Keeps the run up to date with this reading: starts one when unplugged,
// counts while on battery, ends it on USB or when empty.
static void run_step(battery_event_t event, uint32_t now)
{
    bool usb = s_battery.charging;
    uint16_t mv = (uint16_t)battery_mv(&s_battery);
    if (usb) {
        if (s_running) {
            s_running = false;
            s_run.minutes = s_run_base + (now - s_run_from) / 60000;
            s_run.last_mv = mv;
            s_run.ended = RUN_USB;
            run_save();
            ESP_LOGI(TAG, "@run plugged in after %lu min on battery", (unsigned long)s_run.minutes);
        }
        s_was_usb = true;
        return;
    }
    if (!s_running) {
        if (s_was_usb || !s_have_run) {
            // Unplugged (or the first run ever): a new run.
            s_run = (run_t){.start_mv = mv, .last_mv = mv, .ended = RUN_GOING};
            run_point(mv);
            s_have_run = true;
            s_run_base = 0;
            ESP_LOGI(TAG, "@run on battery from %u mV: counting", mv);
        } else if (s_run.ended == RUN_GOING) {
            s_run_base = s_run.minutes; // reset or woken mid-run: carry on
            ESP_LOGI(TAG, "@run carrying on from %lu min", (unsigned long)s_run_base);
        } else {
            s_was_usb = false;
            return; // the last run ended (and isn't plugged in since): keep it to read
        }
        s_running = true;
        s_run_from = s_run_saved = now;
        run_save();
    }
    s_was_usb = false;
    s_run.minutes = s_run_base + (now - s_run_from) / 60000;
    s_run.last_mv = mv;
    if (event == BATTERY_EMPTY) {
        s_run.ended = RUN_EMPTY;
        s_running = false;
        run_point(mv); // the end, wherever it falls
        run_save();
        ESP_LOGW(TAG, "@run empty after %lu min (%luh %02lum) on battery, from %u mV", (unsigned long)s_run.minutes,
                 (unsigned long)s_run.minutes / 60, (unsigned long)s_run.minutes % 60, s_run.start_mv);
    } else if (now - s_run_saved >= RUN_SAVE_MS) {
        s_run_saved += RUN_SAVE_MS; // on the 5-minute marks, however late the reading
        run_point(mv);
        run_save();
    }
}

// ---- While charging (battery_core.h) ----
// On USB the percent is worked out from the last one read on battery and the
// time on USB. Kept in NVS, so a reset while charging carries on, and a
// battery that ran flat starts its charge from 0 %.
#define LEARN_AFTER_MS 60000 // unplugged this long, the reading is the battery's again: learn from it
#define NO_PERCENT 255
typedef struct {
    uint8_t last;     // the percent last read on battery, NO_PERCENT before the first
    uint8_t start;    // the percent this charge started from
    uint8_t rate;     // % an hour, learned from the charges before
    uint8_t on_usb;   // a charge is going
    uint16_t minutes; // on USB, this charge
    uint16_t spare;
} charge_t;
static charge_t s_charge;
static bool s_usb_counting;   // counting this boot's time on USB
static uint32_t s_usb_from, s_usb_base, s_charge_saved;
static bool s_learn;          // waiting to read the real percent after a charge
static uint32_t s_unplugged_at;
static uint8_t s_learn_start;
static uint16_t s_learn_minutes;

static void charge_save(uint32_t now)
{
    s_charge_saved = now;
    nvs_handle_t h;
    if (nvs_open("battery", NVS_READWRITE, &h) != ESP_OK) {
        return;
    }
    nvs_set_blob(h, "charge", &s_charge, sizeof(s_charge));
    nvs_commit(h);
    nvs_close(h);
}

static void charge_load(void)
{
    nvs_handle_t h;
    size_t size = sizeof(s_charge);
    bool have = false;
    if (nvs_open("battery", NVS_READONLY, &h) == ESP_OK) {
        have = nvs_get_blob(h, "charge", &s_charge, &size) == ESP_OK && size == sizeof(s_charge);
        nvs_close(h);
    }
    if (!have) {
        s_charge = (charge_t){.last = NO_PERCENT, .start = NO_PERCENT, .rate = BATTERY_RATE_START};
    }
    if (s_charge.rate < BATTERY_RATE_MIN || s_charge.rate > BATTERY_RATE_MAX) {
        s_charge.rate = BATTERY_RATE_START;
    }
    if (s_charge.last == NO_PERCENT) {
        ESP_LOGI(TAG, "@charge charges at %u%% an hour%s; never read on battery yet", s_charge.rate,
                 have ? "" : " (a guess until a charge is timed)");
    } else {
        ESP_LOGI(TAG, "@charge charges at %u%% an hour%s; last on battery %u%%", s_charge.rate,
                 have ? "" : " (a guess until a charge is timed)", s_charge.last);
    }
}

// Keeps the charge up to date with this reading. Returns the percent to show:
// read on battery, worked out on USB, or -1 on USB with nothing to start from.
static int charge_step(battery_event_t event, uint32_t now)
{
    if (s_battery.charging) {
        if (!s_usb_counting) {
            s_usb_counting = true;
            s_learn = false;
            s_usb_from = now;
            if (s_charge.on_usb) {
                s_usb_base = s_charge.minutes; // reset while charging: carry on
                if (s_charge.start == NO_PERCENT) {
                    ESP_LOGI(TAG, "@charge carrying on: %u min, the percent not known yet", s_charge.minutes);
                } else {
                    ESP_LOGI(TAG, "@charge carrying on: %u min from %u%%", s_charge.minutes, s_charge.start);
                }
            } else {
                s_charge.on_usb = 1;
                s_charge.start = s_charge.last;
                s_charge.minutes = 0;
                s_usb_base = 0;
                charge_save(now);
                if (s_charge.start == NO_PERCENT) {
                    ESP_LOGI(TAG, "@charge on USB, the percent unknown until it's unplugged once");
                } else {
                    ESP_LOGI(TAG, "@charge on USB from %u%%, %u%% an hour", s_charge.start, s_charge.rate);
                }
            }
        }
        s_charge.minutes = (uint16_t)(s_usb_base + (now - s_usb_from) / 60000);
        if (now - s_charge_saved >= RUN_SAVE_MS) {
            charge_save(now);
        }
        return s_charge.start == NO_PERCENT ? -1
                                            : battery_charge_estimate(s_charge.start, s_charge.minutes, s_charge.rate);
    }

    if (s_usb_counting || s_charge.on_usb) {
        // Unplugged: in a minute the reading says what the charge put in.
        if (s_charge.on_usb && s_charge.start != NO_PERCENT) {
            s_learn = true;
            s_unplugged_at = now;
            s_learn_start = s_charge.start;
            s_learn_minutes = s_charge.minutes;
        }
        ESP_LOGI(TAG, "@charge unplugged after %u min on USB", s_charge.minutes);
        s_usb_counting = false;
        s_charge.on_usb = 0;
        s_charge.last = (uint8_t)s_battery.percent;
        charge_save(now);
    }
    if (s_learn && now - s_unplugged_at >= LEARN_AFTER_MS) {
        s_learn = false;
        int rate = battery_charge_rate(s_learn_start, s_battery.percent, s_learn_minutes);
        if (rate > 0) {
            int was = s_charge.rate;
            s_charge.rate = (uint8_t)((s_charge.rate + rate + 1) / 2); // halfway to what this charge says
            ESP_LOGI(TAG, "@charge %u%% -> %d%% in %u min: %d%% an hour; now %u%% an hour (was %d)", s_learn_start,
                     s_battery.percent, s_learn_minutes, rate, s_charge.rate, was);
        } else {
            ESP_LOGI(TAG, "@charge %u%% -> %d%% in %u min: can't tell the rate from that (too short, or full)",
                     s_learn_start, s_battery.percent, s_learn_minutes);
        }
        s_charge.last = (uint8_t)s_battery.percent;
        charge_save(now);
    }
    if (s_charge.last != s_battery.percent && (now - s_charge_saved >= RUN_SAVE_MS || event == BATTERY_EMPTY)) {
        s_charge.last = (uint8_t)s_battery.percent;
        charge_save(now);
    }
    return s_battery.percent;
}

static void show_strip(strip_t strip);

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
    int shown = charge_step(event, now);
    if (s_battery.charging) {
        // The pin reads the charger, not the battery: the percent is worked out.
        if (shown < 0) {
            ESP_LOGI(TAG, "GPIO %d %d mV x%d = %d mV: on USB, charging, the percent not known yet", BOARD_PIN_BATT_ADC,
                     pin, BOARD_BATT_DIVIDER, mv);
        } else {
            ESP_LOGI(TAG, "GPIO %d %d mV x%d = %d mV: on USB, charging, about %d%% (%u min from %u%%)",
                     BOARD_PIN_BATT_ADC, pin, BOARD_BATT_DIVIDER, mv, shown, s_charge.minutes, s_charge.start);
        }
    } else {
        // Compare `battery` with a multimeter across the battery's leads.
        ESP_LOGI(TAG, "GPIO %d %d mV x%d = battery %d mV, smoothed %d mV: %d%%%s", BOARD_PIN_BATT_ADC, pin,
                 BOARD_BATT_DIVIDER, mv, battery_mv(&s_battery), shown, s_battery.low ? ", low" : "");
    }
    if (shown != atomic_load(&s_percent) || s_battery.charging != atomic_load(&s_charging) || event != BATTERY_NOTHING) {
        atomic_store(&s_changed, true);
    }
    atomic_store(&s_percent, shown);
    atomic_store(&s_charging, s_battery.charging);
    atomic_store(&s_present, true);
    run_step(event, now);
    // The charging strip's battery fills as the worked-out percent climbs.
    strip_t strip = battery_strip(&s_battery);
    if (strip != s_strip || (strip == STRIP_CHARGING && shown != s_strip_percent)) {
        show_strip(strip);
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
    run_load();
    charge_load();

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

bool battery_present(void)
{
    return atomic_load(&s_present);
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

// The strip across the top of whatever shows: "BATTERY LOW" on amber, or a
// battery and "CHARGING" on green, the same size. STRIP_NONE gives the rows
// back, and the main loop draws what was under them.
static void show_strip(strip_t strip)
{
    media_lock();
    screen_keep_top(0);
    if (strip == STRIP_LOW) {
        screen_fill_rect(0, 0, BOARD_LCD_WIDTH, BATTERY_LOW_ROWS, AMBER);
#if CONFIG_ESPER_WIFI_UPDATE
        draw_text("BATTERY LOW", 0, 1, BOARD_LCD_WIDTH, 2, BLACK, AMBER);
#endif
        ESP_LOGW(TAG, "battery low (%d%%): the strip is up", s_battery.percent);
    } else if (strip == STRIP_CHARGING) {
        // A battery filled as far as the percent says (empty while it can't say), then the word.
        const int icon_w = 20, icon_h = BATTERY_LOW_ROWS - 4, gap = 6, scale = 2;
        int percent = battery_percent();
        screen_fill_rect(0, 0, BOARD_LCD_WIDTH, BATTERY_LOW_ROWS, GREEN);
#if CONFIG_ESPER_WIFI_UPDATE
        int text_w = wu_text_width("CHARGING", scale);
        int x = (BOARD_LCD_WIDTH - (icon_w + 3 + gap) - text_w) / 2;
#else
        int x = (BOARD_LCD_WIDTH - icon_w) / 2;
#endif
        draw_icon(x, 2, icon_w, icon_h, percent < 0 ? 0 : percent, BLACK, BLACK, GREEN);
#if CONFIG_ESPER_WIFI_UPDATE
        draw_text("CHARGING", x + icon_w + 3 + gap, 1, text_w, scale, BLACK, GREEN);
#endif
        if (s_strip != STRIP_CHARGING) {
            ESP_LOGI(TAG, "on USB: the charging strip is up");
        }
        s_strip_percent = percent;
    }
    if (strip == STRIP_NONE) {
        atomic_store(&s_uncovered, true); // the main loop draws what was under it
        ESP_LOGI(TAG, "the strip is down");
    } else {
        screen_keep_top(BATTERY_LOW_ROWS);
    }
    s_strip = strip;
    media_unlock();
}

void battery_draw_badge(void)
{
    if (!battery_present()) {
        return;
    }
    int percent = battery_percent();
    bool charging = battery_charging();
    // Across the join card's top, on black: the battery and its percent, centred.
    // Charging, the percent is worked out; with nothing to work from, just "CHARGING".
    char text[32];
    if (percent < 0) {
        snprintf(text, sizeof(text), "CHARGING");
        percent = 0;
    } else {
        snprintf(text, sizeof(text), "%d%%%s", percent, charging ? " CHARGING" : "");
    }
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
