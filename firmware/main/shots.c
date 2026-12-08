// See shots.h. Tips come from the gyro board (imu.h): which tilt counts as a
// shot depends on where the screen is placed (imu_core.h), and the liquid
// follows the gyro whichever way it leans. Without one nothing is tipped, and
// the count only changes from the website.
#include "shots.h"
#include <stdlib.h>
#include "esp_check.h"
#include "esp_log.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "imu.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "nvs.h"
#include "screen.h"
#include "shots_core.h"

static const char *TAG = "shots";

#define FRAME_MS 33     // about 30 frames a second
// Tipped as long as the placement asks (imu_core.h) counts one, then:
#define UPRIGHT_MS 250  // upright this long before it can count again
#define BETWEEN_MS 700  // and never two counts closer together than this

// Big enough for a band upright (80 x 170) or sideways (40 x 320), and the
// rows around it the wobble reads.
#define BAND_PIXELS (80 * SHOTS_SCREEN_W)
#define SCRATCH_PIXELS ((40 + 2 * SHOTS_MARGIN) * SHOTS_SCREEN_H)
#define HALF_SCRATCH_PIXELS ((20 + 2 * SHOTS_MARGIN) * SHOTS_SCREEN_H)

static const char *const DRINK_NAMES[SHOTS_DRINKS] = {"beer", "tequila", "cognac", "cocktail"};
static const char *const PLACE_NAMES[SHOTS_PLACES] = {"flat", "forehead", "left", "right"};

static shots_t *s_shots;
static uint16_t *s_band[2]; // the second is optional: without it bands go out one at a time
static uint16_t *s_scratch;
static uint16_t *s_scratch2; // optional too: the other core's, for drawing half of each band
static uint32_t s_crc;
static int64_t s_start_us;
// Sent over USB, until drawn (-1: nothing).
static volatile int s_request = -1;
static volatile int s_request_drink = -1;
static volatile int s_request_turn = -1;
static volatile int s_request_place = -1;
static volatile bool s_report;

static int s_timed_level = -1; // the groggy level the frame time was last logged for

static int s_place;         // where the screen goes: which tilt counts (imu_core.h)
static bool s_gyro;         // there's a gyro board to read
static bool s_gyro_tipped;  // what it reads, with some give (imu_tipped)
static int s_gyro_misses;   // readings in a row it didn't answer

static bool s_tipped;      // tipped, once held long enough
static bool s_reading;     // its last reading, and since when
static int64_t s_reading_us;
static int64_t s_counted_us;

// The count, drink, turn and place go in NVS with the CRC of the counter they
// belong to, so sending a new counter starts from its own.
static void save(void)
{
    nvs_handle_t nvs;
    if (nvs_open("shots", NVS_READWRITE, &nvs) != ESP_OK) {
        return;
    }
    nvs_set_u32(nvs, "crc", s_crc);
    nvs_set_u16(nvs, "count", (uint16_t)s_shots->count);
    nvs_set_u8(nvs, "drink", (uint8_t)s_shots->drink);
    nvs_set_u8(nvs, "turn", (uint8_t)s_shots->turn);
    nvs_set_u8(nvs, "place", (uint8_t)s_place);
    nvs_commit(nvs);
    nvs_close(nvs);
}

// What NVS holds for this counter, over what it was sent with.
static void load_saved(int *count, int *drink, int *turn, int *place)
{
    nvs_handle_t nvs;
    if (nvs_open("shots", NVS_READONLY, &nvs) != ESP_OK) {
        return;
    }
    uint32_t crc = 0;
    uint16_t c = 0;
    uint8_t d = 0, t = 0, pl = 0;
    if (nvs_get_u32(nvs, "crc", &crc) == ESP_OK && crc == s_crc) {
        if (nvs_get_u16(nvs, "count", &c) == ESP_OK && c <= SHOTS_MAX) {
            *count = c;
        }
        if (nvs_get_u8(nvs, "drink", &d) == ESP_OK && d < SHOTS_DRINKS) {
            *drink = d;
        }
        if (nvs_get_u8(nvs, "turn", &t) == ESP_OK) {
            *turn = t & 3;
        }
        if (nvs_get_u8(nvs, "place", &pl) == ESP_OK && pl < SHOTS_PLACES) {
            *place = pl;
        }
    }
    nvs_close(nvs);
}

