// See link.h and link_core.h.
#include "link.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "board.h"
#include "clock.h"
#include "esp_check.h"
#include "esp_event.h"
#include "esp_image_format.h"
#include "esp_log.h"
#include "esp_now.h"
#include "esp_ota_ops.h"
#include "esp_app_desc.h"
#if CONFIG_ESPER_WIFI_UPDATE
#include "wifi_update_core.h"
#endif
#include "esp_random.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "link_core.h"
#include "link_radio.h"
#include "media.h"
#include "media_format.h"
#include "near.h"
#include "network.h" // the player's version
#include "nvs.h"
#include "psa/crypto.h"
#include "screen.h"
#include "serial_cmd.h"

static const char *TAG = "link";

#define CHANNEL 1 // every board listens on this Wi-Fi channel
#define MAX_CHILDREN 12
#define ADD_MS 60000        // how long the hub looks for boards to add
#define OFFER_EVERY_MS 250  // how often it says so meanwhile
// A board joins only a hub it hears at least this strongly (link_near_rssi);
// the hub allows 10 dB less, since the two radios don't hear each other quite
// the same.
#define TICK_MS 100
#define STALL_US (15 * 1000 * 1000) // a child gives up on a transfer that stops this long
#define RX_QUEUE 8
#define ANSWER_MS 300 // waiting for a child's answer, per try
#define TRIES 6
#define END_MS 4000 // checking a whole picture or firmware takes a moment
#define STATUS_LEN 50
#define NVS_SPACE "link"

static const uint8_t BROADCAST[LINK_MAC_LEN] = {0xff, 0xff, 0xff, 0xff, 0xff, 0xff};

// ---- What's kept (in NVS) ----

typedef struct {
    uint8_t mac[LINK_MAC_LEN];
    uint8_t key[LINK_KEY_LEN];
    char name[LINK_NAME_LEN];
    char board[LINK_WORD_LEN];
} peer_t;

// What the hub has heard from each child since it started.
typedef struct {
    bool nonce_known;
    uint32_t nonce; // the child's, since it last started
    uint32_t seq;   // the last command sent to it
    bool on;        // answered the last time it was asked
    int rssi;
    char version[LINK_WORD_LEN];
    uint8_t kind;
    uint32_t crc, length;
    bool wants_time;
} child_state_t;

static bool s_started;
static uint8_t s_mac[LINK_MAC_LEN];
static size_t s_frame_max = ESP_NOW_MAX_DATA_LEN; // until ESP-NOW says it does v2

static SemaphoreHandle_t s_lock; // everything below that both tasks touch
static peer_t s_children[MAX_CHILDREN];
static child_state_t s_state[MAX_CHILDREN];
static int s_child_count;
static peer_t s_hub; // on a child: its hub
static bool s_has_hub;

// ---- On a child ----

static uint32_t s_nonce;    // picked at each start
static uint32_t s_last_seq; // the last command from the hub taken
static uint32_t s_own_seq;  // for its own notes and time requests
static struct {
    bool have;
    uint32_t seq;
    uint8_t payload[5];
} s_last_ack;

// Answering a hub that's adding boards, until it says "bound".
static struct {
    bool active;
    uint8_t hub[LINK_MAC_LEN];
    uint8_t key[LINK_KEY_LEN];
    char name[LINK_NAME_LEN];
    int64_t at_us;
} s_joining;
static int64_t s_far_logged_us;

// A picture or firmware arriving.
static struct {
    bool active;
    uint8_t what;
    uint32_t total, got, crc_want, crc;
    int64_t last_us;
    const esp_partition_t *part;
    esp_ota_handle_t ota;
    uint32_t drawn;
} s_in;
static bool s_restart; // new firmware is in: start it once the hub has the answer

// ---- On the hub ----

static struct {
    bool active;
    int64_t until_us, offered_us;
    link_keypair_t keys;
} s_add;

// The transfer the website is sending through this hub.
static struct {
    bool active;
    uint8_t mac[LINK_MAC_LEN];
    uint32_t total, sent;
    uint32_t chunk_offset, chunk_len, chunk_crc, chunk_got;
    uint8_t chunk[LINK_DATA_MAX];
} s_out;

static SemaphoreHandle_t s_exchange; // one command and its answer at a time
static SemaphoreHandle_t s_answer;   // given when the awaited answer arrives
static struct {
    volatile bool on;
    uint8_t mac[LINK_MAC_LEN];
    uint8_t type;   // LINK_ACK or LINK_STATUS
    uint32_t match; // an ACK's seq, or a STATUS's nonce
    uint8_t payload[STATUS_LEN];
    size_t len;
    int rssi;
} s_wait;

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

// ---- Keeping the hub and children ----

static void save(void)
{
    nvs_handle_t h;
    if (nvs_open(NVS_SPACE, NVS_READWRITE, &h) != ESP_OK) {
        ESP_LOGW(TAG, "can't save the linked boards");
        return;
    }
    if (s_child_count) {
        nvs_set_blob(h, "children", s_children, sizeof(peer_t) * (size_t)s_child_count);
    } else {
        nvs_erase_key(h, "children");
    }
    if (s_has_hub) {
        nvs_set_blob(h, "hub", &s_hub, sizeof(s_hub));
    } else {
        nvs_erase_key(h, "hub");
    }
    nvs_commit(h);
    nvs_close(h);
}

static void load(void)
{
    nvs_handle_t h;
    if (nvs_open(NVS_SPACE, NVS_READONLY, &h) != ESP_OK) {
        return; // nothing saved yet
    }
    size_t len = sizeof(s_children);
    if (nvs_get_blob(h, "children", s_children, &len) == ESP_OK && len % sizeof(peer_t) == 0) {
        s_child_count = (int)(len / sizeof(peer_t));
    }
    len = sizeof(s_hub);
    s_has_hub = nvs_get_blob(h, "hub", &s_hub, &len) == ESP_OK && len == sizeof(s_hub);
    nvs_close(h);
    for (int i = 0; i < s_child_count; i++) {
        s_children[i].name[LINK_NAME_LEN - 1] = '\0';
        s_children[i].board[LINK_WORD_LEN - 1] = '\0';
    }
    s_hub.name[LINK_NAME_LEN - 1] = '\0';
}

static int find_child(const uint8_t mac[LINK_MAC_LEN])
{
    for (int i = 0; i < s_child_count; i++) {
        if (memcmp(s_children[i].mac, mac, LINK_MAC_LEN) == 0) {
            return i;
        }
    }
    return -1;
}

// ---- Telling the website ----

