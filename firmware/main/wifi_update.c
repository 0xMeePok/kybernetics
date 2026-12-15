// See wifi_update.h.
#include "wifi_update.h"

#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include "battery.h"
#include "board.h"
#include "esp_app_desc.h"
#include "esp_check.h"
#include "esp_event.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_ota_ops.h"
#include "esp_random.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "logbuf.h"
#include "lwip/sockets.h"
#include "media.h"
#include "version.h"
#include "nvs.h"
#include "psa/crypto.h"
#include "screen.h"
#include "serial_cmd.h"
#include "update_key.h"
#include "wifi_update_core.h"

static const char *TAG = "wifi";

extern const char update_html_start[] asm("_binary_update_html_start");
extern const char update_html_end[] asm("_binary_update_html_end");

#define NVS_SPACE "wifiup"
#define HOME_CHANNEL 1 // the radio link's (CHANNEL in link.c), when not on a network
#define GUESTS_MAX 3
#define TICK_MS 200
#define RETRY_FIRST_US (10LL * 1000 * 1000)  // a network that turned the screen away is tried again after this,
#define RETRY_MOST_US (300LL * 1000 * 1000)  // doubling each time up to this
#define SAVED_JOIN_US (1500LL * 1000)        // after POST /network, the answer gets home before the channel moves
#define BODY_MAX 4096
#define SIG_LEN 64 // ECDSA P-256: r and s
#define HELLO_EVERY_US (5LL * 1000 * 1000) // on the network, each screen says hello this often
#define SCREENS_JSON_MAX 3072

static httpd_handle_t s_server;
static TaskHandle_t s_task;
static char s_own_name[16];                       // "ESPER-A1B2C3"
static char s_hostname[16];                       // "esper-a1b2c3"
static char s_own_password[WU_PASSWORD_LEN + 1];  // made once, kept in NVS
static char s_ssid[33], s_password[65];           // the network saved for Boards

static volatile wu_net_t s_net = WU_NET_NONE;
static volatile wu_problem_t s_problem;
static volatile int s_guests;
static char s_address[16];             // on the network
static esp_netif_t *s_ap_netif;        // its own Wi-Fi
static esp_netif_t *s_sta_netif;       // on the network
static int s_hello_sock = -1;          // hellos to and from the other screens on the network
static int64_t s_hello_at_us;          // when to say hello next
static wu_peers_t s_peers;             // the screens heard on the network
static SemaphoreHandle_t s_peers_lock;
static volatile int64_t s_join_at_us;  // when to try the network (again); 0: not waiting to
static int s_tries;
static volatile bool s_go_home;        // off the network: back on the radio link's channel when free
static volatile bool s_busy;           // an update or a picture arriving
static volatile bool s_restart;

// ---- Settings ----

static void load(void)
{
    nvs_handle_t h;
    if (nvs_open(NVS_SPACE, NVS_READWRITE, &h) != ESP_OK) {
        // Without settings, a password for now: better than an open network.
        uint8_t r[WU_PASSWORD_LEN];
        esp_fill_random(r, sizeof(r));
        wu_password(r, s_own_password);
        return;
    }
    size_t n = sizeof(s_own_password);
    if (nvs_get_str(h, "own_pw", s_own_password, &n) != ESP_OK || strlen(s_own_password) != WU_PASSWORD_LEN) {
        uint8_t r[WU_PASSWORD_LEN];
        esp_fill_random(r, sizeof(r));
        wu_password(r, s_own_password);
        nvs_set_str(h, "own_pw", s_own_password);
        nvs_commit(h);
    }
    n = sizeof(s_ssid);
    if (nvs_get_str(h, "ssid", s_ssid, &n) != ESP_OK) {
        s_ssid[0] = '\0';
    }
    n = sizeof(s_password);
    if (nvs_get_str(h, "password", s_password, &n) != ESP_OK) {
        s_password[0] = '\0';
    }
    nvs_close(h);
}

static void save_network(void)
{
    nvs_handle_t h;
    if (nvs_open(NVS_SPACE, NVS_READWRITE, &h) != ESP_OK) {
        ESP_LOGW(TAG, "can't save the network");
        return;
    }
    if (s_ssid[0]) {
        nvs_set_str(h, "ssid", s_ssid);
        nvs_set_str(h, "password", s_password);
    } else {
        nvs_erase_key(h, "ssid");
        nvs_erase_key(h, "password");
    }
    nvs_commit(h);
    nvs_close(h);
}

// ---- What the website reads ----

static const char *problem_word(wu_problem_t p)
{
    return p == WU_PROBLEM_PASSWORD ? "password" : p == WU_PROBLEM_NOT_FOUND ? "not-found" : "no-answer";
}

static void say_network(void)
{
    switch (s_net) {
    case WU_NET_NONE:
        ESP_LOGI(TAG, "@network none");
        break;
    case WU_NET_JOINING:
        ESP_LOGI(TAG, "@network joining %s", s_ssid);
        break;
    case WU_NET_JOINED:
        ESP_LOGI(TAG, "@network joined %s", s_address);
        break;
    case WU_NET_FAILED:
        ESP_LOGW(TAG, "@network failed %s", problem_word(s_problem));
        break;
    case WU_NET_PAUSED:
        ESP_LOGI(TAG, "@network paused");
        break;
    }
}

// ---- The screen ----

static void draw_text(const char *text, int y, int scale, uint16_t colour)
{
    uint16_t *band = malloc(BOARD_LCD_WIDTH * 7 * scale * sizeof(uint16_t));
    if (band) {
        wu_text_render(text, wu_fit_scale(text, scale, BOARD_LCD_WIDTH - 8), colour, WU_BLACK, band, BOARD_LCD_WIDTH);
        screen_draw(0, y, BOARD_LCD_WIDTH, 7 * scale, band);
        free(band);
    }
}

