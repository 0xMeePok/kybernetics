// ESPER player for the 1.9-inch ST7789 screen on an ESP32 DevKit.
//
// Shows the picture, GIF or text design in the "media" partition; a design's
// text scrolls and blinks here on the screen (scene.c). The website writes it
// over USB. With Wi-Fi on (ESPER_WIFI, off for now) it can also send over
// Wi-Fi after the first time: it hands the picture to a small page this player
// serves on the home network (web.c). With the link on (ESPER_LINK), the board
// plugged in can pass pictures, firmware and commands to boards it added, by
// radio (link.h). With the screen's own Wi-Fi on (ESPER_WIFI_UPDATE), a phone
// sends pictures, commands and signed firmware through it, with no cable
// (wifi_update.h).
//
// Before anything has been sent, or if what's stored is damaged, the screen
// shows a colour test card, with its own Wi-Fi's name and password on it. With several pictures stored one after another (a
// playlist, see media_format.h), each shows for PLAYLIST_MS, then the next.

#include <stdio.h>
#include "board.h"
#include "esp_check.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "imu.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "media.h"
#include "network.h" // the player's name and version
#include "nvs_flash.h"
#include "screen.h"
#include "serial_cmd.h"
#include "test_card.h"
#if CONFIG_ESPER_WIFI
#include "logbuf.h"
#include "web.h"
#endif
#if CONFIG_ESPER_LINK
#include "link.h"
#endif
#if CONFIG_ESPER_WIFI_UPDATE
#include "wifi_update.h"
#endif

static const char *TAG = "esper";

#define POLL_MS 20         // how often new pictures are checked
#define PLAYLIST_MS 15000  // each picture of a playlist shows this long, then the next

// Waits until `due` (a tick count), or a new picture arrives. Never sleeps
// past `due`, so animation frames start on time.
static void wait_until(TickType_t due)
{
    for (;;) {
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
    test_card_draw();
#if CONFIG_ESPER_WIFI_UPDATE
    wifi_update_draw_join();
#endif
    screen_brightness(100);
    return false;
}

void app_main(void)
{
#if CONFIG_ESPER_WIFI
    logbuf_start(); // so the website can read the log over Wi-Fi (GET /log)
#endif

    // NVS holds the shot counter's count, and the Wi-Fi details with Wi-Fi on.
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
    imu_start(); // before the shot counter opens: it tips with the gyro board if there is one
    ESP_ERROR_CHECK(media_init());
    ESP_LOGI(TAG, "%s %s on a %dx%d screen", ESPER_FIRMWARE_NAME, ESPER_FIRMWARE_VERSION,
             BOARD_LCD_WIDTH, BOARD_LCD_HEIGHT);
    // The website reads this line to check the build matches the board picked there.
    ESP_LOGI(TAG, "board %s: %s, BLK GPIO %d", BOARD_ID, BOARD_NAME, BOARD_LCD_PIN_BL);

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

    uint32_t hold;
    media_lock();
    bool picture = show_stored(&hold);
    media_unlock();
    screen_backlight(true);
    ESP_LOGI(TAG, "backlight on: showing %s", picture ? "the picture" : "the test card");

#if CONFIG_ESPER_WIFI
    ESP_ERROR_CHECK(network_start());
    ESP_ERROR_CHECK(web_start());
#else
    ESP_LOGI(TAG, "Wi-Fi off in this build: send pictures over USB");
#endif
#if CONFIG_ESPER_LINK
    // Without the radio the screen still works on its own.
    err = link_start();
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "radio link didn't start (%s): this screen works on its own", esp_err_to_name(err));
    }
#endif
#if CONFIG_ESPER_WIFI_UPDATE
    wifi_update_start();
#endif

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
                test_card_draw();
#if CONFIG_ESPER_WIFI_UPDATE
                wifi_update_draw_join();
#endif
                screen_brightness(100);
            }
        }
        media_unlock();
    }
}