static void say_me(void)
{
    char mac[18], hub[18] = "-";
    link_mac_text(s_mac, mac);
    if (s_has_hub) {
        link_mac_text(s_hub.mac, hub);
    }
    ESP_LOGI(TAG, "@me %s %s %s %s %s %s", mac, s_has_hub ? "child" : s_child_count ? "hub" : "free", BOARD_ID,
             ESPER_FIRMWARE_VERSION, hub, s_has_hub ? s_hub.name : "-");
}

static void say_child(int i)
{
    char mac[18];
    link_mac_text(s_children[i].mac, mac);
    const child_state_t *s = &s_state[i];
    if (!s->on) {
        ESP_LOGI(TAG, "@child %s off - %s %s - - - %s", mac, s_children[i].board[0] ? s_children[i].board : "-",
                 s->version[0] ? s->version : "-", s_children[i].name);
        return;
    }
    ESP_LOGI(TAG, "@child %s on %d %s %s %u %08lx %lu %s", mac, s->rssi,
             s_children[i].board[0] ? s_children[i].board : "-", s->version[0] ? s->version : "-",
             (unsigned)s->kind, (unsigned long)s->crc, (unsigned long)s->length, s_children[i].name);
}

static void say_mac(const char *event, const uint8_t mac[LINK_MAC_LEN], const char *rest)
{
    char text[18];
    link_mac_text(mac, text);
    ESP_LOGI(TAG, "@%s %s%s%s", event, text, rest ? " " : "", rest ? rest : "");
}

// ---- The screen, on a child ----

#define BAR_W (BOARD_LCD_WIDTH - 40)
#define BAR_H 10
#define BAR_X 20
#define BAR_Y ((BOARD_LCD_HEIGHT - BAR_H) / 2)
#define GREEN 0x07E0
#define RED 0xF800
#define AMBER 0xFD20

void link_radio_flash(uint16_t colour)
{
    if (s_in.active) {
        return; // the transfer holds the screen
    }
    media_lock();
    screen_fill(colour);
    vTaskDelay(pdMS_TO_TICKS(600));
    media_redraw();
    media_unlock();
}

static void draw_progress(void)
{
    uint32_t step = s_in.total / 25 ? s_in.total / 25 : 1;
    if (s_in.got - s_in.drawn < step && s_in.got != s_in.total) {
        return;
    }
    s_in.drawn = s_in.got;
    int w = (int)((uint64_t)BAR_W * s_in.got / s_in.total);
    if (w > 0) {
        screen_fill_rect(BAR_X, BAR_Y, w, BAR_H, s_in.what == LINK_WHAT_FIRMWARE ? AMBER : 0xFFFF);
    }
}

// ---- A child receiving ----

static void in_abort(const char *why)
{
    if (!s_in.active) {
        return;
    }
    if (s_in.what == LINK_WHAT_FIRMWARE) {
        esp_ota_abort(s_in.ota);
    } else {
        media_write_abort();
    }
    s_in.active = false;
    media_redraw();
    media_unlock();
    ESP_LOGW(TAG, "transfer from the hub stopped: %s", why);
}

static uint8_t in_begin(const link_frame_t *f)
{
    if (f->payload_len < 9) {
        return LINK_ACK_DAMAGED;
    }
    uint8_t what = f->payload[0];
    uint32_t total = link_get_u32(f->payload + 1);
    in_abort("a new one started");
    if (what == LINK_WHAT_MEDIA) {
        if (total > media_capacity()) {
            return LINK_ACK_TOO_BIG;
        }
        media_lock();
        screen_fill(SCREEN_BACKGROUND);
        screen_fill_rect(BAR_X, BAR_Y, BAR_W, BAR_H, 0x4208);
        esp_err_t err = media_write_begin(total);
        if (err != ESP_OK) {
            media_redraw();
            media_unlock();
            return err == ESP_ERR_INVALID_SIZE ? LINK_ACK_TOO_BIG : LINK_ACK_FAILED;
        }
    } else if (what == LINK_WHAT_FIRMWARE) {
        const esp_partition_t *part = esp_ota_get_next_update_partition(NULL);
        if (!part || total > part->size) {
            return LINK_ACK_TOO_BIG;
        }
        media_lock();
        screen_fill(SCREEN_BACKGROUND);
        screen_fill_rect(BAR_X, BAR_Y, BAR_W, BAR_H, 0x4208);
        // Erases as it goes, so starting is quick.
        if (esp_ota_begin(part, OTA_WITH_SEQUENTIAL_WRITES, &s_in.ota) != ESP_OK) {
            media_redraw();
            media_unlock();
            return LINK_ACK_FAILED;
        }
        s_in.part = part;
    } else {
        return LINK_ACK_DAMAGED;
    }
    s_in.active = true;
    s_in.what = what;
    s_in.total = total;
    s_in.got = 0;
    s_in.drawn = 0;
    s_in.crc_want = link_get_u32(f->payload + 5);
    s_in.crc = 0;
    s_in.last_us = esp_timer_get_time();
    ESP_LOGI(TAG, "receiving %s from the hub (%lu bytes)", what == LINK_WHAT_FIRMWARE ? "new firmware" : "a picture",
             (unsigned long)total);
    return LINK_ACK_OK;
}

static uint8_t in_data(const link_frame_t *f, uint32_t *value)
{
    *value = s_in.got;
    if (!s_in.active) {
        return LINK_ACK_NO_TRANSFER;
    }
    if (f->payload_len < 5) {
        return LINK_ACK_DAMAGED;
    }
    uint32_t offset = link_get_u32(f->payload);
    const uint8_t *data = f->payload + 4;
    uint32_t n = (uint32_t)f->payload_len - 4;
    if (offset + n <= s_in.got) {
        return LINK_ACK_OK; // already here
    }
    if (offset != s_in.got) {
        return LINK_ACK_GAP;
    }
    if (s_in.got + n > s_in.total) {
        in_abort("more than announced");
        return LINK_ACK_DAMAGED;
    }
    esp_err_t err = s_in.what == LINK_WHAT_FIRMWARE ? esp_ota_write(s_in.ota, data, n) : media_write(data, n);
    if (err != ESP_OK) {
        in_abort(esp_err_to_name(err));
        return LINK_ACK_FAILED;
    }
    s_in.crc = media_crc32(s_in.crc, data, n);
    s_in.got += n;
    s_in.last_us = esp_timer_get_time();
    *value = s_in.got;
    draw_progress();
    return LINK_ACK_OK;
}

