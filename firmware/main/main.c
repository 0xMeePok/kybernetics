// ESPER player for the 1.9-inch ST7789 screen on an ESP32 DevKit.
//
// Shows the picture, GIF or text design in the "media" partition; a design's
// text scrolls and blinks here on the screen (scene.c). The website writes it
// over the screen's own Wi-Fi (ESPER_WIFI_UPDATE, on by default), where a
// phone sends pictures, commands and signed firmware with no cable
// (wifi_update.h), or over USB. The radio between boards (ESPER_LINK, link.h)
// is for Proximity (near.h).
//
// Every start-up shows the join card first for JOIN_CARD_MS: a colour test card
// with the screen's own Wi-Fi name, password and QR code, so a phone can always
// find the screen again by switching it off and on. Then what was sent shows;
// before anything has been sent, or if what's stored is damaged, the join card
// stays.
// On a T-Display, holding its right button for 2 seconds puts it to sleep
// until the button is pressed again (power.h). It reads its battery too
// (battery.h): the join card shows the percent, an orange "BATTERY LOW" strip
// sits across the top at 20 % or less (a green "CHARGING" one on USB), and a
// nearly flat battery puts it to sleep.
// With several pictures stored one after another (a playlist, see
// media_format.h), each shows for PLAYLIST_MS, then the next.

#include <stdio.h>
#include "battery.h"
#include "board.h"
#include "esp_check.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_system.h"
#include "imu.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "media.h"
#include "version.h"
#include "nvs_flash.h"
#include "power.h"
#include "screen.h"
#include "serial_cmd.h"
#include "test_card.h"
#if CONFIG_ESPER_LINK
#include "link.h"
#endif
#if CONFIG_ESPER_WIFI_UPDATE
#include "wifi_update.h"
#endif

static const char *TAG = "esper";

#define POLL_MS 20         // how often new pictures are checked
#define PLAYLIST_MS 15000  // each picture of a playlist shows this long, then the next
#define JOIN_CARD_MS 3000  // every start-up shows the join card this long first

// Waits until `due` (a tick count), or a new picture arrives. Never sleeps
// past `due`, so animation frames start on time.
static void wait_until(TickType_t due)
{
    for (;;) {
        power_poll(); // a long press of the sleep button (power.h) sleeps from here
        battery_poll(); // and so does a nearly flat battery (battery.h)
        if (media_has_changed()) {
            return;
        }
        TickType_t left = due - xTaskGetTickCount();
        if (left == 0 || left > portMAX_DELAY / 2) { // reached, or already past
            return;
        }
        imu_poll(); // nothing is drawing now
        TickType_t step = pdMS_TO_TICKS(POLL_MS) ?: 1;
        vTaskDelay(left < step ? left : step);
    }
}

// Draws the stored picture, or the test card if there isn't a usable one.
// Returns true when a picture is showing; `hold_ms` gets how long to wait
// before the next animation frame (0 for a still picture). Call with the media
// lock held.
// Which picture of a playlist is showing, of how many.
static int s_index;
static int s_count;

// The test card and the join card over it, with the battery if it can say.
static void draw_join_card(void)
{
    test_card_draw();
#if CONFIG_ESPER_WIFI_UPDATE
    wifi_update_draw_join();
#endif
    battery_draw_badge();
    screen_brightness(100);
}

static const char *start_reason(esp_reset_reason_t r)
{
    switch (r) {
    // On an ESP32 the reset button and a USB reset look like switching on.
    case ESP_RST_POWERON:
    case ESP_RST_EXT: return "switched on, the reset button, or a reset over USB";
    case ESP_RST_SW: return "restarted by the player (an update or a command)";
    case ESP_RST_PANIC: return "after a crash";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT: return "after a watchdog (something hung)";
    case ESP_RST_DEEPSLEEP: return "woken from sleep";
    case ESP_RST_BROWNOUT: return "after a brownout (the supply dipped)";
    default: return "for another reason";
    }
}

static bool show_stored(uint32_t *hold_ms)
{
    *hold_ms = 0;
    esp_err_t err = media_load_at(s_index);
    if (err == ESP_ERR_NOT_FOUND && s_index > 0) {
        s_index = 0; // the playlist got shorter: start again from the first
        err = media_load_at(0);
    }
    if (err == ESP_OK && media_show(hold_ms) == ESP_OK) {
        screen_brightness(media_brightness()); // a design may dim the screen
        s_count = media_count();
        return true;
    }
    s_count = 0;
    if (err == ESP_ERR_NOT_FOUND) {
        ESP_LOGI(TAG, "no picture yet: showing the test card");
    } else {
        ESP_LOGW(TAG, "stored picture not usable (%s): showing the test card", esp_err_to_name(err));
    }
    draw_join_card();
    return false;
}