static void draw_bar(uint32_t done, uint32_t total)
{
    int w = BOARD_LCD_WIDTH - 2 * WU_BAR_X;
    int lit = total ? (int)((uint64_t)w * done / total) : 0;
    screen_fill_rect(WU_BAR_X, WU_BAR_Y, w, WU_BAR_H, 0x4208); // dark grey track
    if (lit > 0) {
        screen_fill_rect(WU_BAR_X, WU_BAR_Y, lit, WU_BAR_H, WU_AMBER);
    }
}

// The QR code a phone's camera joins the screen's Wi-Fi with: dark modules on
// a white square, its light border included, centred at `y`.
static void draw_qr(int y)
{
    char text[WU_QR_MAX_TEXT + 1];
    static uint8_t modules[WU_QR_SIZE * WU_QR_SIZE];
    if (!wu_wifi_qr_text(s_own_name, s_own_password, text, sizeof(text)) || wu_qr(text, -1, modules) < 0) {
        return;
    }
    int x = (BOARD_LCD_WIDTH - WU_QR_PIXELS) / 2;
    screen_fill_rect(x, y, WU_QR_PIXELS, WU_QR_PIXELS, WU_WHITE);
    int left = x + WU_QR_QUIET * WU_QR_SCALE, top = y + WU_QR_QUIET * WU_QR_SCALE;
    for (int row = 0; row < WU_QR_SIZE; row++) {
        for (int col = 0; col < WU_QR_SIZE;) { // one rectangle for each run of dark modules
            int run = 0;
            while (col + run < WU_QR_SIZE && modules[row * WU_QR_SIZE + col + run]) {
                run++;
            }
            if (run) {
                screen_fill_rect(left + col * WU_QR_SCALE, top + row * WU_QR_SCALE, run * WU_QR_SCALE, WU_QR_SCALE, WU_BLACK);
            }
            col += run ? run : 1;
        }
    }
}

void wifi_update_draw_join(void)
{
    // With a battery, its line goes at the top (battery_draw_badge) and the rest moves down.
    const int top = battery_present() ? BATTERY_BADGE_Y + BATTERY_BADGE_H + 6 : 16;
    wu_line_t lines[5];
    int n = wu_join_lines(s_own_name, s_own_password, BOARD_LCD_WIDTH, top, lines, 5);
    screen_fill_rect(0, 8, BOARD_LCD_WIDTH, top - 8 + WU_JOIN_HEIGHT, WU_BLACK);
    for (int i = 0; i < n; i++) {
        draw_text(lines[i].text, lines[i].y, lines[i].scale, lines[i].colour);
    }
    draw_qr(top + WU_JOIN_QR_Y);
}

// ---- The radio ----

static void join(void)
{
    wifi_config_t sta = {0};
    strlcpy((char *)sta.sta.ssid, s_ssid, sizeof(sta.sta.ssid));
    strlcpy((char *)sta.sta.password, s_password, sizeof(sta.sta.password));
    s_join_at_us = 0;
    s_problem = WU_PROBLEM_NONE;
    s_address[0] = '\0';
    esp_wifi_disconnect();
    if (esp_wifi_set_config(WIFI_IF_STA, &sta) != ESP_OK || esp_wifi_connect() != ESP_OK) {
        s_net = WU_NET_FAILED;
        s_problem = WU_PROBLEM_NO_ANSWER;
    } else {
        s_net = WU_NET_JOINING;
    }
    say_network();
}

static void retry_later(void)
{
    int64_t wait = RETRY_FIRST_US << (s_tries < 5 ? s_tries : 5);
    s_join_at_us = esp_timer_get_time() + (wait < RETRY_MOST_US ? wait : RETRY_MOST_US);
    s_tries++;
}

static wu_problem_t problem_for(uint8_t reason)
{
    switch (reason) {
    case WIFI_REASON_NO_AP_FOUND:
    case WIFI_REASON_NO_AP_FOUND_W_COMPATIBLE_SECURITY:
    case WIFI_REASON_NO_AP_FOUND_IN_AUTHMODE_THRESHOLD:
    case WIFI_REASON_NO_AP_FOUND_IN_RSSI_THRESHOLD:
        return WU_PROBLEM_NOT_FOUND;
    case WIFI_REASON_AUTH_FAIL:
    case WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT:
    case WIFI_REASON_HANDSHAKE_TIMEOUT:
    case WIFI_REASON_MIC_FAILURE:
        return WU_PROBLEM_PASSWORD;
    default:
        return WU_PROBLEM_NO_ANSWER;
    }
}

static void on_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    if (base == WIFI_EVENT && id == WIFI_EVENT_AP_STACONNECTED) {
        s_guests++;
        // Someone came to the screen's own Wi-Fi: stay on its channel rather
        // than hunt for the network, which would drop them.
        if (s_net == WU_NET_JOINING || s_net == WU_NET_FAILED) {
            s_net = WU_NET_PAUSED;
            s_join_at_us = 0;
            esp_wifi_disconnect();
        }
        ESP_LOGI(TAG, "@guests %d", s_guests);
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_AP_STADISCONNECTED) {
        if (s_guests > 0) {
            s_guests--;
        }
        ESP_LOGI(TAG, "@guests %d", s_guests);
        if (!s_guests && s_net == WU_NET_PAUSED) {
            s_join_at_us = esp_timer_get_time() + RETRY_FIRST_US;
        }
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        if (s_net != WU_NET_JOINING && s_net != WU_NET_JOINED) {
            return;
        }
        const wifi_event_sta_disconnected_t *gone = data;
        if (gone->reason == WIFI_REASON_ASSOC_LEAVE) {
            return; // the screen let go itself, to join again or forget it
        }
        s_problem = problem_for(gone->reason);
        s_net = WU_NET_FAILED;
        s_address[0] = '\0';
        s_go_home = true;
        retry_later();
        say_network();
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        const ip_event_got_ip_t *got = data;
        snprintf(s_address, sizeof(s_address), IPSTR, IP2STR(&got->ip_info.ip));
        s_net = WU_NET_JOINED;
        s_tries = 0;
        s_go_home = false;
        say_network();
    }
}