static uint8_t in_end(void)
{
    if (!s_in.active) {
        return LINK_ACK_NO_TRANSFER;
    }
    if (s_in.got != s_in.total || s_in.crc != s_in.crc_want) {
        in_abort("it arrived damaged");
        return LINK_ACK_DAMAGED;
    }
    uint8_t code = LINK_ACK_OK;
    if (s_in.what == LINK_WHAT_FIRMWARE) {
        esp_err_t err = esp_ota_end(s_in.ota);
        esp_app_desc_t desc;
        if (err == ESP_OK && (esp_ota_get_partition_description(s_in.part, &desc) != ESP_OK ||
                              strcmp(desc.project_name, esp_app_get_description()->project_name) != 0)) {
            err = ESP_ERR_OTA_VALIDATE_FAILED; // only the player
        }
#if CONFIG_ESPER_WIFI_UPDATE
        // Never back to an older version, as over Wi-Fi (wifi_update.c).
        if (err == ESP_OK && wu_version_older(desc.version, ESPER_FIRMWARE_VERSION)) {
            ESP_LOGW(TAG, "new firmware %s is older than this one: not used", desc.version);
            err = ESP_ERR_INVALID_VERSION;
        }
#endif
        if (err == ESP_OK) {
            err = esp_ota_set_boot_partition(s_in.part);
        }
        if (err != ESP_OK) {
            ESP_LOGW(TAG, "new firmware not used: %s", esp_err_to_name(err));
            code = err == ESP_ERR_OTA_VALIDATE_FAILED ? LINK_ACK_DAMAGED : LINK_ACK_FAILED;
        } else {
            ESP_LOGI(TAG, "new firmware is in %s: starting it", s_in.part->label);
            s_restart = true;
        }
    } else {
        esp_err_t err = media_write_end(); // checks the whole picture
        if (err != ESP_OK) {
            ESP_LOGW(TAG, "picture from the hub not saved: %s", esp_err_to_name(err));
            code = err == ESP_ERR_NO_MEM || err == ESP_FAIL ? LINK_ACK_FAILED : LINK_ACK_DAMAGED;
        } else {
            ESP_LOGI(TAG, "picture from the hub saved");
        }
    }
    s_in.active = false;
    media_redraw();
    media_unlock();
    return code;
}

// ---- A child and its hub ----

static void ack(uint32_t seq, uint8_t code, uint32_t value)
{
    s_last_ack.have = true;
    s_last_ack.seq = seq;
    s_last_ack.payload[0] = code;
    link_put_u32(s_last_ack.payload + 1, value);
    send_frame(s_hub.mac, s_hub.key, LINK_ACK, seq, s_nonce, s_last_ack.payload, 5);
}

static size_t status_payload(uint8_t p[STATUS_LEN], int heard)
{
    memset(p, 0, STATUS_LEN);
    link_put_u32(p, s_nonce);
    link_put_u32(p + 4, s_last_seq);
    link_put_text(p + 8, LINK_WORD_LEN, BOARD_ID);
    link_put_text(p + 20, LINK_WORD_LEN, ESPER_FIRMWARE_VERSION);
    link_put_u16(p + 32, BOARD_LCD_WIDTH);
    link_put_u16(p + 34, BOARD_LCD_HEIGHT);
    uint8_t kind = 0;
    uint32_t crc = 0, length = 0;
    if (!s_in.active && media_stored(&kind, &crc, &length)) {
        p[36] = kind;
        link_put_u32(p + 37, crc);
        link_put_u32(p + 41, length);
    }
    p[45] = (uint8_t)(int8_t)heard;
    link_put_u32(p + 46, (uint32_t)(esp_timer_get_time() / 1000000));
    return STATUS_LEN;
}

static void forget_hub(void)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    bool had = s_has_hub;
    uint8_t mac[LINK_MAC_LEN];
    memcpy(mac, s_hub.mac, LINK_MAC_LEN);
    s_has_hub = false;
    memset(&s_hub, 0, sizeof(s_hub));
    save();
    xSemaphoreGive(s_lock);
    if (had) {
        esp_now_del_peer(mac);
        ESP_LOGI(TAG, "not linked to a hub any more");
        say_me();
    }
}

// A hub nearby is adding boards.
static void child_offer(const rx_t *rx, const link_frame_t *f)
{
    if (s_has_hub || s_child_count || f->payload_len < LINK_PUB_LEN + LINK_NAME_LEN) {
        return; // linked already (as a child or as a hub)
    }
    char name[LINK_NAME_LEN + 1];
    link_get_text(f->payload + LINK_PUB_LEN, LINK_NAME_LEN, name);
    int64_t now = esp_timer_get_time();
    int near = link_near_rssi(f, LINK_PUB_LEN + LINK_NAME_LEN);
    if (rx->rssi < near) {
        if (now - s_far_logged_us > 3000000) {
            s_far_logged_us = now;
            ESP_LOGI(TAG, "%s is adding boards (heard at %d dBm, needs %d): hold this board right next to it", name,
                     rx->rssi, near);
        }
        return;
    }
    if (s_joining.active && memcmp(s_joining.hub, rx->mac, LINK_MAC_LEN) == 0 && now - s_joining.at_us < 1000000) {
        return; // answered it a moment ago
    }
    link_keypair_t k;
    uint8_t secret[32];
    if (!link_keypair_new(&k)) {
        ESP_LOGW(TAG, "can't make a key to link");
        return;
    }
    bool ok = link_keypair_secret(&k, f->payload, secret);
    if (ok) {
        link_derive_key(secret, rx->mac, s_mac, f->payload, k.pub, s_joining.key);
    }
    uint8_t p[LINK_PUB_LEN + 2 * LINK_WORD_LEN + 4 + 1];
    memcpy(p, k.pub, LINK_PUB_LEN);
    link_keypair_drop(&k);
    memset(secret, 0, sizeof(secret));
    if (!ok) {
        return;
    }
    link_put_text(p + LINK_PUB_LEN, LINK_WORD_LEN, BOARD_ID);
    link_put_text(p + LINK_PUB_LEN + LINK_WORD_LEN, LINK_WORD_LEN, ESPER_FIRMWARE_VERSION);
    link_put_u16(p + LINK_PUB_LEN + 2 * LINK_WORD_LEN, BOARD_LCD_WIDTH);
    link_put_u16(p + LINK_PUB_LEN + 2 * LINK_WORD_LEN + 2, BOARD_LCD_HEIGHT);
    p[LINK_PUB_LEN + 2 * LINK_WORD_LEN + 4] = BOARD_ANTENNA_DB;
    s_joining.active = true;
    memcpy(s_joining.hub, rx->mac, LINK_MAC_LEN);
    memcpy(s_joining.name, name, LINK_NAME_LEN);
    s_joining.name[LINK_NAME_LEN - 1] = '\0';
    s_joining.at_us = now;
    add_peer(rx->mac);
    send_frame(rx->mac, s_joining.key, LINK_ACCEPT, 0, s_nonce, p, sizeof(p));
    ESP_LOGI(TAG, "answering %s, which is adding boards (%d dBm)", name, rx->rssi);
}

