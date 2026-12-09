// See usb_update.h.
#include "usb_update.h"

#include <string.h>
#include "board.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "media.h"
#include "usb_port.h"
#include "usb_update_core.h"
#include "version.h"
#include "wifi_update.h"

static const char *TAG = "update";

static uint32_t s_total; // bytes of the update taken by usb_update_line, 0 when none
static uu_parser_t s_parser; // 4 KB: not on the commands task's stack

void usb_update_say_version(void)
{
    ESP_LOGI(TAG, "@version %s %s", ESPER_FIRMWARE_VERSION, BOARD_ID);
}

bool usb_update_line(const char *line)
{
    char board[UU_BOARD_MAX], sig[UU_SIG_HEX + 1];
    uint32_t size = 0;
    s_total = 0;
    if (!uu_parse_command(line, board, &size, sig)) {
        ESP_LOGW(TAG, "@failed command");
        return false;
    }
    if (wifi_update_begin(board, sig, size)) {
        return false; // it said why
    }
    s_total = size;
    return true;
}

void usb_update_receive(void)
{
    uint32_t total = s_total;
    s_total = 0;
    if (!total) {
        return;
    }
    uu_reset(&s_parser);
    uint32_t got = 0;
    uint16_t expected = 0;
    uint8_t buf[256];
    int64_t last = esp_timer_get_time();
    const char *why = NULL;
    // As over Wi-Fi: nothing else draws, or reads the pictures, while it arrives.
    media_lock();
    ESP_LOGI(TAG, "@ready %d", UU_CHUNK_MAX);
    while (got < total && !why) {
        int n = usb_port_read(buf, sizeof(buf), pdMS_TO_TICKS(50));
        int64_t now = esp_timer_get_time();
        if (n <= 0) {
            if (uu_partial(&s_parser) && now - last > UU_GAP_MS * 1000LL) {
                uu_reset(&s_parser); // cut short: it comes again whole
            }
            if (now - last > UU_GIVE_UP_MS * 1000LL) {
                why = "lost";
            }
            continue;
        }
        last = now;
        size_t at = 0;
        while (at < (size_t)n && got < total && !why) {
            size_t used = 0;
            uint16_t seq = 0, len = 0;
            const uint8_t *data = NULL;
            uu_result_t r = uu_feed(&s_parser, buf + at, (size_t)n - at, &used, &seq, &data, &len);
            at += used;
            if (r == UU_BAD) {
                ESP_LOGW(TAG, "@nak %u", expected);
            } else if (r == UU_FRAME) {
                uu_step_t step = uu_step(expected, seq);
                if (step == UU_WRITE) {
                    if (len > total - got) {
                        why = "size";
                    } else if (wifi_update_write(data, len) != ESP_OK) {
                        why = "flash";
                    } else {
                        got += len;
                        expected++;
                        ESP_LOGI(TAG, "@ack %u", seq);
                    }
                } else if (step == UU_REPEAT) {
                    ESP_LOGI(TAG, "@ack %u", seq);
                } else {
                    ESP_LOGW(TAG, "@nak %u", expected);
                }
            }
        }
    }
    media_unlock();
    if (why) {
        wifi_update_abort(why);
        return;
    }
    if (wifi_update_end()) {
        return; // it said why
    }
    vTaskDelay(pdMS_TO_TICKS(500)); // "@updated" gets home first
    esp_restart();
}