// The count and look go in the log for the website.
static void log_count(const char *how)
{
    ESP_LOGI(TAG, "count %d%s", s_shots->count, how);
}

static void log_look(void)
{
    ESP_LOGI(TAG, "drink %s, turn %d, place %s", DRINK_NAMES[s_shots->drink], s_shots->turn, PLACE_NAMES[s_place]);
}


#define GYRO_LOST 30 // readings in a row (a second) before it says so

// Reads the gyro board, once a frame before drawing (the last frame has gone
// out, so the screen's lines are quiet): tipped the way that counts where it's
// placed or not, and how far the liquid leans.
static void read_gyro(void)
{
    imu_poll();
    imu_tilt_t t;
    if (!imu_tilt_now(s_place, s_shots->turn, &t)) {
        if (++s_gyro_misses == GYRO_LOST) {
            ESP_LOGW(TAG, "the gyro board stopped answering: check its wires");
        }
        return;
    }
    if (s_gyro_misses >= GYRO_LOST) {
        ESP_LOGI(TAG, "the gyro board answers again");
    }
    s_gyro_misses = 0;
    s_gyro_tipped = imu_tipped(imu_tip(&t, s_place), s_gyro_tipped, s_place);
    shots_set_lean(s_shots, t.lean, t.rise);
}

// Sends bands to the screen from the other core, so the next band is worked
// out while this one goes: a frame then takes as long as the slower of the two.
static SemaphoreHandle_t s_send_go;
static SemaphoreHandle_t s_send_done;
static shots_place_t s_send_at;
static const uint16_t *s_send_band;

static void sender(void *arg)
{
    for (;;) {
        xSemaphoreTake(s_send_go, portMAX_DELAY);
        screen_draw(s_send_at.x, s_send_at.y, s_send_at.w, s_send_at.h, s_send_band);
        xSemaphoreGive(s_send_done);
    }
}

// The other core also works out the second half of each band while this one
// does the first: the pixels are the same either way, in half the time.
static SemaphoreHandle_t s_half_go;
static SemaphoreHandle_t s_half_done;
static int s_half_y, s_half_rows;
static uint16_t *s_half_out;
static int s_half_row_step, s_half_x_step;

static void helper(void *arg)
{
    for (;;) {
        xSemaphoreTake(s_half_go, portMAX_DELAY);
        shots_render(s_shots, s_half_y, s_half_rows, s_half_out, s_half_row_step, s_half_x_step, s_scratch2);
        xSemaphoreGive(s_half_done);
    }
}

static bool start_sender(void)
{
    if (s_send_go) {
        return true;
    }
#if configNUMBER_OF_CORES < 2
    // A single-core chip (the C3): pinning to core 1 would stop the program.
    return false;
#endif
    s_send_go = xSemaphoreCreateBinary();
    s_send_done = xSemaphoreCreateBinary();
    s_half_go = xSemaphoreCreateBinary();
    s_half_done = xSemaphoreCreateBinary();
    // Sending mostly waits on the screen, so it comes first on that core.
    if (!s_send_go || !s_send_done || !s_half_go || !s_half_done ||
        xTaskCreatePinnedToCore(sender, "shots send", 3072, NULL, 5, NULL, 1) != pdPASS ||
        xTaskCreatePinnedToCore(helper, "shots draw", 6144, NULL, 4, NULL, 1) != pdPASS) {
        ESP_LOGW(TAG, "no second core: everything on this one");
        return false;
    }
    return true;
}

// Works out rows y..y+rows-1 into `band`, laid out to land on the screen at `at`.
static void render_band(int y, int rows, uint16_t *band, const shots_place_t *at)
{
    uint16_t *out = band + at->start;
    if (!s_scratch2 || rows < 2) {
        shots_render(s_shots, y, rows, out, at->row_step, at->x_step, s_scratch);
        return;
    }
    int first = rows / 2;
    s_half_y = y + first;
    s_half_rows = rows - first;
    s_half_out = out + first * at->row_step;
    s_half_row_step = at->row_step;
    s_half_x_step = at->x_step;
    xSemaphoreGive(s_half_go);
    shots_render(s_shots, y, first, out, at->row_step, at->x_step, s_scratch);
    xSemaphoreTake(s_half_done, portMAX_DELAY);
}