static void child_bound(const rx_t *rx, const link_frame_t *f)
{
    if (!s_joining.active || memcmp(rx->mac, s_joining.hub, LINK_MAC_LEN) != 0 ||
        !link_verify(s_joining.key, rx->mac, s_mac, rx->data, rx->len) || f->nonce != s_nonce || f->seq != 1) {
        return;
    }
    xSemaphoreTake(s_lock, portMAX_DELAY);
    memset(&s_hub, 0, sizeof(s_hub));
    memcpy(s_hub.mac, rx->mac, LINK_MAC_LEN);
    memcpy(s_hub.key, s_joining.key, LINK_KEY_LEN);
    if (f->payload_len >= LINK_NAME_LEN) {
        link_get_text(f->payload, LINK_NAME_LEN - 1, s_hub.name);
    } else {
        memcpy(s_hub.name, s_joining.name, LINK_NAME_LEN);
    }
    s_has_hub = true;
    save();
    xSemaphoreGive(s_lock);
    s_last_seq = 1;
    s_last_ack.have = false;
    memset(&s_joining, 0, sizeof(s_joining));
    ESP_LOGI(TAG, "linked to %s: it can send to this screen now", s_hub.name);
    say_me();
    link_radio_flash(GREEN);
}

static void child_from_hub(const rx_t *rx, const link_frame_t *f)
{
    if (f->type == LINK_BOUND) {
        child_bound(rx, f);
        return;
    }
    if (!s_has_hub || memcmp(rx->mac, s_hub.mac, LINK_MAC_LEN) != 0 ||
        !link_verify(s_hub.key, rx->mac, s_mac, rx->data, rx->len)) {
        return;
    }
    if (f->type == LINK_PING) {
        uint8_t p[STATUS_LEN];
        send_frame(s_hub.mac, s_hub.key, LINK_STATUS, 0, f->nonce, p, status_payload(p, rx->rssi));
        return;
    }
    if (f->nonce != s_nonce) {
        return; // sent before this board last started: the hub asks how it is, then sends again
    }
    switch (link_seq_check(s_last_seq, f->seq)) {
    case LINK_SEQ_OLD:
        return;
    case LINK_SEQ_AGAIN:
        if (s_last_ack.have && s_last_ack.seq == f->seq) {
            send_frame(s_hub.mac, s_hub.key, LINK_ACK, f->seq, s_nonce, s_last_ack.payload, 5);
        }
        return;
    case LINK_SEQ_NEW:
        break;
    }
    s_last_seq = f->seq;
    uint8_t code = LINK_ACK_OK;
    uint32_t value = 0;
    switch (f->type) {
    case LINK_BEGIN:
        code = in_begin(f);
        break;
    case LINK_DATA:
        code = in_data(f, &value);
        break;
    case LINK_END:
        code = in_end();
        break;
    case LINK_CMD: {
        char line[LINK_TEXT_MAX + 1];
        size_t n = f->payload_len < LINK_TEXT_MAX ? f->payload_len : LINK_TEXT_MAX;
        memcpy(line, f->payload, n);
        line[n] = '\0';
        ESP_LOGI(TAG, "from the hub: %s", line);
        serial_cmd_run(line);
        break;
    }
    case LINK_TIME:
        if (f->payload_len >= 10) {
            clock_set_time((int64_t)link_get_u64(f->payload), (int16_t)link_get_u16(f->payload + 8));
        }
        break;
    case LINK_UNBIND:
        ack(f->seq, LINK_ACK_OK, 0);
        forget_hub();
        link_radio_flash(RED);
        return;
    default:
        return;
    }
    ack(f->seq, code, value);
    if (s_restart) {
        vTaskDelay(pdMS_TO_TICKS(300)); // let the answer go
        esp_restart();
    }
}

// ---- The hub and its children ----

// A board answered the offer: check it, keep it, and tell it it's in.
static void hub_accept(const rx_t *rx, const link_frame_t *f)
{
    if (!s_add.active || f->payload_len < LINK_PUB_LEN + 2 * LINK_WORD_LEN + 4) {
        return;
    }
    // A little looser than the board answering: it heard this one strongly enough.
    int near = link_near_rssi(f, LINK_PUB_LEN + 2 * LINK_WORD_LEN + 4) - 10;
    if (rx->rssi < near) {
        int64_t now = esp_timer_get_time();
        if (now - s_far_logged_us > 3000000) {
            s_far_logged_us = now;
            ESP_LOGI(TAG, "a board answered (heard at %d dBm, needs %d): hold it right next to this one", rx->rssi,
                     near);
        }
        return;
    }
    uint8_t secret[32], key[LINK_KEY_LEN];
    if (!link_keypair_secret(&s_add.keys, f->payload, secret)) {
        return;
    }
    link_derive_key(secret, s_mac, rx->mac, s_add.keys.pub, f->payload, key);
    memset(secret, 0, sizeof(secret));
    if (!link_verify(key, rx->mac, s_mac, rx->data, rx->len)) {
        ESP_LOGW(TAG, "a board answered with the wrong key");
        return;
    }
    xSemaphoreTake(s_lock, portMAX_DELAY);
    int i = find_child(rx->mac);
    bool known = i >= 0;
    if (!known) {
        if (s_child_count >= MAX_CHILDREN) {
            xSemaphoreGive(s_lock);
            ESP_LOGW(TAG, "this hub has %d boards already: forget one to add another", MAX_CHILDREN);
            return;
        }
        i = s_child_count++;
        memset(&s_children[i], 0, sizeof(peer_t));
        memcpy(s_children[i].mac, rx->mac, LINK_MAC_LEN);
        link_default_name(rx->mac, s_children[i].name);
    }
    memcpy(s_children[i].key, key, LINK_KEY_LEN);
    link_get_text(f->payload + LINK_PUB_LEN, LINK_WORD_LEN - 1, s_children[i].board);
    child_state_t *s = &s_state[i];
    memset(s, 0, sizeof(*s));
    s->nonce_known = true;
    s->nonce = f->nonce;
    s->seq = 1;
    s->on = true;
    s->rssi = rx->rssi;
    link_get_text(f->payload + LINK_PUB_LEN + LINK_WORD_LEN, LINK_WORD_LEN - 1, s->version);
    save();
    char name[LINK_NAME_LEN];
    memcpy(name, s_children[i].name, LINK_NAME_LEN);
    xSemaphoreGive(s_lock);
    add_peer(rx->mac);
    uint8_t p[LINK_NAME_LEN];
    link_put_text(p, LINK_NAME_LEN, near_name());
    send_frame(rx->mac, key, LINK_BOUND, 1, f->nonce, p, sizeof(p));
    char rest[80];
    snprintf(rest, sizeof(rest), "%s %s %s", s_children[i].board, s->version, name);
    ESP_LOGI(TAG, "%s %s (%d dBm)", known ? "added again:" : "added", name, rx->rssi);
    say_mac("added", rx->mac, rest);
}

