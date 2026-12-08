// See link.h and link_radio.h.
#include "link.h"

#include <stdlib.h>
#include <string.h>
#include "board.h"
#include "esp_check.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_now.h"
#include "esp_random.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "link_core.h"
#include "link_radio.h"
#include "media.h"
#include "near.h"
#include "nvs.h"
#include "psa/crypto.h"
#include "screen.h"
#include "version.h"

static const char *TAG = "link";

#define CHANNEL 1 // every board listens on this Wi-Fi channel
#define TICK_MS 100
#define RX_QUEUE 8

static const uint8_t BROADCAST[LINK_MAC_LEN] = {0xff, 0xff, 0xff, 0xff, 0xff, 0xff};

static bool s_started;
static uint8_t s_mac[LINK_MAC_LEN];
static size_t s_frame_max = ESP_NOW_MAX_DATA_LEN; // until ESP-NOW says it does v2
static uint32_t s_nonce;                          // picked at each start

// ---- Radio ----

typedef struct {
    uint8_t mac[LINK_MAC_LEN];
    int8_t rssi;
    uint16_t len;
    uint8_t data[];
} rx_t;

static QueueHandle_t s_rx;
static SemaphoreHandle_t s_tx_lock;
static SemaphoreHandle_t s_sent;
static uint8_t s_tx[LINK_FRAME_MAX];

static void on_recv(const esp_now_recv_info_t *info, const uint8_t *data, int len)
{
    if (len < LINK_HEADER_LEN || len > LINK_FRAME_MAX || data[0] != 'E' || data[1] != 'L') {
        return;
    }
    rx_t *rx = malloc(sizeof(rx_t) + (size_t)len);
    if (!rx) {
        return;
    }
    memcpy(rx->mac, info->src_addr, LINK_MAC_LEN);
    rx->rssi = info->rx_ctrl ? (int8_t)info->rx_ctrl->rssi : -127;
    rx->len = (uint16_t)len;
    memcpy(rx->data, data, (size_t)len);
    if (xQueueSend(s_rx, &rx, 0) != pdTRUE) {
        free(rx);
    }
}

static void on_sent(const esp_now_send_info_t *info, esp_now_send_status_t status)
{
    xSemaphoreGive(s_sent);
}

static void add_peer(const uint8_t mac[LINK_MAC_LEN])
{
    if (esp_now_is_peer_exist(mac)) {
        return;
    }
    esp_now_peer_info_t peer = {.channel = 0, .ifidx = WIFI_IF_STA, .encrypt = false};
    memcpy(peer.peer_addr, mac, LINK_MAC_LEN);
    esp_err_t err = esp_now_add_peer(&peer);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "can't add a radio peer: %s", esp_err_to_name(err));
    }
}

// Sends one frame, signed with `key` (none for an offer). One frame is in the
// air at a time, whichever task sends it.
static esp_err_t send_frame(const uint8_t to[LINK_MAC_LEN], const uint8_t *key, uint8_t type, uint32_t seq,
                            uint32_t nonce, const void *payload, size_t len)
{
    xSemaphoreTake(s_tx_lock, portMAX_DELAY);
    esp_err_t err = ESP_ERR_INVALID_SIZE;
    size_t n = link_frame_build(s_tx, type, seq, nonce, payload, len);
    if (n && key) {
        n = link_sign(key, s_mac, to, s_tx, n);
    }
    if (n && n <= s_frame_max) {
        for (int i = 0; i < 5; i++) {
            xSemaphoreTake(s_sent, 0);
            err = esp_now_send(to, s_tx, n);
            if (err != ESP_ERR_ESPNOW_NO_MEM) {
                break;
            }
            vTaskDelay(pdMS_TO_TICKS(10));
        }
        if (err == ESP_OK) {
            xSemaphoreTake(s_sent, pdMS_TO_TICKS(50));
        }
    }
    xSemaphoreGive(s_tx_lock);
    return err;
}

esp_err_t link_radio_send(const uint8_t to[LINK_MAC_LEN], const uint8_t *key, uint8_t type, uint32_t seq,
                          uint32_t nonce, const void *payload, size_t len)
{
    return send_frame(to, key, type, seq, nonce, payload, len);
}