// ---- The web server ----

// Lets another screen's page on the same network call this one (Boards: the
// website talks to every screen through one screen's page). Only private
// network addresses: never a website on the internet.
static void cors(httpd_req_t *req)
{
    static char origin[48]; // the server answers one request at a time; kept until the reply goes
    if (httpd_req_get_hdr_value_str(req, "Origin", origin, sizeof(origin)) != ESP_OK || !wu_private_origin(origin)) {
        return;
    }
    httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", origin);
    httpd_resp_set_hdr(req, "Access-Control-Expose-Headers", "X-Log-Start, X-Log-Next");
    httpd_resp_set_hdr(req, "Vary", "Origin");
}

// The browser's question before a cross-screen POST.
static esp_err_t preflight(httpd_req_t *req)
{
    cors(req);
    httpd_resp_set_status(req, "204 No Content");
    httpd_resp_set_hdr(req, "Access-Control-Allow-Methods", "GET, POST");
    httpd_resp_set_hdr(req, "Access-Control-Allow-Headers", "Content-Type");
    httpd_resp_set_hdr(req, "Access-Control-Max-Age", "600");
    return httpd_resp_send(req, NULL, 0);
}

static esp_err_t reply(httpd_req_t *req, const char *status, bool ok, const char *message)
{
    cors(req);
    char json[200];
    snprintf(json, sizeof(json), "{\"ok\":%s,\"message\":\"%s\"}", ok ? "true" : "false", message);
    httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_sendstr(req, json);
}

static esp_err_t page(httpd_req_t *req)
{
    httpd_resp_set_type(req, "text/html");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    // EMBED_TXTFILES adds a trailing NUL, which isn't part of the page.
    return httpd_resp_send(req, update_html_start, update_html_end - update_html_start - 1);
}

// Copies `in` into a JSON string body (without the quotes).
static void json_text(char *out, size_t size, const char *in)
{
    size_t o = 0;
    for (; *in && o + 7 < size; in++) {
        unsigned char c = (unsigned char)*in;
        if (c == '"' || c == '\\') {
            out[o++] = '\\';
            out[o++] = (char)c;
        } else if (c < 0x20) {
            o += snprintf(out + o, size - o, "\\u%04x", c);
        } else {
            out[o++] = (char)c;
        }
    }
    out[o] = '\0';
}

// True when the request came over the screen's own Wi-Fi: whoever is on it
// already has its password. Never true over a shared network.
static bool from_own_wifi(httpd_req_t *req)
{
    struct sockaddr_in peer;
    socklen_t size = sizeof(peer);
    esp_netif_ip_info_t ap;
    if (!s_ap_netif || getpeername(httpd_req_to_sockfd(req), (struct sockaddr *)&peer, &size) != 0 ||
        peer.sin_family != AF_INET || esp_netif_get_ip_info(s_ap_netif, &ap) != ESP_OK) {
        return false;
    }
    return (peer.sin_addr.s_addr & ap.netmask.addr) == (ap.ip.addr & ap.netmask.addr);
}

static esp_err_t info(httpd_req_t *req)
{
    static const char *const net[] = {"none", "joining", "joined", "failed", "paused"};
    char ssid[70];
    json_text(ssid, sizeof(ssid), s_ssid);
    // Its own Wi-Fi's password, to a phone on that Wi-Fi only, so the website can keep it.
    char password[32] = "";
    if (from_own_wifi(req)) {
        snprintf(password, sizeof(password), ",\"password\":\"%s\"", s_own_password);
    }
    // The battery, on boards that can read it.
    // While charging the percent is worked out, and may not be known yet: then "charging" alone.
    char battery[40] = "";
    int percent = battery_percent();
    if (battery_present()) {
        int n = percent >= 0 ? snprintf(battery, sizeof(battery), ",\"battery\":%d", percent) : 0;
        snprintf(battery + n, sizeof(battery) - n, ",\"charging\":%s", battery_charging() ? "true" : "false");
    }
    char json[488];
    snprintf(json, sizeof(json),
             "{\"firmware\":\"%s\",\"version\":\"%s\",\"board\":\"%s\",\"hostname\":\"%s\",\"own\":\"%s\"%s,"
             "\"screen\":{\"width\":%d,\"height\":%d},\"capacity\":%lu,\"network\":\"%s\",\"networkName\":\"%s\","
             "\"address\":\"%s\",\"signed\":true%s}",
             ESPER_FIRMWARE_NAME, ESPER_FIRMWARE_VERSION, BOARD_ID, s_hostname, s_own_name, password, BOARD_LCD_WIDTH,
             BOARD_LCD_HEIGHT, (unsigned long)media_capacity(), net[s_net], ssid, s_address, battery);
    cors(req);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_sendstr(req, json);
}