static void hub_from_child(const rx_t *rx, const link_frame_t *f)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    int i = find_child(rx->mac);
    bool ok = i >= 0 && link_verify(s_children[i].key, rx->mac, s_mac, rx->data, rx->len);
    xSemaphoreGive(s_lock);
    if (!ok) {
        return;
    }
    switch (f->type) {
    case LINK_STATUS:
    case LINK_ACK:
        if (s_wait.on && s_wait.type == f->type && memcmp(s_wait.mac, rx->mac, LINK_MAC_LEN) == 0 &&
            (f->type == LINK_STATUS ? f->nonce : f->seq) == s_wait.match &&
            (f->type == LINK_STATUS || f->nonce == s_state[i].nonce)) {
            s_wait.len = f->payload_len < sizeof(s_wait.payload) ? f->payload_len : sizeof(s_wait.payload);
            memcpy(s_wait.payload, f->payload, s_wait.len);
            s_wait.rssi = rx->rssi;
            s_wait.on = false;
            xSemaphoreGive(s_answer);
        }
        break;
    case LINK_TIME_ASK: {
        xSemaphoreTake(s_lock, portMAX_DELAY);
        child_state_t *s = &s_state[i];
        // A new nonce means it restarted: its count of commands starts again.
        if (!s->nonce_known || s->nonce != f->nonce) {
            s->nonce_known = f->payload_len >= 4;
            s->nonce = f->nonce;
            s->seq = f->payload_len >= 4 ? link_get_u32(f->payload) : 0;
        }
        s->wants_time = true;
        xSemaphoreGive(s_lock);
        int64_t ms;
        int offset;
        if (!clock_time_now(&ms, &offset)) {
            // The website answers this line over USB, as it does for the hub's own clock.
            ESP_LOGI("clock", "needs the time for %s", s_children[i].name);
        }
        break;
    }
    case LINK_NOTE: {
        char text[LINK_TEXT_MAX + 1];
        size_t n = f->payload_len < LINK_TEXT_MAX ? f->payload_len : LINK_TEXT_MAX;
        memcpy(text, f->payload, n);
        text[n] = '\0';
        say_mac("note", rx->mac, text);
        break;
    }
    default:
        break;
    }
}

// Waits for the answer armed in s_wait.
static bool await(int ms)
{
    bool got = xSemaphoreTake(s_answer, pdMS_TO_TICKS(ms)) == pdTRUE;
    s_wait.on = false;
    return got;
}

static void arm(const uint8_t mac[LINK_MAC_LEN], uint8_t type, uint32_t match)
{
    xSemaphoreTake(s_answer, 0); // an answer that came too late for the last wait
    memcpy(s_wait.mac, mac, LINK_MAC_LEN);
    s_wait.type = type;
    s_wait.match = match;
    s_wait.on = true;
}

// Asks child `i` how it is. Hold s_exchange.
static bool ping(int i)
{
    uint8_t mac[LINK_MAC_LEN], key[LINK_KEY_LEN];
    memcpy(mac, s_children[i].mac, LINK_MAC_LEN);
    memcpy(key, s_children[i].key, LINK_KEY_LEN);
    uint32_t nonce = esp_random();
    for (int t = 0; t < 3; t++) {
        arm(mac, LINK_STATUS, nonce);
        send_frame(mac, key, LINK_PING, 0, nonce, NULL, 0);
        if (await(ANSWER_MS) && s_wait.len >= STATUS_LEN) {
            const uint8_t *p = s_wait.payload;
            xSemaphoreTake(s_lock, portMAX_DELAY);
            child_state_t *s = &s_state[i];
            s->nonce_known = true;
            s->nonce = link_get_u32(p);
            s->seq = link_get_u32(p + 4);
            s->on = true;
            s->rssi = s_wait.rssi;
            link_get_text(p + 8, LINK_WORD_LEN - 1, s_children[i].board);
            link_get_text(p + 20, LINK_WORD_LEN - 1, s->version);
            s->kind = p[36];
            s->crc = link_get_u32(p + 37);
            s->length = link_get_u32(p + 41);
            xSemaphoreGive(s_lock);
            return true;
        }
    }
    s_state[i].on = false;
    return false;
}

// Sends a command to child `i` and waits for its answer: the ACK's code, or
// -1 when it didn't answer. `value` gets the ACK's value.
static int command(int i, uint8_t type, const void *payload, size_t len, int wait_ms, int tries, uint32_t *value)
{
    xSemaphoreTake(s_exchange, portMAX_DELAY);
    int code = -1;
    if (s_state[i].nonce_known || ping(i)) {
        uint8_t mac[LINK_MAC_LEN], key[LINK_KEY_LEN];
        memcpy(mac, s_children[i].mac, LINK_MAC_LEN);
        memcpy(key, s_children[i].key, LINK_KEY_LEN);
        for (int round = 0; round < 2 && code < 0; round++) {
            uint32_t seq = ++s_state[i].seq;
            for (int t = 0; t < tries && code < 0; t++) {
                arm(mac, LINK_ACK, seq);
                send_frame(mac, key, type, seq, s_state[i].nonce, payload, len);
                if (await(wait_ms) && s_wait.len >= 5) {
                    code = s_wait.payload[0];
                    if (value) {
                        *value = link_get_u32(s_wait.payload + 1);
                    }
                }
            }
            // No answer: it may have restarted (a new nonce). Ask how it is, then try once more.
            if (code < 0 && (round > 0 || !ping(i))) {
                break;
            }
        }
    }
    if (code < 0) {
        s_state[i].on = false;
    }
    xSemaphoreGive(s_exchange);
    return code;
}

static const char *why(int code)
{
    switch (code) {
    case -1:
        return "off";
    case LINK_ACK_BUSY:
        return "busy";
    case LINK_ACK_TOO_BIG:
        return "too-big";
    case LINK_ACK_DAMAGED:
        return "damaged";
    case LINK_ACK_GAP:
    case LINK_ACK_NO_TRANSFER:
        return "lost";
    default:
        return "failed";
    }
}

// ---- The link task ----

static void stop_adding(void)
{
    if (s_add.active) {
        s_add.active = false;
        link_keypair_drop(&s_add.keys);
        ESP_LOGI(TAG, "stopped adding boards");
    }
    ESP_LOGI(TAG, "@adding 0");
}