void app_main(void)
{
    // NVS holds the shot counter's count, the screen's Wi-Fi and its paired boards.
    // If it can't be read (full, a newer format, or left over from another
    // flash layout), start it fresh: the count goes back to the one sent.
    esp_err_t err = nvs_flash_init();
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "settings storage unreadable (%s): starting it fresh", esp_err_to_name(err));
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);

    ESP_ERROR_CHECK(screen_init());
    power_start();
    imu_start(); // before the shot counter opens: it tips with the gyro board if there is one
    ESP_ERROR_CHECK(media_init());
    battery_start(); // before the join card: it shows the battery
    ESP_LOGI(TAG, "%s %s on a %dx%d screen", ESPER_FIRMWARE_NAME, ESPER_FIRMWARE_VERSION,
             BOARD_LCD_WIDTH, BOARD_LCD_HEIGHT);
    // The website reads this line to check the build matches the board picked there.
    ESP_LOGI(TAG, "board %s: %s, BLK GPIO %d", BOARD_ID, BOARD_NAME, BOARD_LCD_PIN_BL);
    // Why it started: a screen that keeps going back to the join card by
    // itself is restarting, and this says what restarted it.
    ESP_LOGI(TAG, "@start %s", start_reason(esp_reset_reason()));

    // Listen for the website before drawing: the clock asks it for the time as
    // soon as it is drawn, and the answer comes back within milliseconds.
    ESP_ERROR_CHECK(serial_cmd_start());
#if CONFIG_ESPER_WIFI_UPDATE
    // Before drawing too: a new screen shows its own Wi-Fi's name and password.
    // And before the radio starts: Wi-Fi's network side has to be there first.
    err = wifi_update_init();
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "Wi-Fi didn't start (%s): use USB", esp_err_to_name(err));
    }
#endif

#if CONFIG_ESPER_WIFI_UPDATE
    // The join card first, every start-up: the backlight comes on with it.
    media_lock();
    draw_join_card();
    media_unlock();
    screen_backlight(true);
    TickType_t join_until = xTaskGetTickCount() + pdMS_TO_TICKS(JOIN_CARD_MS);
    ESP_LOGI(TAG, "showing the join card for %d ms", JOIN_CARD_MS);
#else
    ESP_LOGI(TAG, "no Wi-Fi in this build: send pictures over USB");
#endif
#if CONFIG_ESPER_LINK
    // Without the radio the screen still works on its own.
    err = link_start();
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "radio link didn't start (%s): this screen works on its own", esp_err_to_name(err));
    }
#endif
#if CONFIG_ESPER_WIFI_UPDATE
    // Phones can join while the card shows; a picture sent meanwhile ends it early.
    wifi_update_start();
    wait_until(join_until);
#endif

    uint32_t hold;
    media_lock();
    media_take_changed(); // whatever arrived during the join card is drawn now
    bool picture = show_stored(&hold);
    media_unlock();
    screen_backlight(true);
    ESP_LOGI(TAG, "backlight on: showing %s", picture ? "the picture" : "the test card");

    // Got this far, so this version works: keep it. With rollback on, a new
    // version that crashes before here goes back to the one before.
    esp_ota_mark_app_valid_cancel_rollback();
    const esp_partition_t *running = esp_ota_get_running_partition();
    const esp_partition_t *spare = esp_ota_get_next_update_partition(NULL);
    ESP_LOGI(TAG, "running from %s; %s is free for the next version", running ? running->label : "?",
             spare ? spare->label : "no slot");

    // When the frame now on the screen started drawing. The next frame is due
    // `hold` ms after that, so the time spent decoding and drawing comes out of
    // the frame's delay instead of being added to it.
    TickType_t drawn_at = xTaskGetTickCount();
    TickType_t item_at = drawn_at; // when this picture of a playlist came up
    while (true) {
        // `hold` is how long the frame on the screen stays; 0 means "until
        // something happens" (a still picture or the test card).
        TickType_t now = xTaskGetTickCount();
        TickType_t due = hold ? drawn_at + pdMS_TO_TICKS(hold) : now + (pdMS_TO_TICKS(POLL_MS) ?: 1);
        wait_until(due);
        // Running late (a slow frame): start from now rather than rushing to catch up.
        now = xTaskGetTickCount();
        drawn_at = hold && now - due < pdMS_TO_TICKS(hold) ? due : now;
        media_lock();
        if (media_take_changed()) {
            // A new picture arrived (or a transfer stopped part way).
            s_index = 0;
            picture = show_stored(&hold);
            item_at = now;
        } else if (picture && s_count > 1 && now - item_at >= pdMS_TO_TICKS(PLAYLIST_MS)) {
            // Several pictures stored: the next one, round and round.
            s_index = (s_index + 1) % s_count;
            ESP_LOGI(TAG, "playlist: picture %d of %d", s_index + 1, s_count);
            picture = show_stored(&hold);
            item_at = now;
        } else if (hold && picture) {
            if (media_next_frame(&hold) != ESP_OK) {
                picture = false;
                hold = 0;
                draw_join_card();
            }
        } else if (!picture && battery_take_changed()) {
            battery_draw_badge(); // the join card is showing: its battery is new
        }
        media_unlock();

        if (battery_take_uncovered()) {
            // The strip at the top went (low or charging): draw what was under it, from the start.
            media_lock();
            if (media_take_changed()) {
                s_index = 0; // a new picture came meanwhile
            }
            picture = show_stored(&hold);
            media_unlock();
            drawn_at = item_at = xTaskGetTickCount();
        }
    }
}
