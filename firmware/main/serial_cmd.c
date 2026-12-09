// See serial_cmd.h.
#include "serial_cmd.h"
#include <stdlib.h>
#include <string.h>
#include "esp_check.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "sdkconfig.h"
#include "bottle_screen.h"
#include "clock.h"
#include "imu.h"
#include "shots.h"
#include "usb_port.h"
#if CONFIG_ESPER_LINK
#include "link.h"
#include "near.h"
#endif
#if CONFIG_ESPER_WIFI_UPDATE
#include "usb_update.h"
#include "wifi_update.h"
#endif

static const char *TAG = "shots";

// One place lines come from: the USB cable, or the screen's own page over
// Wi-Fi (POST /serial). Each has its own half-read line.
typedef struct {
    char line[320]; // long enough for "wifi network" with a name and password, each form-encoded
    size_t len;
    bool usb;
} feeder_t;

static feeder_t s_usb = {.usb = true};
#if CONFIG_ESPER_WIFI_UPDATE
static feeder_t s_wifi;
#endif
static SemaphoreHandle_t s_lock; // one command at a time, whichever way it came
static bool s_from_usb;          // the command running now came over USB
#if CONFIG_ESPER_WIFI_UPDATE
static bool s_update_next;       // an update was taken over USB: its frames come next
#endif

static void run(const char *line)
{
    if (strncmp(line, "time ", 5) == 0) {
        // "time MS OFFSET": milliseconds since 1970 (UTC), minutes ahead of UTC.
        char *end = NULL;
        long long ms = strtoll(line + 5, &end, 10);
        if (end && end != line + 5 && ms > 0) {
            clock_set_time(ms, atoi(end));
        }
        return;
    }
#if CONFIG_ESPER_WIFI_UPDATE
    if (strncmp(line, "wifi", 4) == 0 && (line[4] == ' ' || line[4] == '?' || line[4] == '\0')) {
        wifi_update_serial_line(line, s_from_usb);
        return;
    }
    if (strcmp(line, "version?") == 0) {
        usb_update_say_version();
        return;
    }
    if (strncmp(line, "update ", 7) == 0) {
        // Over Wi-Fi, updates come by POST /update.
        if (!s_from_usb) {
            ESP_LOGW("update", "@failed usb-only");
        } else if (usb_update_line(line)) {
            s_update_next = true;
        }
        return;
    }
#endif
    if (strncmp(line, "imu", 3) == 0 && (line[3] == ' ' || line[3] == '?' || line[3] == '\0')) {
        imu_serial_line(line);
        return;
    }
    if (strncmp(line, "bottle ", 7) == 0) {
        const char *what = line + 7;
        if (!bottle_showing()) {
            ESP_LOGW("bottle", "not showing Spin the Bottle: send it from the Bottle page first");
        } else if (strcmp(what, "spin") == 0) {
            bottle_request_spin();
        } else if (strcmp(what, "truth") == 0 || strcmp(what, "dare") == 0) {
            bottle_request_choose(what[0] == 'd');
        }
        return;
    }
    if (strncmp(line, "shots", 5) != 0) {
        return;
    }
    const char *rest = line + 5;
    while (*rest == ' ') {
        rest++;
    }
    if (!shots_showing()) {
        ESP_LOGW(TAG, "not showing the shot counter: send it from the Shots page first");
        return;
    }
    if (*rest == '?') {
        shots_request_report();
    } else if (*rest >= '0' && *rest <= '9') {
        shots_request_count(atoi(rest));
    } else if (strncmp(rest, "drink ", 6) == 0) {
        shots_request_drink(atoi(rest + 6));
    } else if (strncmp(rest, "turn ", 5) == 0) {
        shots_request_turn(atoi(rest + 5));
    } else if (strncmp(rest, "place ", 6) == 0) {
        shots_request_place(atoi(rest + 6));
    }
}

static void feed_byte(feeder_t *f, uint8_t byte)
{
    if (byte == '\n' || byte == '\r') {
        f->line[f->len] = '\0';
        size_t len = f->len;
        f->len = 0;
        if (!len) {
            return;
        }
        s_from_usb = f->usb;
#if CONFIG_ESPER_LINK
        if (strncmp(f->line, "link", 4) == 0 && (f->line[4] == ' ' || f->line[4] == '?' || f->line[4] == '\0')) {
            link_serial_line(f->line);
            return;
        }
        if (strncmp(f->line, "near", 4) == 0 && (f->line[4] == ' ' || f->line[4] == '?' || f->line[4] == '\0')) {
            near_serial_line(f->line);
            return;
        }
#endif
        run(f->line);
        return;
    }
    // Anything else that isn't text starts the line over.
    // Bytes from 0x80 up are UTF-8, as in a board's name.
    if (byte < 0x20 || byte == 0x7F || f->len >= sizeof(f->line) - 1) {
        f->len = 0;
        return;
    }
    f->line[f->len++] = (char)byte;
}

static void feed(feeder_t *f, const uint8_t *data, size_t n)
{
    if (s_lock) {
        xSemaphoreTake(s_lock, portMAX_DELAY);
    }
    for (size_t i = 0; i < n; i++) {
        feed_byte(f, data[i]);
    }
    if (s_lock) {
        xSemaphoreGive(s_lock);
    }
}

#if CONFIG_ESPER_WIFI_UPDATE
void serial_cmd_wifi(const uint8_t *data, size_t len)
{
    feed(&s_wifi, data, len);
}
#endif

static void listen(void *arg)
{
    uint8_t buf[256];
    for (;;) {
        int n = usb_port_read(buf, sizeof(buf), pdMS_TO_TICKS(50));
        if (n > 0) {
            feed(&s_usb, buf, (size_t)n);
        }
#if CONFIG_ESPER_WIFI_UPDATE
        if (s_update_next) {
            // Its frames come straight off the port from here; commands over Wi-Fi still work.
            s_update_next = false;
            s_usb.len = 0;
            usb_update_receive();
        }
#endif
    }
}

esp_err_t serial_cmd_start(void)
{
    s_lock = xSemaphoreCreateMutex();
    ESP_RETURN_ON_FALSE(s_lock, ESP_ERR_NO_MEM, TAG, "no memory");
    ESP_RETURN_ON_ERROR(usb_port_start(4096), TAG, "usb");
    ESP_RETURN_ON_FALSE(xTaskCreate(listen, "commands", 6144, NULL, 5, NULL) == pdPASS, ESP_ERR_NO_MEM, TAG,
                        "no task");
    return ESP_OK;
}