static void tick(void)
{
    near_tick();
    int64_t now = esp_timer_get_time();
    if (s_add.active) {
        if (now >= s_add.until_us) {
            stop_adding();
        } else if (now - s_add.offered_us >= OFFER_EVERY_MS * 1000) {
            s_add.offered_us = now;
            uint8_t p[LINK_PUB_LEN + LINK_NAME_LEN + 1];
            memcpy(p, s_add.keys.pub, LINK_PUB_LEN);
            link_put_text(p + LINK_PUB_LEN, LINK_NAME_LEN, near_name());
            p[LINK_PUB_LEN + LINK_NAME_LEN] = BOARD_ANTENNA_DB;
            send_frame(BROADCAST, NULL, LINK_OFFER, 0, 0, p, sizeof(p));
        }
    }
    if (s_in.active && now - s_in.last_us > STALL_US) {
        in_abort("nothing came for 15 s");
    }
    // Children whose clocks asked for the time, once this hub knows it. Never
    // waits for the exchange lock: whoever holds it may be waiting on this task.
    int64_t ms;
    int offset;
    if (s_child_count && clock_time_now(&ms, &offset) && xSemaphoreTake(s_exchange, 0) == pdTRUE) {
        for (int i = 0; i < s_child_count; i++) {
            child_state_t *s = &s_state[i];
            if (!s->wants_time || !s->nonce_known) {
                continue;
            }
            s->wants_time = false;
            uint8_t p[10];
            clock_time_now(&ms, &offset);
            link_put_u64(p, (uint64_t)ms);
            link_put_u16(p + 8, (uint16_t)(int16_t)offset);
            send_frame(s_children[i].mac, s_children[i].key, LINK_TIME, ++s->seq, s->nonce, p, sizeof(p));
            ESP_LOGI(TAG, "sent the time to %s", s_children[i].name);
        }
        xSemaphoreGive(s_exchange);
    }
}

static void task(void *arg)
{
    for (;;) {
        rx_t *rx = NULL;
        if (xQueueReceive(s_rx, &rx, pdMS_TO_TICKS(TICK_MS)) == pdTRUE) {
            link_frame_t f;
            if (link_frame_parse(rx->data, rx->len, &f)) {
                switch (f.type) {
                case LINK_OFFER:
                    child_offer(rx, &f);
                    break;
                case LINK_ACCEPT:
                    hub_accept(rx, &f);
                    break;
                case LINK_STATUS:
                case LINK_ACK:
                case LINK_TIME_ASK:
                case LINK_NOTE:
                    hub_from_child(rx, &f);
                    break;
                case LINK_PAIR:
                case LINK_PAIR_ACCEPT:
                case LINK_PAIR_DONE:
                case LINK_PRESENCE:
                    near_frame(rx->mac, rx->rssi, rx->data, rx->len, &f);
                    break;
                default:
                    child_from_hub(rx, &f);
                    break;
                }
            }
            free(rx);
        }
        tick();
    }
}

// ---- Commands from the website (serial task) ----

// The word at the start of `*text`, if it is `word`: moves past it and the spaces after.
static bool take(const char **text, const char *word)
{
    size_t n = strlen(word);
    if (strncmp(*text, word, n) != 0 || ((*text)[n] != ' ' && (*text)[n] != '\0')) {
        return false;
    }
    *text += n;
    while (**text == ' ') {
        (*text)++;
    }
    return true;
}

// Reads "MAC " off the front of `*text`: the child's index, or -1.
static int take_child(const char **text, uint8_t mac[LINK_MAC_LEN])
{
    if (!link_mac_parse(*text, mac)) {
        return -1;
    }
    *text += 17;
    while (**text == ' ') {
        (*text)++;
    }
    xSemaphoreTake(s_lock, portMAX_DELAY);
    int i = find_child(mac);
    xSemaphoreGive(s_lock);
    return i;
}

static void list(bool ask)
{
    say_me();
    for (int i = 0; i < s_child_count; i++) {
        if (ask) {
            xSemaphoreTake(s_exchange, portMAX_DELAY);
            ping(i);
            xSemaphoreGive(s_exchange);
        }
        say_child(i);
    }
    ESP_LOGI(TAG, "@list");
}

static void start_adding(void)
{
    if (s_has_hub) {
        ESP_LOGW(TAG, "this board is linked to %s, so it can't add boards: make it leave first", s_hub.name);
        ESP_LOGI(TAG, "@fail - child");
        return;
    }
    if (!s_add.active && !link_keypair_new(&s_add.keys)) {
        ESP_LOGI(TAG, "@fail - failed");
        return;
    }
    s_add.until_us = esp_timer_get_time() + ADD_MS * 1000LL;
    s_add.offered_us = 0;
    s_add.active = true;
    ESP_LOGI(TAG, "adding boards for %d s: hold each one right next to this board", ADD_MS / 1000);
    ESP_LOGI(TAG, "@adding %d", ADD_MS / 1000);
}

static void forget(int i)
{
    uint8_t mac[LINK_MAC_LEN];
    memcpy(mac, s_children[i].mac, LINK_MAC_LEN);
    command(i, LINK_UNBIND, NULL, 0, ANSWER_MS, 3, NULL); // it may be off: forget it anyway
    xSemaphoreTake(s_lock, portMAX_DELAY);
    ESP_LOGI(TAG, "forgot %s", s_children[i].name);
    for (int j = i; j + 1 < s_child_count; j++) {
        s_children[j] = s_children[j + 1];
        s_state[j] = s_state[j + 1];
    }
    s_child_count--;
    save();
    xSemaphoreGive(s_lock);
    esp_now_del_peer(mac);
    say_mac("ok", mac, NULL);
}

static void run_on(int i, const char *line)
{
    int code = command(i, LINK_CMD, line, strlen(line), ANSWER_MS, TRIES, NULL);
    if (code == LINK_ACK_OK) {
        say_mac("ok", s_children[i].mac, NULL);
    } else {
        say_mac("fail", s_children[i].mac, why(code));
    }
}