void shots_close(void)
{
    free(s_shots);
    free(s_band[0]);
    free(s_band[1]);
    free(s_scratch);
    free(s_scratch2);
    s_shots = NULL;
    s_band[0] = s_band[1] = NULL;
    s_scratch = s_scratch2 = NULL;
}

bool shots_showing(void)
{
    return s_shots != NULL;
}

esp_err_t shots_open(const esp_partition_t *part, uint32_t offset, uint32_t length, uint32_t crc)
{
    shots_close();
    uint8_t payload[SHOTS_PAYLOAD_BYTES] = {0};
    uint32_t n = length < sizeof(payload) ? length : sizeof(payload);
    ESP_RETURN_ON_ERROR(esp_partition_read(part, offset, payload, n), TAG, "read");
    int drink = 0, turn = 0, place = 0;
    int count = shots_parse(payload, n, &drink, &turn, &place);
    ESP_RETURN_ON_FALSE(count >= 0, ESP_ERR_INVALID_STATE, TAG, "not a shot counter");

    s_shots = calloc(1, sizeof(shots_t));
    s_band[0] = malloc(BAND_PIXELS * sizeof(uint16_t));
    s_scratch = malloc(SCRATCH_PIXELS * sizeof(uint16_t));
    if (!s_shots || !s_band[0] || !s_scratch) {
        shots_close();
        ESP_LOGE(TAG, "no memory");
        return ESP_ERR_NO_MEM;
    }
    if (start_sender()) { // fine without either
        s_band[1] = malloc(BAND_PIXELS * sizeof(uint16_t));
        s_scratch2 = malloc(HALF_SCRATCH_PIXELS * sizeof(uint16_t));
    }
    s_crc = crc;
    load_saved(&count, &drink, &turn, &place);
    s_place = place;
    shots_init(s_shots, count, esp_random(), drink, turn);
    save();

    s_gyro = imu_ready();
    s_gyro_tipped = false;
    s_gyro_misses = 0;
    if (s_gyro) {
        read_gyro();
    }
    // Already tipped at the start doesn't count.
    s_tipped = s_reading = s_gyro_tipped;
    s_reading_us = esp_timer_get_time();
    s_counted_us = 0;
    s_request = s_request_drink = s_request_turn = s_request_place = -1;
    s_timed_level = -1;
    log_count("");
    log_look();
    if (!s_gyro) {
        ESP_LOGW(TAG, "no gyro board: nothing counts tips, so the count only changes from the website");
    } else if (s_tipped) {
        ESP_LOGI(TAG, "tipped already: it counts once it has stood upright");
    }
    return ESP_OK;
}

static void read_tilt(int64_t now)
{
    bool tipped = s_gyro_tipped;
    if (tipped != s_reading) {
        s_reading = tipped;
        s_reading_us = now;
        return;
    }
    if (tipped == s_tipped) {
        return;
    }
    int64_t held_ms = (now - s_reading_us) / 1000;
    if (tipped) {
        if (held_ms < IMU_PLACE[s_place].hold_ms || (s_counted_us && (now - s_counted_us) / 1000 < BETWEEN_MS)) {
            return;
        }
        s_tipped = true;
        s_counted_us = now;
        if (shots_set_tilt(s_shots, true)) {
            save();
            // The way it threw the liquid (shots_core.h).
            static const char *const WAYS[5] = {" (tipped towards the bottom)", " (tipped to the left)", " (tipped)",
                                                " (tipped to the right)", " (tipped towards the top)"};
            log_count(WAYS[s_shots->tilt + 2]);
        }
    } else if (held_ms >= UPRIGHT_MS) {
        s_tipped = false;
        shots_set_tilt(s_shots, false);
        ESP_LOGI(TAG, "upright again: the next tip counts");
    }
}

static int64_t s_render_us; // of the last frame, the time spent working out pixels

static esp_err_t draw(void)
{
    s_render_us = 0;
    int h = shots_height(s_shots);
    int band = shots_band_rows(s_shots);
    bool sending = false;
    for (int y = 0, k = 0; y < h; y += band) {
        int rows = h - y < band ? h - y : band;
        shots_place_t at = shots_place(s_shots, y, rows);
        int64_t start = esp_timer_get_time();
        render_band(y, rows, s_band[k], &at);
        s_render_us += esp_timer_get_time() - start;
        if (!s_band[1]) {
            ESP_RETURN_ON_ERROR(screen_draw_queued(at.x, at.y, at.w, at.h, s_band[0]), TAG, "draw");
            continue;
        }
        // Each band is worked out in one buffer while the other goes to the screen.
        if (sending) {
            xSemaphoreTake(s_send_done, portMAX_DELAY);
        }
        s_send_at = at;
        s_send_band = s_band[k];
        xSemaphoreGive(s_send_go);
        sending = true;
        k ^= 1;
    }
    if (sending) {
        xSemaphoreTake(s_send_done, portMAX_DELAY);
    } else {
        screen_wait();
    }
    return ESP_OK;
}

