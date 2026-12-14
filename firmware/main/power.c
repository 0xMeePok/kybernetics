// See power.h.
#include "power.h"
#include "board.h"

#ifndef BOARD_PIN_SLEEP_BUTTON

void power_start(void) {}
void power_poll(void) {}
void power_sleep(const char *title, const char *line1, const char *line2) {}

#else

#include <stdlib.h>
#include "driver/rtc_io.h"
#include "esp_log.h"
#include "esp_sleep.h"
#include "esp_timer.h"
#include "battery.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "imu.h"
#include "media.h"
#include "power_core.h"
#include "screen.h"
#if CONFIG_ESPER_WIFI_UPDATE
#include "wifi_update_core.h" // its font draws the card
#endif

static const char *TAG = "power";

#define CARD_MS 1000   // "Sleeping" shows at least this long
#define LET_GO_MS 50   // up this long, the button has been let go (not just bounced)
#define LOOK_MS 10     // how often it's looked at while waiting to be let go
#define CARD_BLACK 0x0000
#define CARD_WHITE 0xFFFF
#define CARD_GREY 0x8410

static power_button_t s_button;

static bool pressed(void)
{
    return gpio_get_level(BOARD_PIN_SLEEP_BUTTON) == 0; // pulled up on the board; pressed pulls it low
}

static uint32_t now_ms(void)
{
    return (uint32_t)(esp_timer_get_time() / 1000);
}

static void draw_line(const char *text, int y, int scale, uint16_t colour)
{
#if CONFIG_ESPER_WIFI_UPDATE
    uint16_t *band = malloc(BOARD_LCD_WIDTH * 7 * scale * sizeof(uint16_t));
    if (band) {
        wu_text_render(text, wu_fit_scale(text, scale, BOARD_LCD_WIDTH - 8), colour, CARD_BLACK, band,
                       BOARD_LCD_WIDTH);
        screen_draw(0, y, BOARD_LCD_WIDTH, 7 * scale, band);
        free(band);
    }
#endif
}

void power_sleep(const char *title, const char *line1, const char *line2)
{
    media_lock(); // never let go: nothing else draws from here on
    screen_keep_top(0); // over the "BATTERY LOW" strip too
    screen_fill(CARD_BLACK);
    draw_line(title, 130, 3, CARD_WHITE);
    draw_line(line1, 170, 2, CARD_GREY);
    draw_line(line2, 188, 2, CARD_GREY);
    uint32_t shown = now_ms();

    // Asleep while still held, it would wake straight away: wait until it's let go.
    uint32_t up_since = 0;
    bool up = false;
    for (;;) {
        uint32_t now = now_ms();
        if (pressed()) {
            up = false;
        } else if (!up) {
            up = true;
            up_since = now;
        }
        if (up && now - up_since >= LET_GO_MS && now - shown >= CARD_MS) {
            break;
        }
        vTaskDelay(pdMS_TO_TICKS(LOOK_MS) ?: 1);
    }

    imu_sleep();
    battery_sleep();
    screen_sleep(); // last: it holds the pins set for sleep
    esp_err_t err = esp_sleep_enable_ext0_wakeup(BOARD_PIN_SLEEP_BUTTON, 0);
    if (err != ESP_OK) {
        // Without a way to wake, sleeping would need the battery switch: start again instead.
        ESP_LOGE(TAG, "can't wake on GPIO %d (%s): restarting instead", BOARD_PIN_SLEEP_BUTTON, esp_err_to_name(err));
        vTaskDelay(pdMS_TO_TICKS(50));
        esp_restart();
    }
    ESP_LOGI(TAG, "asleep");
    vTaskDelay(pdMS_TO_TICKS(50)); // the log out first
    esp_deep_sleep_start();
}

void power_start(void)
{
    // After waking, the pin is still set up for the wake: make it a plain input
    // again. It has no pull-up of its own (GPIO 34 to 39); the board's holds it high.
    rtc_gpio_deinit(BOARD_PIN_SLEEP_BUTTON);
    gpio_config_t io = {
        .pin_bit_mask = 1ULL << BOARD_PIN_SLEEP_BUTTON,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&io);
    power_button_init(&s_button);
    if (esp_sleep_get_wakeup_causes() & (1UL << ESP_SLEEP_WAKEUP_EXT0)) {
        ESP_LOGI(TAG, "woke up: the button on GPIO %d was pressed", BOARD_PIN_SLEEP_BUTTON);
    }
    ESP_LOGI(TAG, "hold the button on GPIO %d for %d s to sleep", BOARD_PIN_SLEEP_BUTTON, POWER_HOLD_MS / 1000);
}

void power_poll(void)
{
    if (power_button_step(&s_button, pressed(), now_ms())) {
        ESP_LOGI(TAG, "button held: going to sleep (press it again to wake)");
        power_sleep("Sleeping", "Press again", "to wake");
    }
}

#endif