static void send_begin(int i, const char *rest)
{
    uint8_t what = take(&rest, "media") ? LINK_WHAT_MEDIA : take(&rest, "firmware") ? LINK_WHAT_FIRMWARE : 0;
    char *end = NULL;
    unsigned long total = strtoul(rest, &end, 10);
    unsigned long crc = end ? strtoul(end, NULL, 16) : 0;
    if (!what || !total) {
        say_mac("fail", s_children[i].mac, "damaged");
        return;
    }
    s_out.active = false;
    uint8_t p[9];
    p[0] = what;
    link_put_u32(p + 1, (uint32_t)total);
    link_put_u32(p + 5, (uint32_t)crc);
    int code = command(i, LINK_BEGIN, p, sizeof(p), 2000, 3, NULL);
    if (code != LINK_ACK_OK) {
        say_mac("fail", s_children[i].mac, why(code));
        return;
    }
    memcpy(s_out.mac, s_children[i].mac, LINK_MAC_LEN);
    s_out.total = (uint32_t)total;
    s_out.sent = 0;
    s_out.active = true;
    char size[21];
    snprintf(size, sizeof(size), "%lu", total);
    say_mac("ready", s_out.mac, size);
}

// Copies this hub's own firmware to child `i`, straight from its flash: no
// need to send it over USB, which is far slower. Only for a child of the same
// board, since each board's build has its own pins.
static void update_child(int i)
{
    uint8_t mac[LINK_MAC_LEN];
    memcpy(mac, s_children[i].mac, LINK_MAC_LEN);
    if (s_children[i].board[0] && strcmp(s_children[i].board, BOARD_ID) != 0) {
        say_mac("fail", mac, "other-board");
        return;
    }
    const esp_partition_t *running = esp_ota_get_running_partition();
    esp_partition_pos_t pos = {.offset = running->address, .size = running->size};
    esp_image_metadata_t meta;
    uint8_t *buf = malloc(4 + LINK_DATA_MAX);
    if (!buf || esp_image_get_metadata(&pos, &meta) != ESP_OK) {
        free(buf);
        say_mac("fail", mac, "failed");
        return;
    }
    uint32_t total = meta.image_len;
    uint32_t crc = 0;
    for (uint32_t at = 0; at < total; at += LINK_DATA_MAX) {
        uint32_t n = total - at < LINK_DATA_MAX ? total - at : LINK_DATA_MAX;
        esp_partition_read(running, at, buf, n);
        crc = media_crc32(crc, buf, n);
    }
    uint8_t p[9];
    p[0] = LINK_WHAT_FIRMWARE;
    link_put_u32(p + 1, total);
    link_put_u32(p + 5, crc);
    int code = command(i, LINK_BEGIN, p, sizeof(p), 2000, 3, NULL);
    char rest[24];
    if (code == LINK_ACK_OK) {
        snprintf(rest, sizeof(rest), "%lu", (unsigned long)total);
        say_mac("ready", mac, rest);
        ESP_LOGI(TAG, "copying firmware %s (%lu bytes) to %s", ESPER_FIRMWARE_VERSION, (unsigned long)total,
                 s_children[i].name);
    }
    uint32_t piece = (uint32_t)(s_frame_max - LINK_HEADER_LEN - LINK_TAG_LEN - 4);
    if (piece > LINK_DATA_MAX) {
        piece = LINK_DATA_MAX;
    }
    uint32_t said = 0;
    for (uint32_t at = 0; code == LINK_ACK_OK && at < total; at += piece) {
        uint32_t n = total - at < piece ? total - at : piece;
        link_put_u32(buf, at);
        esp_partition_read(running, at, buf + 4, n);
        code = command(i, LINK_DATA, buf, 4 + n, ANSWER_MS, TRIES, NULL);
        if (code == LINK_ACK_OK && (at + n - said >= 32768 || at + n == total)) {
            said = at + n;
            snprintf(rest, sizeof(rest), "%lu", (unsigned long)said);
            say_mac("ack", mac, rest);
        }
    }
    free(buf);
    if (code == LINK_ACK_OK) {
        code = command(i, LINK_END, NULL, 0, END_MS, 2, NULL);
    } else if (code >= 0) {
        command(i, LINK_END, NULL, 0, ANSWER_MS, 2, NULL); // incomplete: it stops and lets go of the screen
    }
    if (code == LINK_ACK_OK) {
        s_state[i].nonce_known = false; // it restarts on the new firmware
        say_mac("done", mac, NULL);
    } else {
        say_mac("fail", mac, why(code));
    }
}

static void say_sent(const char *event)
{
    char rest[12];
    snprintf(rest, sizeof(rest), "%lu", (unsigned long)s_out.sent);
    say_mac(event, s_out.mac, rest);
}

// A whole chunk came over USB: pass it on in frames.
static void chunk_done(void)
{
    if (media_crc32(0, s_out.chunk, s_out.chunk_len) != s_out.chunk_crc || s_out.chunk_offset != s_out.sent) {
        say_sent("again"); // send it again from here
        return;
    }
    int i = find_child(s_out.mac);
    if (i < 0) {
        s_out.active = false;
        say_mac("fail", s_out.mac, "lost");
        return;
    }
    size_t piece = s_frame_max - LINK_HEADER_LEN - LINK_TAG_LEN - 4;
    uint8_t p[4 + LINK_DATA_MAX];
    for (uint32_t at = 0; at < s_out.chunk_len; at += piece) {
        uint32_t n = s_out.chunk_len - at < piece ? s_out.chunk_len - at : (uint32_t)piece;
        link_put_u32(p, s_out.sent + at);
        memcpy(p + 4, s_out.chunk + at, n);
        uint32_t got = 0;
        int code = command(i, LINK_DATA, p, 4 + n, ANSWER_MS, TRIES, &got);
        if (code != LINK_ACK_OK) {
            s_out.active = false;
            say_mac("fail", s_out.mac, why(code));
            return;
        }
    }
    s_out.sent += s_out.chunk_len;
    say_sent("ack");
}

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
    uint8_t mac[LINK_MAC_LEN] = {0}; // all zeros in answers to an address that didn't read
    if (*rest == '?' || *rest == '\0') {
        list(false);
    } else if (take(&rest, "ping")) {
        list(true);
    } else if (take(&rest, "add")) {
        if (take(&rest, "stop")) {
            stop_adding();
        } else {
            start_adding();
        }
    } else if (take(&rest, "name")) {
        int i = take_child(&rest, mac);
        if (i >= 0 && *rest) {
            xSemaphoreTake(s_lock, portMAX_DELAY);
            link_put_text((uint8_t *)s_children[i].name, LINK_NAME_LEN, rest);
            save();
            xSemaphoreGive(s_lock);
            say_mac("ok", mac, NULL);
        } else {
            say_mac("fail", mac, "lost");
        }
    } else if (take(&rest, "forget")) {
        int i = take_child(&rest, mac);
        if (i >= 0) {
            forget(i);
        } else {
            say_mac("ok", mac, NULL); // not one of its boards anyway
        }
    } else if (take(&rest, "leave")) {
        forget_hub();
        say_me();
    } else if (take(&rest, "cmd")) {
        if (take(&rest, "all")) {
            for (int i = 0; i < s_child_count; i++) {
                run_on(i, rest);
            }
        } else {
            int i = take_child(&rest, mac);
            if (i >= 0 && *rest) {
                run_on(i, rest);
            } else {
                say_mac("fail", mac, "lost");
            }
        }
    } else if (take(&rest, "update")) {
        int i = take_child(&rest, mac);
        if (i >= 0) {
            update_child(i);
        } else {
            say_mac("fail", mac, "lost");
        }
    } else if (take(&rest, "send")) {
        int i = take_child(&rest, mac);
        if (i >= 0) {
            send_begin(i, rest);
        } else {
            say_mac("fail", mac, "lost");
        }
    } else if (take(&rest, "data")) {
        char *end = NULL;
        unsigned long offset = strtoul(rest, &end, 10);
        unsigned long n = end ? strtoul(end, &end, 10) : 0;
        unsigned long crc = end ? strtoul(end, NULL, 16) : 0;
        if (n == 0 || n > LINK_DATA_MAX) {
            ESP_LOGW(TAG, "a piece of %lu bytes: at most %d", n, LINK_DATA_MAX);
            if (s_out.active) {
                say_sent("again");
            }
            return 0;
        }
        s_out.chunk_offset = (uint32_t)offset;
        s_out.chunk_len = (uint32_t)n;
        s_out.chunk_crc = (uint32_t)crc;
        s_out.chunk_got = 0;
        return n; // the raw bytes come next
    } else if (take(&rest, "end")) {
        int i = s_out.active ? find_child(s_out.mac) : -1;
        if (i < 0) {
            ESP_LOGI(TAG, "@fail - lost");
            return 0;
        }
        s_out.active = false;
        int code = command(i, LINK_END, NULL, 0, END_MS, 2, NULL);
        if (code == LINK_ACK_OK) {
            say_mac("done", s_out.mac, NULL);
            s_state[i].nonce_known = false; // new firmware restarts it; a picture changes what it shows
        } else {
            say_mac("fail", s_out.mac, why(code));
        }
    } else if (take(&rest, "cancel")) {
        int i = s_out.active ? find_child(s_out.mac) : -1;
        s_out.active = false;
        if (i >= 0) {
            command(i, LINK_END, NULL, 0, ANSWER_MS, 2, NULL); // incomplete: it stops and lets go of the screen
        }
    } else {
        ESP_LOGW(TAG, "unknown: %s", line);
    }
    return 0;
}