// The screens on the network, this one first, so the website learns where
// they all are from any one of them (Boards).
static esp_err_t screens(httpd_req_t *req)
{
    int64_t now_ms = esp_timer_get_time() / 1000;
    wu_peer_t self = {.heard_ms = now_ms};
    snprintf(self.own, sizeof(self.own), "%s", s_own_name);
    snprintf(self.board, sizeof(self.board), "%s", BOARD_ID);
    snprintf(self.version, sizeof(self.version), "%s", ESPER_FIRMWARE_VERSION);
    snprintf(self.address, sizeof(self.address), "%s", s_net == WU_NET_JOINED ? s_address : "");
    int percent = battery_percent();
    if (percent >= 0) {
        self.has_battery = true;
        self.battery = (uint8_t)percent;
        self.charging = battery_charging();
    }
    char *json = malloc(SCREENS_JSON_MAX);
    if (!json) {
        return reply(req, "503 Service Unavailable", false, "Busy. Try again.");
    }
    xSemaphoreTake(s_peers_lock, portMAX_DELAY);
    wu_peers_forget_old(&s_peers, now_ms);
    size_t n = wu_screens_json(&s_peers, &self, now_ms, json, SCREENS_JSON_MAX);
    xSemaphoreGive(s_peers_lock);
    cors(req);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    esp_err_t err = httpd_resp_send(req, json, n ? (ssize_t)n : HTTPD_RESP_USE_STRLEN);
    free(json);
    return err;
}

static esp_err_t log_text(httpd_req_t *req)
{
    char query[32], value[16];
    uint32_t since = 0;
    if (httpd_req_get_url_query_str(req, query, sizeof(query)) == ESP_OK &&
        httpd_query_key_value(query, "since", value, sizeof(value)) == ESP_OK) {
        since = (uint32_t)strtoul(value, NULL, 10);
    }
    char *text = malloc(BODY_MAX);
    if (!text) {
        return httpd_resp_send_500(req);
    }
    uint32_t start = 0;
    size_t n = logbuf_read(since, &start, text, BODY_MAX);
    char start_hdr[12], next_hdr[12];
    snprintf(start_hdr, sizeof(start_hdr), "%lu", (unsigned long)start);
    snprintf(next_hdr, sizeof(next_hdr), "%lu", (unsigned long)(start + n));
    cors(req);
    httpd_resp_set_type(req, "text/plain; charset=utf-8");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    httpd_resp_set_hdr(req, "X-Log-Start", start_hdr);
    httpd_resp_set_hdr(req, "X-Log-Next", next_hdr);
    esp_err_t err = httpd_resp_send(req, text, n);
    free(text);
    return err;
}

// Reads the whole body (at most BODY_MAX bytes) into a new buffer, with a NUL after it.
static char *read_body(httpd_req_t *req, size_t *len)
{
    if (req->content_len > BODY_MAX) {
        return NULL;
    }
    char *body = malloc(req->content_len + 1);
    size_t got = 0;
    while (body && got < req->content_len) {
        int n = httpd_req_recv(req, body + got, req->content_len - got);
        if (n == HTTPD_SOCK_ERR_TIMEOUT) {
            continue;
        }
        if (n <= 0) {
            free(body);
            return NULL;
        }
        got += (size_t)n;
    }
    if (body) {
        body[got] = '\0';
        *len = got;
    }
    return body;
}

static esp_err_t serial(httpd_req_t *req)
{
    size_t len = 0;
    char *body = read_body(req, &len);
    if (!body) {
        return reply(req, "400 Bad Request", false, "The command didn't arrive.");
    }
    serial_cmd_wifi((const uint8_t *)body, len);
    free(body);
    return reply(req, "200 OK", true, "");
}

// Takes a whole upload in pieces: `piece` gets each, and an error from it stops. With `bar`, the
// bar moves along as it comes (an update's pieces move it themselves).
static esp_err_t receive(httpd_req_t *req, uint32_t total, esp_err_t (*piece)(const uint8_t *, size_t, void *),
                         void *ctx, bool bar)
{
    uint8_t *buf = malloc(BODY_MAX);
    if (!buf) {
        return ESP_ERR_NO_MEM;
    }
    esp_err_t err = ESP_OK;
    uint32_t got = 0, drawn = 0;
    while (err == ESP_OK && got < total) {
        int n = httpd_req_recv(req, (char *)buf, total - got < BODY_MAX ? total - got : BODY_MAX);
        if (n == HTTPD_SOCK_ERR_TIMEOUT) {
            continue;
        }
        if (n <= 0) {
            err = ESP_FAIL;
            break;
        }
        err = piece(buf, (size_t)n, ctx);
        got += (uint32_t)n;
        if (bar && (got - drawn >= total / 25 || got == total)) {
            draw_bar(got, total);
            drawn = got;
        }
    }
    free(buf);
    return err;
}

static esp_err_t media_piece(const uint8_t *data, size_t n, void *ctx)
{
    return media_write(data, (uint32_t)n);
}

static esp_err_t media(httpd_req_t *req)
{
    uint32_t total = req->content_len;
    if (total <= 4096 || total > media_capacity()) {
        return reply(req, "413 Content Too Large", false, "That picture is too big for this screen.");
    }
    if (s_busy) {
        return reply(req, "409 Conflict", false, "Something else is arriving. Try again in a moment.");
    }
    s_busy = true;
    media_lock();
    screen_fill(WU_BLACK);
    esp_err_t err = media_write_begin(total);
    if (err == ESP_OK) {
        err = receive(req, total, media_piece, NULL, true);
    }
    if (err == ESP_OK) {
        err = media_write_end();
    } else {
        media_write_abort();
    }
    media_unlock();
    s_busy = false;
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "picture not saved: %s", esp_err_to_name(err));
        return reply(req, "400 Bad Request", false,
                     err == ESP_ERR_INVALID_CRC    ? "The picture arrived damaged. Try again."
                     : err == ESP_ERR_INVALID_SIZE ? "That picture was made for a different screen."
                                                   : "The screen couldn't save the picture.");
    }
    ESP_LOGI(TAG, "picture saved: %lu bytes", (unsigned long)total);
    return reply(req, "200 OK", true, "Saved");
}