esp_err_t link_radio_send_raw(const uint8_t to[LINK_MAC_LEN], const uint8_t *frame, size_t len)
{
    if (len > s_frame_max) {
        return ESP_ERR_INVALID_SIZE;
    }
    xSemaphoreTake(s_tx_lock, portMAX_DELAY);
    xSemaphoreTake(s_sent, 0);
    esp_err_t err = esp_now_send(to, frame, len);
    if (err == ESP_OK) {
        xSemaphoreTake(s_sent, pdMS_TO_TICKS(50));
    }
    xSemaphoreGive(s_tx_lock);
    return err;
}

void link_radio_peer(const uint8_t mac[LINK_MAC_LEN])
{
    add_peer(mac);
}

const uint8_t *link_radio_mac(void)
{
    return s_mac;
}

uint32_t link_radio_nonce(void)
{
    return s_nonce;
}

// Board ids go in LINK_WORD_LEN-byte fields that keep a NUL at the end.
_Static_assert(sizeof(BOARD_ID) <= LINK_WORD_LEN, "BOARD_ID is too long for the link's board field");

uint8_t link_radio_antenna_db(void)
{
    return BOARD_ANTENNA_DB;
}

int link_near_rssi(const link_frame_t *f, size_t at)
{
    int theirs = f->payload_len > at ? f->payload[at] : 0;
    if (theirs > 40) {
        theirs = 40; // so an odd byte can't let a board join from across the room
    }
    return LINK_NEAR_RSSI - BOARD_ANTENNA_DB - theirs;
}

size_t link_radio_frame_max(void)
{
    return s_frame_max;
}

// ---- Keys ----

bool link_keypair_new(link_keypair_t *k)
{
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&attr, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_MONTGOMERY));
    psa_set_key_bits(&attr, 255);
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_DERIVE);
    psa_set_key_algorithm(&attr, PSA_ALG_ECDH);
    k->id = 0;
    if (psa_generate_key(&attr, &k->id) != PSA_SUCCESS) {
        return false;
    }
    size_t len = 0;
    if (psa_export_public_key(k->id, k->pub, sizeof(k->pub), &len) != PSA_SUCCESS || len != LINK_PUB_LEN) {
        psa_destroy_key(k->id);
        k->id = 0;
        return false;
    }
    return true;
}

bool link_keypair_secret(const link_keypair_t *k, const uint8_t peer[LINK_PUB_LEN], uint8_t secret[32])
{
    size_t len = 0;
    return psa_raw_key_agreement(PSA_ALG_ECDH, k->id, peer, LINK_PUB_LEN, secret, 32, &len) == PSA_SUCCESS &&
           len == 32;
}

void link_keypair_drop(link_keypair_t *k)
{
    if (k->id) {
        psa_destroy_key(k->id);
    }
    k->id = 0;
}

void link_radio_flash(uint16_t colour)
{
    media_lock();
    screen_fill(colour);
    vTaskDelay(pdMS_TO_TICKS(600));
    media_redraw();
    media_unlock();
}

// ---- The link task: frames in, and Proximity's own timing ----

static void task(void *arg)
{
    for (;;) {
        rx_t *rx = NULL;
        if (xQueueReceive(s_rx, &rx, pdMS_TO_TICKS(TICK_MS)) == pdTRUE) {
            link_frame_t f;
            if (link_frame_parse(rx->data, rx->len, &f)) {
                switch (f.type) {
                case LINK_PAIR:
                case LINK_PAIR_ACCEPT:
                case LINK_PAIR_DONE:
                case LINK_PRESENCE:
                    near_frame(rx->mac, rx->rssi, rx->data, rx->len, &f);
                    break;
                default:
                    break; // from a board on a player before 1.26.0, adding or running boards: not any more
                }
            }
            free(rx);
        }
        near_tick();
    }
}

// ---- Commands from the website (serial task) ----