esp_err_t shots_show(uint32_t *delay_ms)
{
    ESP_RETURN_ON_FALSE(s_shots, ESP_ERR_INVALID_STATE, TAG, "not open");
    s_start_us = esp_timer_get_time();
    int64_t start = s_start_us;
    ESP_RETURN_ON_ERROR(draw(), TAG, "draw");
    ESP_LOGI(TAG, "drew shot counter %dx%d in %lld ms", shots_width(s_shots), shots_height(s_shots),
             (long long)((esp_timer_get_time() - start) / 1000));
    *delay_ms = FRAME_MS;
    return ESP_OK;
}

esp_err_t shots_next(uint32_t *delay_ms)
{
    ESP_RETURN_ON_FALSE(s_shots, ESP_ERR_INVALID_STATE, TAG, "not open");
    int64_t now = esp_timer_get_time();
    int request = s_request;
    if (request >= 0) {
        s_request = -1;
        shots_set_count(s_shots, request);
        save();
        log_count(" (set over USB)");
    }
    int drink = s_request_drink;
    int turn = s_request_turn;
    int place = s_request_place;
    if (drink >= 0 || turn >= 0 || place >= 0) {
        s_request_drink = s_request_turn = s_request_place = -1;
        shots_set_look(s_shots, drink >= 0 ? drink : s_shots->drink, turn >= 0 ? turn : s_shots->turn);
        if (place >= 0 || turn >= 0) {
            // Upright means something else now: start afresh, not counting
            // however it happens to be tipped.
            s_place = place >= 0 ? place : s_place;
            s_gyro_tipped = false;
            if (s_gyro) {
                read_gyro();
            }
            s_tipped = s_reading = s_gyro_tipped;
            s_reading_us = now;
            shots_set_tilt(s_shots, false);
        }
        save();
        log_look();
        s_timed_level = -1; // sideways draws differently: time it again
    }
    if (s_report) {
        s_report = false;
        log_count("");
        log_look();
        imu_tilt_t t;
        if (s_gyro && imu_tilt_now(s_place, s_shots->turn, &t)) {
            ESP_LOGI(TAG, "gyro board: tipped %d deg the way that counts (%d to count): %s now", imu_tip(&t, s_place),
                     IMU_PLACE[s_place].tip_deg, s_gyro_tipped ? "tipped" : "upright");
        } else if (!s_gyro) {
            ESP_LOGI(TAG, "no gyro board found at start-up: nothing counts tips");
        }
    }
    if (s_gyro) {
        read_gyro();
    }
    read_tilt(now);
    shots_advance(s_shots, (uint32_t)((now - s_start_us) / 1000));
    ESP_RETURN_ON_ERROR(draw(), TAG, "draw");
    // The groggier, the more there is to work out per pixel: say how long it takes.
    int level = shots_level(s_shots->count);
    if (level != s_timed_level) {
        s_timed_level = level;
        ESP_LOGI(TAG, "groggy level %d: a frame takes %lld ms (%lld ms working out pixels)", level,
                 (long long)((esp_timer_get_time() - now) / 1000), (long long)(s_render_us / 1000));
    }
    *delay_ms = FRAME_MS;
    return ESP_OK;
}

void shots_request_count(int count)
{
    s_request = count < 0 ? 0 : count > SHOTS_MAX ? SHOTS_MAX : count;
}

void shots_request_place(int place)
{
    s_request_place = place < 0 ? 0 : place >= SHOTS_PLACES ? SHOTS_PLACES - 1 : place;
}

void shots_request_drink(int drink)
{
    s_request_drink = drink < 0 ? 0 : drink >= SHOTS_DRINKS ? SHOTS_DRINKS - 1 : drink;
}

void shots_request_turn(int turn)
{
    s_request_turn = turn & 3;
}

void shots_request_report(void)
{
    s_report = true;
}