// ---- Updates, whichever way they come: POST /update, or the USB cable (usb_update.c) ----

typedef struct {
    const esp_partition_t *part;
    esp_ota_handle_t ota;
    psa_hash_operation_t hash;
    uint8_t sig[SIG_LEN];
    uint32_t got, total, drawn;
    int percent;
} update_t;

static update_t s_update; // one at a time: s_busy says whether one is arriving

// True when `hash` was signed with the Kybernetics update key.
static bool signed_by_us(const uint8_t hash[32], const uint8_t sig[SIG_LEN])
{
    psa_key_attributes_t attrs = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attrs, PSA_KEY_TYPE_ECC_PUBLIC_KEY(PSA_ECC_FAMILY_SECP_R1));
    psa_set_key_bits(&attrs, 256);
    psa_set_key_usage_flags(&attrs, PSA_KEY_USAGE_VERIFY_HASH);
    psa_set_key_algorithm(&attrs, PSA_ALG_ECDSA(PSA_ALG_SHA_256));
    psa_key_id_t key = 0;
    if (psa_import_key(&attrs, UPDATE_KEY, sizeof(UPDATE_KEY), &key) != PSA_SUCCESS) {
        return false;
    }
    bool ok = psa_verify_hash(key, PSA_ALG_ECDSA(PSA_ALG_SHA_256), hash, 32, sig, SIG_LEN) == PSA_SUCCESS;
    psa_destroy_key(key);
    return ok;
}

// Gives up on an update that was under way: says why, and the picture comes back.
static const char *given_up(const char *why)
{
    ESP_LOGW(TAG, "@failed %s", why);
    s_busy = false;
    media_redraw(); // the picture again
    return why;
}

const char *wifi_update_begin(const char *board, const char *sig_hex, uint32_t total)
{
    // Firmware for another board's wiring would leave this one's screen dark.
    if (board && board[0] && strcmp(board, BOARD_ID) != 0) {
        ESP_LOGW(TAG, "@failed other-board %s", board);
        return "other-board";
    }
    uint8_t sig[SIG_LEN];
    if (!sig_hex || !wu_hex_bytes(sig_hex, sig, SIG_LEN)) {
        ESP_LOGW(TAG, "@failed unsigned");
        return "unsigned";
    }
    const esp_partition_t *part = esp_ota_get_next_update_partition(NULL);
    if (!part) {
        ESP_LOGW(TAG, "@failed no-room");
        return "no-room";
    }
    if (total < 4096 || total > part->size) {
        ESP_LOGW(TAG, "@failed size");
        return "size";
    }
    if (s_busy) {
        ESP_LOGW(TAG, "@failed busy");
        return "busy";
    }
    s_busy = true;
    s_update = (update_t){.part = part, .hash = PSA_HASH_OPERATION_INIT, .total = total, .percent = -1};
    memcpy(s_update.sig, sig, SIG_LEN);
    ESP_LOGI(TAG, "update arriving: %lu bytes", (unsigned long)total);
    media_lock();
    screen_fill(WU_BLACK);
    draw_text("UPDATING", 120, 3, WU_WHITE);
    draw_text("KEEP IT ON", 250, 2, WU_GREY);
    media_unlock();
    // Updates can come over USB on a screen whose Wi-Fi didn't start: get the checks ready here too.
    if (psa_crypto_init() != PSA_SUCCESS || psa_hash_setup(&s_update.hash, PSA_ALG_SHA_256) != PSA_SUCCESS) {
        return given_up("flash");
    }
    if (esp_ota_begin(part, OTA_WITH_SEQUENTIAL_WRITES, &s_update.ota) != ESP_OK) {
        psa_hash_abort(&s_update.hash);
        return given_up("flash");
    }
    return NULL;
}

esp_err_t wifi_update_write(const uint8_t *data, size_t n)
{
    update_t *u = &s_update;
    if (n > u->total - u->got) {
        return ESP_ERR_INVALID_SIZE; // more than it said it would be
    }
    u->got += (uint32_t)n;
    int percent = (int)((uint64_t)u->got * 100 / u->total);
    if (percent / 10 != u->percent / 10) {
        ESP_LOGI(TAG, "@progress %d", percent);
    }
    u->percent = percent;
    if (u->got - u->drawn >= u->total / 25 || u->got == u->total) {
        draw_bar(u->got, u->total);
        u->drawn = u->got;
    }
    if (psa_hash_update(&u->hash, data, n) != PSA_SUCCESS) {
        return ESP_FAIL;
    }
    return esp_ota_write(u->ota, data, n);
}

void wifi_update_abort(const char *why)
{
    psa_hash_abort(&s_update.hash);
    if (s_update.ota) {
        esp_ota_abort(s_update.ota);
    }
    s_update.ota = 0;
    given_up(why);
}

