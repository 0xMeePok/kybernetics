// One ESPER board running the real radio and Proximity (firmware/main/link.c
// and near.c) on a computer, for the website's tests (src/near/nearSim.test.ts).
// Several of these, each its own process, pass ESP-NOW frames to each other as
// UDP datagrams on localhost, so paired boards can be tested together without
// the boards.
//
//   link_sim --mac MAC --base PORT [--rssi DBM] [--nvs DIR] [--tap FILE]
//
// A board listens on port BASE + the last byte of its MAC; a broadcast goes to
// BASE+1 .. BASE+15. How strongly two boards hear each other is the weaker of
// their --rssi values. Its "serial port" is stdin and stdout: stdin takes the
// website's lines ("link ?", "near ..."), plus "rssi DBM" for tests, which
// changes how strongly this board is heard. Log lines go to stdout as ESP-IDF
// prints them, and the stand-ins print "SIM ..." lines for what happened to
// the screen. --tap writes each frame this board sends, as hex, one per line.
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#include "esp_event.h"
#include "esp_log.h"
#include "esp_now.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "link.h"
#include "link_core.h"
#include "media.h"
#include "near.h"
#include "nvs.h"
#include "psa/crypto.h"
#include "screen.h"

static uint8_t s_mac[6];
static int s_base;
static volatile int s_rssi = -30;
static const char *s_nvs_dir = ".";
static FILE *s_tap;
static pthread_mutex_t s_out = PTHREAD_MUTEX_INITIALIZER;

static int64_t now_us(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000000 + t.tv_nsec / 1000;
}

static const int64_t *start_us(void)
{
    static int64_t start;
    if (!start) {
        start = now_us();
    }
    return &start;
}