void link_serial_data(const uint8_t *data, size_t len)
{
    size_t room = s_out.chunk_len - s_out.chunk_got;
    size_t n = len < room ? len : room;
    memcpy(s_out.chunk + s_out.chunk_got, data, n);
    s_out.chunk_got += (uint32_t)n;
    if (s_out.chunk_got == s_out.chunk_len && s_out.chunk_len) {
        if (s_out.active) {
            chunk_done();
        } else {
            ESP_LOGI(TAG, "@fail - lost"); // no transfer to add it to
        }
        s_out.chunk_len = 0;
    }
}

void link_serial_data_stalled(void)
{
    s_out.chunk_len = 0;
    if (s_out.active) {
        say_sent("again");
    }
}

// ---- A child's own messages ----

void link_ask_time(void)
{
    if (!s_started || !s_has_hub) {
        return;
    }
    uint8_t p[4];
    link_put_u32(p, s_last_seq);
    send_frame(s_hub.mac, s_hub.key, LINK_TIME_ASK, ++s_own_seq, s_nonce, p, sizeof(p));
}

void link_note(const char *text)
{
    if (!s_started || !s_has_hub) {
        return;
    }
    size_t n = strlen(text);
    send_frame(s_hub.mac, s_hub.key, LINK_NOTE, ++s_own_seq, s_nonce, text, n < LINK_TEXT_MAX ? n : LINK_TEXT_MAX);
}

// ---- Starting ----

static esp_err_t radio_start(void)
{
    esp_err_t err = esp_event_loop_create_default();
    ESP_RETURN_ON_FALSE(err == ESP_OK || err == ESP_ERR_INVALID_STATE, err, TAG, "event loop");
    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_RETURN_ON_ERROR(esp_wifi_init(&cfg), TAG, "Wi-Fi");
    ESP_RETURN_ON_ERROR(esp_wifi_set_storage(WIFI_STORAGE_RAM), TAG, "Wi-Fi storage");
    ESP_RETURN_ON_ERROR(esp_wifi_set_mode(WIFI_MODE_STA), TAG, "Wi-Fi mode");
    ESP_RETURN_ON_ERROR(esp_wifi_start(), TAG, "Wi-Fi start");
    esp_wifi_set_ps(WIFI_PS_NONE); // always listening, for the hub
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
    s_lock = xSemaphoreCreateMutex();
    s_tx_lock = xSemaphoreCreateMutex();
    s_exchange = xSemaphoreCreateMutex();
    s_sent = xSemaphoreCreateBinary();
    s_answer = xSemaphoreCreateBinary();
    s_rx = xQueueCreate(RX_QUEUE, sizeof(rx_t *));
    ESP_RETURN_ON_FALSE(s_lock && s_tx_lock && s_exchange && s_sent && s_answer && s_rx, ESP_ERR_NO_MEM, TAG,
                        "no memory");
    ESP_RETURN_ON_FALSE(psa_crypto_init() == PSA_SUCCESS, ESP_FAIL, TAG, "crypto");
    load();
    ESP_RETURN_ON_ERROR(radio_start(), TAG, "radio");
    s_nonce = esp_random();
    near_start(); // this board's name and the boards it's paired with
    for (int i = 0; i < s_child_count; i++) {
        add_peer(s_children[i].mac);
    }
    if (s_has_hub) {
        add_peer(s_hub.mac);
    }
    ESP_RETURN_ON_FALSE(xTaskCreate(task, "link", 6144, NULL, 5, NULL) == pdPASS, ESP_ERR_NO_MEM, TAG, "no task");
    s_started = true;
    char mac[18];
    link_mac_text(s_mac, mac);
    if (s_has_hub) {
        ESP_LOGI(TAG, "%s (%s): linked to %s", near_name(), mac, s_hub.name);
    } else if (s_child_count) {
        ESP_LOGI(TAG, "%s (%s): hub for %d board%s", near_name(), mac, s_child_count, s_child_count == 1 ? "" : "s");
    } else {
        ESP_LOGI(TAG, "%s (%s): not linked", near_name(), mac);
    }
    ESP_LOGI(TAG, "radio on channel %d, frames up to %u bytes", CHANNEL, (unsigned)s_frame_max);
    return ESP_OK;
}