const char *wifi_update_end(void)
{
    update_t *u = &s_update;
    if (u->got != u->total) {
        wifi_update_abort("lost");
        return "lost";
    }
    uint8_t hash[32];
    size_t hash_len = 0;
    bool hashed = psa_hash_finish(&u->hash, hash, sizeof(hash), &hash_len) == PSA_SUCCESS && hash_len == 32;
    esp_err_t ended = esp_ota_end(u->ota);
    u->ota = 0;
    if (ended != ESP_OK) {
        return given_up("damaged");
    }
    if (!hashed || !signed_by_us(hash, u->sig)) {
        return given_up("unsigned");
    }
    // Only the player: another program would lose the pictures and the way back here.
    esp_app_desc_t desc;
    if (esp_ota_get_partition_description(u->part, &desc) != ESP_OK ||
        strcmp(desc.project_name, esp_app_get_description()->project_name) != 0) {
        return given_up("not-ours");
    }
    if (wu_version_older(desc.version, ESPER_FIRMWARE_VERSION)) {
        return given_up("older");
    }
    if (esp_ota_set_boot_partition(u->part) != ESP_OK) {
        return given_up("flash");
    }
    ESP_LOGI(TAG, "@updated %s", desc.version);
    media_lock();
    screen_fill(WU_BLACK);
    draw_text("UPDATED", 120, 3, WU_WHITE);
    draw_text("RESTARTING", 170, 2, WU_GREY);
    media_unlock();
    return NULL; // s_busy stays: nothing else arrives before the restart
}

static esp_err_t update_piece(const uint8_t *data, size_t n, void *ctx)
{
    return wifi_update_write(data, n);
}

// What the website is told when an update isn't taken.
static esp_err_t update_refused(httpd_req_t *req, const char *why)
{
    static const struct {
        const char *why, *status, *message;
    } answers[] = {
        {"other-board", "409 Conflict", "That update is for a different board."},
        {"unsigned", "403 Forbidden", "That update isn't signed by Kybernetics."},
        {"no-room", "500 Internal Server Error", "This screen has no room for an update."},
        {"size", "413 Content Too Large", "That isn't an update for this screen."},
        {"busy", "409 Conflict", "Something else is arriving. Try again in a moment."},
        {"lost", "400 Bad Request", "The update didn't all arrive. Try again."},
        {"damaged", "400 Bad Request", "The update arrived damaged. Try again."},
        {"not-ours", "400 Bad Request", "That isn't Kybernetics firmware."},
        {"older", "409 Conflict", "Your screen has a newer version already."},
    };
    for (size_t i = 0; i < sizeof(answers) / sizeof(answers[0]); i++) {
        if (strcmp(why, answers[i].why) == 0) {
            return reply(req, answers[i].status, false, answers[i].message);
        }
    }
    return reply(req, "500 Internal Server Error", false, "The screen couldn't keep the update.");
}

static esp_err_t update(httpd_req_t *req)
{
    char query[200], board[24] = "", sig_hex[2 * SIG_LEN + 1] = "";
    if (httpd_req_get_url_query_str(req, query, sizeof(query)) == ESP_OK) {
        httpd_query_key_value(query, "board", board, sizeof(board));
        httpd_query_key_value(query, "sig", sig_hex, sizeof(sig_hex));
    }
    uint32_t total = req->content_len;
    const char *why = wifi_update_begin(board, sig_hex, total);
    if (why) {
        return update_refused(req, why);
    }
    media_lock();
    esp_err_t err = receive(req, total, update_piece, NULL, false);
    media_unlock();
    if (err != ESP_OK) {
        wifi_update_abort("lost");
        return update_refused(req, "lost");
    }
    why = wifi_update_end();
    if (why) {
        return update_refused(req, why);
    }
    s_restart = true; // once this answer is home
    return reply(req, "200 OK", true, "Updated. Your screen is restarting.");
}

// Saves `ssid` (empty: forgets) and joins it soon.
static void set_network(const char *ssid, const char *password)
{
    strlcpy(s_ssid, ssid, sizeof(s_ssid));
    strlcpy(s_password, password, sizeof(s_password));
    save_network();
    s_tries = 0;
    if (s_ssid[0]) {
        ESP_LOGI(TAG, "@saved %s", s_ssid);
        // Join it once the answer is home: joining moves the screen's Wi-Fi to the network's channel.
        s_net = WU_NET_JOINING;
        s_join_at_us = esp_timer_get_time() + SAVED_JOIN_US;
    } else {
        ESP_LOGI(TAG, "@forgot");
        s_net = WU_NET_NONE;
        s_join_at_us = 0;
        s_address[0] = '\0';
        esp_wifi_disconnect();
        s_go_home = true;
    }
}

static esp_err_t network(httpd_req_t *req)
{
    size_t len = 0;
    char *body = read_body(req, &len);
    char ssid[33], password[65];
    bool ok = body && len < 400 && wu_form_value(body, "ssid", ssid, sizeof(ssid));
    if (!body || !wu_form_value(body, "password", password, sizeof(password))) {
        password[0] = '\0';
    }
    if (body) {
        memset(body, 0, len);
        free(body);
    }
    if (ok && ssid[0] && !wu_network_ok(ssid, password)) {
        ok = false;
    }
    if (!ok) {
        memset(password, 0, sizeof(password));
        return reply(req, "400 Bad Request", false, "Check the Wi-Fi network's name and password.");
    }
    set_network(ssid, password);
    memset(password, 0, sizeof(password));
    return reply(req, "202 Accepted", true, ssid[0] ? "Saved. Your screen is joining the network." : "Forgotten.");
}