size_t link_serial_line(const char *line)
{
    const char *rest = line + 4; // past "link"
    while (*rest == ' ') {
        rest++;
    }
    if (!s_started) {
        ESP_LOGI(TAG, "@off");
        return 0;
    }
    if (*rest == '?' || *rest == '\0') {
        char mac[18];
        link_mac_text(s_mac, mac);
        ESP_LOGI(TAG, "@me %s free %s %s - -", mac, BOARD_ID, ESPER_FIRMWARE_VERSION);
        ESP_LOGI(TAG, "@list");
    } else {
        ESP_LOGW(TAG, "unknown: %s", line);
    }
    return 0;
}

// ---- Starting ----

// Players before 1.26.0 kept the boards they added, or the board that added
// them, here. Nothing reads it now.
static void forget_old_links(void)
{
    nvs_handle_t h;
    if (nvs_open("link", NVS_READWRITE, &h) != ESP_OK) {
        return;
    }
    bool gone = nvs_erase_key(h, "children") == ESP_OK;
    gone = nvs_erase_key(h, "hub") == ESP_OK || gone;
    if (gone) {
        nvs_commit(h);
    }
    nvs_close(h);
}

static esp_err_t radio_start(void)
{
    esp_err_t err = esp_event_loop_create_default();
    ESP_RETURN_ON_FALSE(err == ESP_OK || err == ESP_ERR_INVALID_STATE, err, TAG, "event loop");
    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_RETURN_ON_ERROR(esp_wifi_init(&cfg), TAG, "Wi-Fi");
    ESP_RETURN_ON_ERROR(esp_wifi_set_storage(WIFI_STORAGE_RAM), TAG, "Wi-Fi storage");
    ESP_RETURN_ON_ERROR(esp_wifi_set_mode(WIFI_MODE_STA), TAG, "Wi-Fi mode");
    ESP_RETURN_ON_ERROR(esp_wifi_start(), TAG, "Wi-Fi start");
    esp_wifi_set_ps(WIFI_PS_NONE); // always listening, for paired boards
#ifdef BOARD_RADIO_MAX_TX_QDBM
    ESP_RETURN_ON_ERROR(esp_wifi_set_max_tx_power(BOARD_RADIO_MAX_TX_QDBM), TAG, "transmit power");
#endif
    ESP_RETURN_ON_ERROR(esp_wifi_set_channel(CHANNEL, WIFI_SECOND_CHAN_NONE), TAG, "channel");
    ESP_RETURN_ON_ERROR(esp_wifi_get_mac(WIFI_IF_STA, s_mac), TAG, "MAC");
    ESP_RETURN_ON_ERROR(esp_now_init(), TAG, "ESP-NOW");
    uint32_t version = 1;
    if (esp_now_get_version(&version) == ESP_OK && version >= 2) {
        s_frame_max = LINK_FRAME_MAX;
    }
    ESP_RETURN_ON_ERROR(esp_now_register_recv_cb(on_recv), TAG, "receive");
    ESP_RETURN_ON_ERROR(esp_now_register_send_cb(on_sent), TAG, "send");
    add_peer(BROADCAST);
    return ESP_OK;
}

esp_err_t link_start(void)
{
    s_tx_lock = xSemaphoreCreateMutex();
    s_sent = xSemaphoreCreateBinary();
    s_rx = xQueueCreate(RX_QUEUE, sizeof(rx_t *));
    ESP_RETURN_ON_FALSE(s_tx_lock && s_sent && s_rx, ESP_ERR_NO_MEM, TAG, "no memory");
    ESP_RETURN_ON_FALSE(psa_crypto_init() == PSA_SUCCESS, ESP_FAIL, TAG, "crypto");
    forget_old_links();
    ESP_RETURN_ON_ERROR(radio_start(), TAG, "radio");
    s_nonce = esp_random();
    near_start(); // this board's name and the boards it's paired with
    ESP_RETURN_ON_FALSE(xTaskCreate(task, "link", 6144, NULL, 5, NULL) == pdPASS, ESP_ERR_NO_MEM, TAG, "no task");
    s_started = true;
    char mac[18];
    link_mac_text(s_mac, mac);
    ESP_LOGI(TAG, "%s (%s): radio on channel %d, frames up to %u bytes", near_name(), mac, CHANNEL,
             (unsigned)s_frame_max);
    return ESP_OK;
}