static void say(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
static void say(const char *fmt, ...)
{
    pthread_mutex_lock(&s_out);
    va_list args;
    va_start(args, fmt);
    vprintf(fmt, args);
    va_end(args);
    printf("\n");
    fflush(stdout);
    pthread_mutex_unlock(&s_out);
}

void sim_log(char level, const char *tag, const char *fmt, ...)
{
    char text[512];
    va_list args;
    va_start(args, fmt);
    vsnprintf(text, sizeof(text), fmt, args);
    va_end(args);
    say("%c (%lld) %s: %s", level, (long long)((now_us() - *start_us()) / 1000), tag, text);
}

const char *esp_err_to_name(esp_err_t err)
{
    static char text[16];
    snprintf(text, sizeof(text), "0x%x", (unsigned)err);
    return err == ESP_OK ? "ESP_OK" : text;
}

// ---- FreeRTOS on pthreads ----

struct sim_sem {
    pthread_mutex_t m;
    pthread_cond_t c;
    int count, max;
};

static struct sim_sem *sem_new(int count, int max)
{
    struct sim_sem *s = calloc(1, sizeof(*s));
    pthread_mutex_init(&s->m, NULL);
    pthread_cond_init(&s->c, NULL);
    s->count = count;
    s->max = max;
    return s;
}

static void deadline(struct timespec *t, TickType_t ms)
{
    clock_gettime(CLOCK_REALTIME, t);
    t->tv_sec += ms / 1000;
    t->tv_nsec += (long)(ms % 1000) * 1000000;
    if (t->tv_nsec >= 1000000000) {
        t->tv_sec++;
        t->tv_nsec -= 1000000000;
    }
}

SemaphoreHandle_t xSemaphoreCreateMutex(void)
{
    return sem_new(1, 1);
}

SemaphoreHandle_t xSemaphoreCreateBinary(void)
{
    return sem_new(0, 1);
}

BaseType_t xSemaphoreTake(SemaphoreHandle_t s, TickType_t wait)
{
    struct timespec t;
    deadline(&t, wait == portMAX_DELAY ? 1000000000u : wait);
    pthread_mutex_lock(&s->m);
    while (s->count == 0) {
        if (wait == 0 || pthread_cond_timedwait(&s->c, &s->m, &t) == ETIMEDOUT) {
            if (s->count == 0) {
                pthread_mutex_unlock(&s->m);
                return pdFALSE;
            }
        }
    }
    s->count--;
    pthread_mutex_unlock(&s->m);
    return pdTRUE;
}

BaseType_t xSemaphoreGive(SemaphoreHandle_t s)
{
    pthread_mutex_lock(&s->m);
    BaseType_t ok = s->count < s->max;
    if (ok) {
        s->count++;
        pthread_cond_signal(&s->c);
    }
    pthread_mutex_unlock(&s->m);
    return ok;
}

struct sim_queue {
    pthread_mutex_t m;
    pthread_cond_t c;
    size_t length, item, head, count;
    uint8_t *items;
};

QueueHandle_t xQueueCreate(size_t length, size_t item)
{
    struct sim_queue *q = calloc(1, sizeof(*q));
    pthread_mutex_init(&q->m, NULL);
    pthread_cond_init(&q->c, NULL);
    q->length = length;
    q->item = item;
    q->items = calloc(length, item);
    return q;
}

BaseType_t xQueueSend(QueueHandle_t q, const void *item, TickType_t wait)
{
    pthread_mutex_lock(&q->m);
    BaseType_t ok = q->count < q->length;
    if (ok) {
        memcpy(q->items + ((q->head + q->count) % q->length) * q->item, item, q->item);
        q->count++;
        pthread_cond_signal(&q->c);
    }
    pthread_mutex_unlock(&q->m);
    return ok;
}

BaseType_t xQueueReceive(QueueHandle_t q, void *item, TickType_t wait)
{
    struct timespec t;
    deadline(&t, wait);
    pthread_mutex_lock(&q->m);
    while (q->count == 0) {
        if (pthread_cond_timedwait(&q->c, &q->m, &t) == ETIMEDOUT && q->count == 0) {
            pthread_mutex_unlock(&q->m);
            return pdFALSE;
        }
    }
    memcpy(item, q->items + q->head * q->item, q->item);
    q->head = (q->head + 1) % q->length;
    q->count--;
    pthread_mutex_unlock(&q->m);
    return pdTRUE;
}

struct task_start {
    TaskFunction_t fn;
    void *arg;
};

static void *run_task(void *p)
{
    struct task_start start = *(struct task_start *)p;
    free(p);
    start.fn(start.arg);
    return NULL;
}

BaseType_t xTaskCreate(TaskFunction_t fn, const char *name, uint32_t stack, void *arg, int prio, void *handle)
{
    struct task_start *start = malloc(sizeof(*start));
    start->fn = fn;
    start->arg = arg;
    pthread_t thread;
    if (pthread_create(&thread, NULL, run_task, start) != 0) {
        return pdFALSE;
    }
    pthread_detach(thread);
    return pdPASS;
}

void vTaskDelay(TickType_t ticks)
{
    usleep((useconds_t)ticks * 1000);
}

TickType_t xTaskGetTickCount(void)
{
    return (TickType_t)(now_us() / 1000);
}

// ---- The chip ----

int64_t esp_timer_get_time(void)
{
    return now_us() - *start_us();
}

uint32_t esp_random(void)
{
    return arc4random();
}

esp_err_t esp_event_loop_create_default(void)
{
    return ESP_OK;
}

// ---- NVS ----

static void nvs_path(const char *key, char *out, size_t size)
{
    snprintf(out, size, "%s/%s", s_nvs_dir, key);
}

esp_err_t nvs_open(const char *space, nvs_open_mode_t mode, nvs_handle_t *out)
{
    *out = 1;
    return ESP_OK;
}

esp_err_t nvs_get_blob(nvs_handle_t h, const char *key, void *out, size_t *len)
{
    char path[512];
    nvs_path(key, path, sizeof(path));
    FILE *f = fopen(path, "rb");
    if (!f) {
        return ESP_ERR_NOT_FOUND;
    }
    size_t n = fread(out, 1, *len, f);
    fclose(f);
    *len = n;
    return ESP_OK;
}

esp_err_t nvs_set_blob(nvs_handle_t h, const char *key, const void *value, size_t len)
{
    char path[512];
    nvs_path(key, path, sizeof(path));
    FILE *f = fopen(path, "wb");
    if (!f) {
        return ESP_FAIL;
    }
    fwrite(value, 1, len, f);
    fclose(f);
    return ESP_OK;
}

esp_err_t nvs_erase_key(nvs_handle_t h, const char *key)
{
    char path[512];
    nvs_path(key, path, sizeof(path));
    unlink(path);
    return ESP_OK;
}

esp_err_t nvs_commit(nvs_handle_t h)
{
    return ESP_OK;
}

void nvs_close(nvs_handle_t h)
{
}

// ---- Keys: a stand-in exchange with X25519's shape ----

static uint8_t s_pubs[64][32];
static uint32_t s_next_key = 1;

psa_status_t psa_crypto_init(void)
{
    return PSA_SUCCESS;
}

psa_status_t psa_generate_key(const psa_key_attributes_t *a, psa_key_id_t *id)
{
    uint32_t n = s_next_key++ % 64;
    for (int i = 0; i < 32; i++) {
        s_pubs[n][i] = (uint8_t)arc4random();
    }
    *id = n ? n : 64;
    return PSA_SUCCESS;
}

psa_status_t psa_export_public_key(psa_key_id_t id, uint8_t *out, size_t size, size_t *len)
{
    memcpy(out, s_pubs[id % 64], 32);
    *len = 32;
    return PSA_SUCCESS;
}

psa_status_t psa_raw_key_agreement(int alg, psa_key_id_t id, const uint8_t *peer, size_t peer_len, uint8_t *out,
                                   size_t size, size_t *len)
{
    // Both sides hash the two public keys in the same order, so they agree.
    const uint8_t *mine = s_pubs[id % 64];
    bool first = memcmp(mine, peer, 32) < 0;
    link_sha256_t s;
    link_sha256_init(&s);
    link_sha256_update(&s, first ? mine : peer, 32);
    link_sha256_update(&s, first ? peer : mine, 32);
    link_sha256_final(&s, out);
    *len = 32;
    return PSA_SUCCESS;
}

psa_status_t psa_destroy_key(psa_key_id_t id)
{
    return PSA_SUCCESS;
}

// ---- The radio: ESP-NOW over UDP ----

static int s_sock = -1;
static esp_now_recv_cb_t s_recv;
static esp_now_send_cb_t s_sent;
static uint8_t s_peers[20][6];
static int s_peer_count;

static int port_for(const uint8_t mac[6])
{
    return s_base + mac[5];
}

static void *listen_air(void *arg)
{
    uint8_t buf[2048];
    for (;;) {
        ssize_t n = recv(s_sock, buf, sizeof(buf), 0);
        if (n < 8) {
            continue;
        }
        // [sender's MAC][sender's rssi][frame]
        int heard = (int8_t)buf[6] < s_rssi ? (int8_t)buf[6] : s_rssi;
        wifi_pkt_rx_ctrl_t rx = {.rssi = heard};
        uint8_t me[6];
        memcpy(me, s_mac, 6);
        esp_now_recv_info_t info = {.src_addr = buf, .des_addr = me, .rx_ctrl = &rx};
        if (s_recv) {
            s_recv(&info, buf + 7, (int)n - 7);
        }
    }
    return NULL;
}

esp_err_t esp_wifi_init(const wifi_init_config_t *config)
{
    return ESP_OK;
}
esp_err_t esp_wifi_set_storage(wifi_storage_t storage)
{
    return ESP_OK;
}
esp_err_t esp_wifi_set_mode(wifi_mode_t mode)
{
    return ESP_OK;
}
esp_err_t esp_wifi_start(void)
{
    return ESP_OK;
}
esp_err_t esp_wifi_set_ps(wifi_ps_type_t type)
{
    return ESP_OK;
}
esp_err_t esp_wifi_set_max_tx_power(int8_t power)
{
    return ESP_OK;
}

esp_err_t esp_wifi_set_channel(uint8_t primary, wifi_second_chan_t second)
{
    return ESP_OK;
}
esp_err_t esp_wifi_get_mac(wifi_interface_t ifx, uint8_t mac[6])
{
    memcpy(mac, s_mac, 6);
    return ESP_OK;
}

esp_err_t esp_now_init(void)
{
    s_sock = socket(AF_INET, SOCK_DGRAM, 0);
    struct sockaddr_in at = {.sin_family = AF_INET, .sin_port = htons((uint16_t)port_for(s_mac))};
    at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (s_sock < 0 || bind(s_sock, (struct sockaddr *)&at, sizeof(at)) != 0) {
        say("SIM can't listen on port %d: %s", port_for(s_mac), strerror(errno));
        return ESP_FAIL;
    }
    pthread_t thread;
    pthread_create(&thread, NULL, listen_air, NULL);
    pthread_detach(thread);
    return ESP_OK;
}

esp_err_t esp_now_get_version(uint32_t *version)
{
    *version = 2;
    return ESP_OK;
}

esp_err_t esp_now_register_recv_cb(esp_now_recv_cb_t cb)
{
    s_recv = cb;
    return ESP_OK;
}

esp_err_t esp_now_register_send_cb(esp_now_send_cb_t cb)
{
    s_sent = cb;
    return ESP_OK;
}

bool esp_now_is_peer_exist(const uint8_t *mac)
{
    for (int i = 0; i < s_peer_count; i++) {
        if (memcmp(s_peers[i], mac, 6) == 0) {
            return true;
        }
    }
    return false;
}

esp_err_t esp_now_add_peer(const esp_now_peer_info_t *peer)
{
    if (s_peer_count >= 20) {
        return ESP_FAIL;
    }
    memcpy(s_peers[s_peer_count++], peer->peer_addr, 6);
    return ESP_OK;
}

esp_err_t esp_now_del_peer(const uint8_t *mac)
{
    for (int i = 0; i < s_peer_count; i++) {
        if (memcmp(s_peers[i], mac, 6) == 0) {
            memmove(s_peers[i], s_peers[i + 1], (size_t)(s_peer_count - i - 1) * 6);
            s_peer_count--;
            return ESP_OK;
        }
    }
    return ESP_ERR_NOT_FOUND;
}

static void send_to(int port, const uint8_t *packet, size_t len)
{
    struct sockaddr_in at = {.sin_family = AF_INET, .sin_port = htons((uint16_t)port)};
    at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    sendto(s_sock, packet, len, 0, (struct sockaddr *)&at, sizeof(at));
}

esp_err_t esp_now_send(const uint8_t *mac, const uint8_t *data, size_t len)
{
    if (!esp_now_is_peer_exist(mac)) {
        return 0x3069; // ESP_ERR_ESPNOW_NOT_FOUND
    }
    uint8_t packet[7 + 1470];
    memcpy(packet, s_mac, 6);
    packet[6] = (uint8_t)(int8_t)s_rssi;
    memcpy(packet + 7, data, len);
    static const uint8_t all[6] = {0xff, 0xff, 0xff, 0xff, 0xff, 0xff};
    if (memcmp(mac, all, 6) == 0) {
        for (int i = 1; i <= 15; i++) {
            if (i != s_mac[5]) {
                send_to(s_base + i, packet, 7 + len);
            }
        }
    } else {
        send_to(port_for(mac), packet, 7 + len);
    }
    if (s_tap) {
        pthread_mutex_lock(&s_out);
        fprintf(s_tap, "%02x%02x%02x%02x%02x%02x ", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
        for (size_t i = 0; i < len; i++) {
            fprintf(s_tap, "%02x", data[i]);
        }
        fprintf(s_tap, "\n");
        fflush(s_tap);
        pthread_mutex_unlock(&s_out);
    }
    if (s_sent) {
        s_sent(NULL, ESP_NOW_SEND_SUCCESS);
    }
    return ESP_OK;
}

// ---- The screen ----

static SemaphoreHandle_t s_media_lock;

esp_err_t screen_fill(uint16_t rgb565)
{
    say("SIM screen %04x", rgb565);
    return ESP_OK;
}

esp_err_t screen_fill_rect(int x, int y, int w, int h, uint16_t rgb565)
{
    return ESP_OK;
}

void media_lock(void)
{
    xSemaphoreTake(s_media_lock, portMAX_DELAY);
}

void media_unlock(void)
{
    xSemaphoreGive(s_media_lock);
}

void media_redraw(void)
{
}

// ---- Its serial port ----

static bool read_exact(uint8_t *buf, size_t len)
{
    size_t got = 0;
    while (got < len) {
        ssize_t n = read(0, buf + got, len - got);
        if (n <= 0) {
            return false;
        }
        got += (size_t)n;
    }
    return true;
}

int main(int argc, char **argv)
{
    start_us();
    for (int i = 1; i + 1 < argc; i += 2) {
        if (strcmp(argv[i], "--mac") == 0) {
            link_mac_parse(argv[i + 1], s_mac);
        } else if (strcmp(argv[i], "--base") == 0) {
            s_base = atoi(argv[i + 1]);
        } else if (strcmp(argv[i], "--rssi") == 0) {
            s_rssi = atoi(argv[i + 1]);
        } else if (strcmp(argv[i], "--nvs") == 0) {
            s_nvs_dir = argv[i + 1];
        } else if (strcmp(argv[i], "--tap") == 0) {
            s_tap = fopen(argv[i + 1], "a");
        }
    }
    s_media_lock = xSemaphoreCreateMutex();
    if (link_start() != ESP_OK) {
        say("SIM link didn't start");
        return 1;
    }
    say("SIM ready");

    char line[256];
    size_t len = 0;
    uint8_t byte;
    while (read_exact(&byte, 1)) {
        if (byte != '\n') {
            if (len < sizeof(line) - 1) {
                line[len++] = (char)byte;
            }
            continue;
        }
        line[len] = '\0';
        len = 0;
        if (strncmp(line, "link", 4) == 0) {
            link_serial_line(line);
        } else if (strncmp(line, "near", 4) == 0) {
            near_serial_line(line);
        } else if (strncmp(line, "rssi ", 5) == 0) {
            s_rssi = atoi(line + 5);
            say("SIM rssi %d", s_rssi);
        } else if (strcmp(line, "quit") == 0) {
            break;
        }
    }
    return 0;
}