static esp_err_t server_start(void)
{
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    config.stack_size = 6144;
    config.recv_wait_timeout = 15;
    config.lru_purge_enable = true;
    config.max_uri_handlers = 10;
    config.uri_match_fn = httpd_uri_match_wildcard; // for OPTIONS on every address
    ESP_RETURN_ON_ERROR(httpd_start(&s_server, &config), TAG, "web server");
    const httpd_uri_t routes[] = {
        {.uri = "/", .method = HTTP_GET, .handler = page},
        {.uri = "/info", .method = HTTP_GET, .handler = info},
        {.uri = "/screens", .method = HTTP_GET, .handler = screens},
        {.uri = "/log", .method = HTTP_GET, .handler = log_text},
        {.uri = "/serial", .method = HTTP_POST, .handler = serial},
        {.uri = "/media", .method = HTTP_POST, .handler = media},
        {.uri = "/update", .method = HTTP_POST, .handler = update},
        {.uri = "/network", .method = HTTP_POST, .handler = network},
        {.uri = "/*", .method = HTTP_OPTIONS, .handler = preflight},
    };
    for (size_t i = 0; i < sizeof(routes) / sizeof(routes[0]); i++) {
        httpd_register_uri_handler(s_server, &routes[i]);
    }
    return ESP_OK;
}

// ---- Finding each other on the network ----

static void hello_close(void)
{
    if (s_hello_sock >= 0) {
        close(s_hello_sock);
        s_hello_sock = -1;
    }
    xSemaphoreTake(s_peers_lock, portMAX_DELAY);
    s_peers.count = 0;
    xSemaphoreGive(s_peers_lock);
}

static bool hello_open(void)
{
    int fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    if (fd < 0) {
        return false;
    }
    int yes = 1;
    setsockopt(fd, SOL_SOCKET, SO_BROADCAST, &yes, sizeof(yes));
    struct sockaddr_in at = {.sin_family = AF_INET, .sin_port = htons(WU_HELLO_PORT), .sin_addr.s_addr = htonl(INADDR_ANY)};
    if (bind(fd, (struct sockaddr *)&at, sizeof(at)) != 0) {
        close(fd);
        return false;
    }
    fcntl(fd, F_SETFL, O_NONBLOCK);
    s_hello_sock = fd;
    return true;
}

// To everyone on the network: the network's own broadcast address, so it
// leaves by the network and not the screen's own Wi-Fi.
static void hello_send(void)
{
    esp_netif_ip_info_t ip;
    if (!s_sta_netif || esp_netif_get_ip_info(s_sta_netif, &ip) != ESP_OK || !ip.ip.addr) {
        return;
    }
    char text[WU_HELLO_MAX];
    size_t n = wu_hello(s_own_name, BOARD_ID, ESPER_FIRMWARE_VERSION, text, sizeof(text));
    struct sockaddr_in to = {.sin_family = AF_INET, .sin_port = htons(WU_HELLO_PORT)};
    to.sin_addr.s_addr = ip.ip.addr | ~ip.netmask.addr;
    if (n) {
        sendto(s_hello_sock, text, n, 0, (struct sockaddr *)&to, sizeof(to));
    }
    // Then how its battery is, if it can say (a hello of its own: see wu_battery_hello).
    n = wu_battery_hello(s_own_name, battery_percent(), battery_charging(), text, sizeof(text));
    if (n) {
        sendto(s_hello_sock, text, n, 0, (struct sockaddr *)&to, sizeof(to));
    }
}

// On the network: says hello now and then, and keeps who else did. Off it:
// forgets them.
static void hello_tick(int64_t now)
{
    if (s_net != WU_NET_JOINED) {
        if (s_hello_sock >= 0) {
            hello_close();
        }
        return;
    }
    if (s_hello_sock < 0) {
        if (!hello_open()) {
            return;
        }
        s_hello_at_us = now;
    }
    char text[WU_HELLO_MAX];
    for (;;) {
        struct sockaddr_in from;
        socklen_t size = sizeof(from);
        int n = recvfrom(s_hello_sock, text, sizeof(text), 0, (struct sockaddr *)&from, &size);
        if (n <= 0) {
            break;
        }
        char address[16];
        inet_ntoa_r(from.sin_addr, address, sizeof(address));
        xSemaphoreTake(s_peers_lock, portMAX_DELAY);
        int heard = wu_hello_heard(&s_peers, text, (size_t)n, address, s_own_name, now / 1000);
        xSemaphoreGive(s_peers_lock);
        if (heard == 1) {
            ESP_LOGI(TAG, "@heard a screen at %s", address);
            s_hello_at_us = now; // a newcomer: say hello back straight away
        }
    }
    if (now >= s_hello_at_us) {
        hello_send();
        s_hello_at_us = now + HELLO_EVERY_US;
        xSemaphoreTake(s_peers_lock, portMAX_DELAY);
        wu_peers_forget_old(&s_peers, now / 1000);
        xSemaphoreGive(s_peers_lock);
    }
}

// ---- The task ----

static void task(void *arg)
{
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(TICK_MS));
        int64_t now = esp_timer_get_time();
        if (s_restart) {
            vTaskDelay(pdMS_TO_TICKS(1500)); // the answer gets home first
            esp_restart();
        }
        if (s_busy) {
            continue;
        }
        hello_tick(now);
        // Off the network: back on the radio link's channel, once no phone would be dropped.
        if (s_go_home && !s_guests && s_net != WU_NET_JOINING && s_net != WU_NET_JOINED) {
            s_go_home = esp_wifi_set_channel(HOME_CHANNEL, WIFI_SECOND_CHAN_NONE) != ESP_OK;
        }
        if (s_join_at_us && now >= s_join_at_us && s_ssid[0]) {
            if (s_guests && s_net != WU_NET_JOINING) {
                // A phone is on the screen's own Wi-Fi: hunting would drop it.
                s_net = WU_NET_PAUSED;
                s_join_at_us = 0;
                say_network();
            } else {
                join();
                if (s_net == WU_NET_FAILED) {
                    retry_later();
                }
            }
        }
    }
}

// ---- Commands ----

static bool word(const char **text, const char *w)
{
    size_t n = strlen(w);
    if (strncmp(*text, w, n) != 0 || ((*text)[n] != ' ' && (*text)[n] != '\0')) {
        return false;
    }
    *text += n;
    while (**text == ' ') {
        (*text)++;
    }
    return true;
}

void wifi_update_serial_line(const char *line, bool usb)
{
    const char *rest = line + 4; // after "wifi"
    if (*rest == '?') {
        if (usb) {
            ESP_LOGI(TAG, "@own %s %s", s_own_name, s_own_password);
        } else {
            ESP_LOGI(TAG, "@own %s", s_own_name);
        }
        say_network();
        return;
    }
    while (*rest == ' ') {
        rest++;
    }
    if (word(&rest, "network")) {
        char ssid[33], password[65];
        if (!wu_form_value(rest, "ssid", ssid, sizeof(ssid)) ||
            !wu_form_value(rest, "password", password, sizeof(password)) || !ssid[0] ||
            !wu_network_ok(ssid, password)) {
            ESP_LOGW(TAG, "@failed network-details");
            return;
        }
        set_network(ssid, password);
        memset(password, 0, sizeof(password));
    } else if (word(&rest, "forget")) {
        set_network("", "");
    }
}

// ---- Starting ----

esp_err_t wifi_update_init(void)
{
    uint8_t mac[6];
    esp_read_mac(mac, ESP_MAC_WIFI_STA);
    snprintf(s_own_name, sizeof(s_own_name), "ESPER-%02X%02X%02X", mac[3], mac[4], mac[5]);
    snprintf(s_hostname, sizeof(s_hostname), "esper-%02x%02x%02x", mac[3], mac[4], mac[5]);
    load();
    logbuf_start(); // so the website can read the log over Wi-Fi (GET /log)
    ESP_RETURN_ON_ERROR(esp_netif_init(), TAG, "network");
    esp_err_t err = esp_event_loop_create_default();
    ESP_RETURN_ON_FALSE(err == ESP_OK || err == ESP_ERR_INVALID_STATE, err, TAG, "event loop");
    s_sta_netif = esp_netif_create_default_wifi_sta();
    if (s_sta_netif) {
        esp_netif_set_hostname(s_sta_netif, s_hostname);
    }
    s_peers_lock = xSemaphoreCreateMutex();
    ESP_RETURN_ON_FALSE(s_peers_lock, ESP_ERR_NO_MEM, TAG, "peers lock");
    s_ap_netif = esp_netif_create_default_wifi_ap(); // 192.168.4.1, handing out addresses to whoever joins
    esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_event, NULL);
    esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_event, NULL);
    return ESP_OK;
}

// Without the radio link, nothing has started Wi-Fi yet.
static esp_err_t radio_ready(void)
{
    wifi_mode_t mode;
    if (esp_wifi_get_mode(&mode) == ESP_OK) {
        return ESP_OK;
    }
    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_RETURN_ON_ERROR(esp_wifi_init(&cfg), TAG, "Wi-Fi");
    ESP_RETURN_ON_ERROR(esp_wifi_set_storage(WIFI_STORAGE_RAM), TAG, "Wi-Fi storage");
    ESP_RETURN_ON_ERROR(esp_wifi_set_mode(WIFI_MODE_STA), TAG, "Wi-Fi mode");
    ESP_RETURN_ON_ERROR(esp_wifi_start(), TAG, "Wi-Fi start");
    esp_wifi_set_ps(WIFI_PS_NONE);
#ifdef BOARD_RADIO_MAX_TX_QDBM
    esp_wifi_set_max_tx_power(BOARD_RADIO_MAX_TX_QDBM);
#endif
    return esp_wifi_set_channel(HOME_CHANNEL, WIFI_SECOND_CHAN_NONE);
}

void wifi_update_start(void)
{
    if (radio_ready() != ESP_OK || psa_crypto_init() != PSA_SUCCESS) {
        ESP_LOGW(TAG, "Wi-Fi didn't start: use USB");
        return;
    }
    wifi_config_t ap = {
        .ap = {
            .channel = HOME_CHANNEL, // the radio link's, so it keeps working
            .max_connection = GUESTS_MAX,
            .authmode = WIFI_AUTH_WPA2_PSK,
        },
    };
    ap.ap.ssid_len = strlcpy((char *)ap.ap.ssid, s_own_name, sizeof(ap.ap.ssid));
    strlcpy((char *)ap.ap.password, s_own_password, sizeof(ap.ap.password));
    if (esp_wifi_set_mode(WIFI_MODE_APSTA) != ESP_OK || esp_wifi_set_config(WIFI_IF_AP, &ap) != ESP_OK) {
        ESP_LOGW(TAG, "the screen's own Wi-Fi didn't start: use USB");
        esp_wifi_set_mode(WIFI_MODE_STA);
        return;
    }
    if (server_start() != ESP_OK) {
        ESP_LOGW(TAG, "web server didn't start");
    }
    if (xTaskCreate(task, "wifi", 4096, NULL, 4, &s_task) != pdPASS) {
        ESP_LOGW(TAG, "no memory for the Wi-Fi task");
    }
    ESP_LOGI(TAG, "own Wi-Fi %s at http://192.168.4.1/%s%s", s_own_name, s_ssid[0] ? "; network " : "", s_ssid);
    if (UPDATE_KEY_IS_TEST) {
        ESP_LOGW(TAG, "built with the test update key: make your own (firmware/tools/make_update_key.sh)");
    }
    if (s_ssid[0]) {
        s_join_at_us = esp_timer_get_time();
    }
}
