#include "screen.h"

#include <string.h>
#include "board.h"
#include "driver/ledc.h"
#include "esp_check.h"
#include "esp_heap_caps.h"
#include "esp_lcd_panel_io.h"
#include "esp_log.h"
#include "esp_lcd_panel_ops.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

static const char *TAG = "screen";

// Rows sent per SPI transfer. Two buffers of this size live in DMA RAM, so one
// can be filled while the other is going out to the screen.
#define CHUNK_ROWS 20
#define CHUNK_PIXELS (BOARD_LCD_WIDTH * CHUNK_ROWS)

// Turn the menuconfig switches (defined or not) into true/false.
#ifdef CONFIG_ESPER_SCREEN_INVERT_COLORS
#define LCD_INVERT true
#else
#define LCD_INVERT false
#endif
#ifdef CONFIG_ESPER_SCREEN_MIRROR_X
#define LCD_MIRROR_X true
#else
#define LCD_MIRROR_X false
#endif
#ifdef CONFIG_ESPER_SCREEN_MIRROR_Y
#define LCD_MIRROR_Y true
#else
#define LCD_MIRROR_Y false
#endif

static esp_lcd_panel_handle_t s_panel;
static uint16_t *s_buf[2];       // big-endian RGB565, as the screen wants it
static SemaphoreHandle_t s_done; // given once per finished transfer
static int s_in_flight;          // transfers queued and not yet finished
static int s_next_buf;           // which buffer the next chunk goes in

// The backlight is dimmed by switching it on and off 10,000 times a second
// (PWM); how much of the time it's on sets the brightness.
#define BL_MODE LEDC_LOW_SPEED_MODE
#define BL_TIMER LEDC_TIMER_0
#define BL_CHANNEL LEDC_CHANNEL_0
#define BL_BITS 10
#define BL_FULL (1 << BL_BITS) // on all the time
static bool s_bl_on;
static int s_bl_percent = 100;
static int s_top; // rows kept for a notice (screen_keep_top)

static esp_err_t send(int x, int y, int w, int h, const uint16_t *src, int src_stride);

static bool on_trans_done(esp_lcd_panel_io_handle_t io, esp_lcd_panel_io_event_data_t *edata,
                          void *user_ctx)
{
    BaseType_t woken = pdFALSE;
    xSemaphoreGiveFromISR(s_done, &woken);
    return woken == pdTRUE;
}

esp_err_t screen_init(void)
{
    // screen_sleep() held the backlight pin low through deep sleep: let it go.
    gpio_hold_dis(BOARD_LCD_PIN_BL);
    ledc_timer_config_t bl_timer = {
        .speed_mode = BL_MODE,
        .duty_resolution = BL_BITS,
        .timer_num = BL_TIMER,
        .freq_hz = 10000,
        .clk_cfg = LEDC_AUTO_CLK,
    };
    ESP_RETURN_ON_ERROR(ledc_timer_config(&bl_timer), TAG, "backlight timer");
    ledc_channel_config_t bl = {
        .gpio_num = BOARD_LCD_PIN_BL,
        .speed_mode = BL_MODE,
        .channel = BL_CHANNEL,
        .timer_sel = BL_TIMER,
        .duty = 0, // keep dark until the first picture is up
    };
    ESP_RETURN_ON_ERROR(ledc_channel_config(&bl), TAG, "backlight pin");

    for (int i = 0; i < 2; i++) {
        s_buf[i] = heap_caps_malloc(CHUNK_PIXELS * 2, MALLOC_CAP_DMA);
        ESP_RETURN_ON_FALSE(s_buf[i], ESP_ERR_NO_MEM, TAG, "no DMA memory");
    }
    s_done = xSemaphoreCreateCounting(2, 0);
    ESP_RETURN_ON_FALSE(s_done, ESP_ERR_NO_MEM, TAG, "no semaphore");

    spi_bus_config_t bus = {
        .sclk_io_num = BOARD_LCD_PIN_SCLK,
        .mosi_io_num = BOARD_LCD_PIN_MOSI,
        .miso_io_num = BOARD_LCD_PIN_MISO,
        .quadwp_io_num = -1,
        .quadhd_io_num = -1,
        .max_transfer_sz = CHUNK_PIXELS * 2 + 8,
    };
    ESP_RETURN_ON_ERROR(spi_bus_initialize(BOARD_LCD_SPI_HOST, &bus, SPI_DMA_CH_AUTO), TAG, "spi");

    esp_lcd_panel_io_handle_t io = NULL;
    esp_lcd_panel_io_spi_config_t io_cfg = {
        .cs_gpio_num = BOARD_LCD_PIN_CS,
        .dc_gpio_num = BOARD_LCD_PIN_DC,
        .spi_mode = 0,
        .pclk_hz = CONFIG_ESPER_SCREEN_PIXEL_CLOCK_MHZ * 1000 * 1000,
        .trans_queue_depth = 4,
        .on_color_trans_done = on_trans_done,
        .lcd_cmd_bits = 8,
        .lcd_param_bits = 8,
    };
    ESP_RETURN_ON_ERROR(esp_lcd_new_panel_io_spi((esp_lcd_spi_bus_handle_t)BOARD_LCD_SPI_HOST,
                                                 &io_cfg, &io), TAG, "panel io");

    esp_lcd_panel_dev_config_t panel_cfg = {
        .reset_gpio_num = BOARD_LCD_PIN_RST,
#if CONFIG_ESPER_SCREEN_BGR
        .rgb_ele_order = LCD_RGB_ELEMENT_ORDER_BGR,
#else
        .rgb_ele_order = LCD_RGB_ELEMENT_ORDER_RGB,
#endif
        .bits_per_pixel = 16,
    };
    ESP_RETURN_ON_ERROR(board_lcd_new_panel(io, &panel_cfg, &s_panel), TAG, "panel");
    ESP_RETURN_ON_ERROR(esp_lcd_panel_reset(s_panel), TAG, "reset");
    ESP_RETURN_ON_ERROR(esp_lcd_panel_init(s_panel), TAG, "init");
    ESP_RETURN_ON_ERROR(esp_lcd_panel_invert_color(s_panel, LCD_INVERT), TAG, "invert");
    ESP_RETURN_ON_ERROR(esp_lcd_panel_swap_xy(s_panel, BOARD_LCD_SWAP_XY), TAG, "swap");
    ESP_RETURN_ON_ERROR(esp_lcd_panel_mirror(s_panel, LCD_MIRROR_X, LCD_MIRROR_Y), TAG, "mirror");
    ESP_RETURN_ON_ERROR(esp_lcd_panel_set_gap(s_panel, BOARD_LCD_GAP_X, BOARD_LCD_GAP_Y), TAG, "gap");
    // The whole glass black, so the strips beside a smaller picture stay dark.
    memset(s_buf[0], 0, CHUNK_PIXELS * 2);
    memset(s_buf[1], 0, CHUNK_PIXELS * 2);
    esp_err_t err = send(0, 0, BOARD_PANEL_WIDTH, BOARD_PANEL_HEIGHT, NULL, 0);
    screen_wait();
    ESP_RETURN_ON_ERROR(err, TAG, "clear");
    return esp_lcd_panel_disp_on_off(s_panel, true);
}

static void backlight_apply(void)
{
    // Eyes see brightness roughly as the square of the light, so 50% looks
    // half as bright (a quarter of the time on).
    uint32_t p = (uint32_t)s_bl_percent;
    uint32_t duty = s_bl_on ? (BL_FULL * p * p + 5000) / 10000 : 0;
    if (s_bl_on && duty == 0) {
        duty = 1;
    }
    ledc_set_duty(BL_MODE, BL_CHANNEL, duty);
    ledc_update_duty(BL_MODE, BL_CHANNEL);
}

void screen_backlight(bool on)
{
    s_bl_on = on;
    backlight_apply();
}

void screen_brightness(int percent)
{
    percent = percent < 1 ? 1 : percent > 100 ? 100 : percent;
    if (percent == s_bl_percent) {
        return;
    }
    s_bl_percent = percent;
    ESP_LOGI(TAG, "brightness %d%%", percent);
    backlight_apply();
}

void screen_sleep(void)
{
    screen_wait();
    s_bl_on = false;
    backlight_apply();
    ledc_stop(BL_MODE, BL_CHANNEL, 0);
    esp_lcd_panel_disp_on_off(s_panel, false);
    esp_lcd_panel_disp_sleep(s_panel, true);
    // Asleep, the pins let go, and a floating backlight pin can glow: hold it
    // low until screen_init() starts again.
    gpio_set_direction(BOARD_LCD_PIN_BL, GPIO_MODE_OUTPUT);
    gpio_set_level(BOARD_LCD_PIN_BL, 0);
    gpio_hold_en(BOARD_LCD_PIN_BL);
    gpio_deep_sleep_hold_en();
}

static inline uint16_t to_be(uint16_t v)
{
    return (uint16_t)((v >> 8) | (v << 8));
}

void screen_wait(void)
{
    while (s_in_flight > 0) {
        xSemaphoreTake(s_done, portMAX_DELAY);
        s_in_flight--;
    }
}

// The next DMA buffer to fill, once the transfer that last used it is done.
static uint16_t *next_buffer(void)
{
    if (s_in_flight == 2) {
        xSemaphoreTake(s_done, portMAX_DELAY); // the older transfer used this buffer
        s_in_flight--;
    }
    return s_buf[s_next_buf];
}

// Queues `buf` for the glass rectangle at (x, y), w x h.
static esp_err_t queue(int x, int y, int w, int h, uint16_t *buf)
{
    esp_err_t err = esp_lcd_panel_draw_bitmap(s_panel, x, y, x + w, y + h, buf);
    s_next_buf ^= 1;
    if (err == ESP_OK) {
        s_in_flight++;
    }
    return err;
}

// Queues rows double-buffered through DMA RAM, returning once the last chunk
// is queued (screen_wait() waits for it to go out). With `src`, each chunk is
// converted from host-order pixels; without it, the buffers already hold one
// colour and are sent as they are. In glass coordinates.
static esp_err_t send(int x, int y, int w, int h, const uint16_t *src, int src_stride)
{
    int rows_per_chunk = CHUNK_PIXELS / w;
    esp_err_t err = ESP_OK;

    for (int row = 0; row < h && err == ESP_OK; row += rows_per_chunk) {
        int count = h - row < rows_per_chunk ? h - row : rows_per_chunk;
        uint16_t *buf = next_buffer();
        if (src) {
            for (int r = 0; r < count; r++) {
                const uint16_t *line = src + (size_t)(row + r) * src_stride;
                uint16_t *out = buf + r * w;
                for (int i = 0; i < w; i++) {
                    out[i] = to_be(line[i]);
                }
            }
        }
        err = queue(x, y + row, w, count, buf);
    }
    return err;
}

#if BOARD_PANEL_SCALED
// The picture is 170x320 and the glass smaller (the T-Display's 135x240), so
// it's drawn 3/4 size: every 4 pixels across and down become 3. Glass pixel d
// takes most of picture pixel primary(d) and the rest of its neighbour, or
// all of primary(d) when the neighbour isn't in the same draw. Each glass
// pixel has exactly one primary, so two draws next to each other never both
// write it, and a draw lined up on 4 pixels (as pictures and bands are) blends
// right up to its edges.
#define SCALED_W 128                                   // 170 x 3/4, rounded up
#define SCALED_X ((BOARD_PANEL_WIDTH - SCALED_W) / 2)  // centred: 3 columns in

static const uint8_t PRIMARY_AT[3] = {0, 1, 3};
static const uint8_t PRIMARY_WEIGHT[3] = {3, 2, 3}; // in quarters; the neighbour gets the rest

static inline int primary(int d)
{
    return 4 * (d / 3) + PRIMARY_AT[d % 3];
}

static inline int neighbour(int d)
{
    return d % 3 == 2 ? primary(d) - 1 : primary(d) + 1;
}

// The first glass pixel whose primary is picture pixel v or later.
static int first_from(int v)
{
    int d = (3 * v) / 4;
    while (d > 0 && primary(d - 1) >= v) {
        d--;
    }
    while (primary(d) < v) {
        d++;
    }
    return d;
}

// Where glass pixel d reads from in a draw starting at picture pixel `start`
// and `size` long: its primary, its neighbour, and the primary's weight.
static void taps(int d, int start, int size, int16_t *p, int16_t *n, uint8_t *wp)
{
    *p = (int16_t)(primary(d) - start);
    *n = (int16_t)(neighbour(d) - start);
    *wp = PRIMARY_WEIGHT[d % 3];
    if (*n < 0 || *n >= size) {
        *n = *p;
        *wp = 4;
    }
}

// Four host-order RGB565 pixels mixed by weights that add up to 16.
static inline uint16_t mix(uint16_t a, uint16_t b, uint16_t c, uint16_t e, int wa, int wb, int wc, int we)
{
    int r = ((a >> 11) * wa + (b >> 11) * wb + (c >> 11) * wc + (e >> 11) * we + 8) >> 4;
    int g = (((a >> 5) & 63) * wa + ((b >> 5) & 63) * wb + ((c >> 5) & 63) * wc + ((e >> 5) & 63) * we + 8) >> 4;
    int bl = ((a & 31) * wa + (b & 31) * wb + (c & 31) * wc + (e & 31) * we + 8) >> 4;
    return (uint16_t)((r << 11) | (g << 5) | bl);
}

static int16_t s_col_p[SCALED_W], s_col_n[SCALED_W];
static uint8_t s_col_w[SCALED_W];

// As send(), in picture coordinates, drawn 3/4 size.
static esp_err_t send_scaled(int x, int y, int w, int h, const uint16_t *src, int src_stride)
{
    int dx0 = first_from(x), dx1 = first_from(x + w);
    int dy0 = first_from(y), dy1 = first_from(y + h);
    if (dx1 > SCALED_W) {
        dx1 = SCALED_W;
    }
    if (dy1 > BOARD_PANEL_HEIGHT) {
        dy1 = BOARD_PANEL_HEIGHT;
    }
    int dw = dx1 - dx0, dh = dy1 - dy0;
    if (dw <= 0 || dh <= 0) {
        return ESP_OK; // falls between glass pixels, as a 1-pixel strip can
    }
    if (src) {
        for (int i = 0; i < dw; i++) {
            taps(dx0 + i, x, w, &s_col_p[i], &s_col_n[i], &s_col_w[i]);
        }
    }
    int rows_per_chunk = CHUNK_PIXELS / dw;
    esp_err_t err = ESP_OK;
    for (int row = 0; row < dh && err == ESP_OK; row += rows_per_chunk) {
        int count = dh - row < rows_per_chunk ? dh - row : rows_per_chunk;
        uint16_t *buf = next_buffer();
        if (src) {
            for (int r = 0; r < count; r++) {
                int16_t rp, rn;
                uint8_t wr;
                taps(dy0 + row + r, y, h, &rp, &rn, &wr);
                const uint16_t *near = src + (size_t)rp * src_stride;
                const uint16_t *far = src + (size_t)rn * src_stride;
                uint16_t *out = buf + r * dw;
                for (int i = 0; i < dw; i++) {
                    int wc = s_col_w[i];
                    uint16_t v;
                    if (wr == 4 && wc == 4) {
                        v = near[s_col_p[i]];
                    } else {
                        v = mix(near[s_col_p[i]], near[s_col_n[i]], far[s_col_p[i]], far[s_col_n[i]],
                                wr * wc, wr * (4 - wc), (4 - wr) * wc, (4 - wr) * (4 - wc));
                    }
                    out[i] = to_be(v);
                }
            }
        }
        err = queue(SCALED_X + dx0, dy0 + row, dw, count, buf);
    }
    return err;
}
#define DRAW send_scaled
#else
#define DRAW send
#endif

esp_err_t screen_fill_rect(int x, int y, int w, int h, uint16_t rgb565)
{
    ESP_RETURN_ON_FALSE(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= BOARD_LCD_WIDTH &&
                        y + h <= BOARD_LCD_HEIGHT, ESP_ERR_INVALID_ARG, TAG, "rect off screen");
    if (y < s_top) {
        h -= s_top - y;
        y = s_top;
        if (h <= 0) {
            return ESP_OK;
        }
    }
    screen_wait(); // both buffers are about to be refilled
    uint16_t be = to_be(rgb565);
    for (int b = 0; b < 2; b++) {
        for (int i = 0; i < CHUNK_PIXELS; i++) {
            s_buf[b][i] = be;
        }
    }
    esp_err_t err = DRAW(x, y, w, h, NULL, 0);
    screen_wait();
    return err;
}

esp_err_t screen_fill(uint16_t rgb565)
{
    return screen_fill_rect(0, 0, BOARD_LCD_WIDTH, BOARD_LCD_HEIGHT, rgb565);
}

esp_err_t screen_draw(int x, int y, int w, int h, const uint16_t *px)
{
    esp_err_t err = screen_draw_queued(x, y, w, h, px);
    screen_wait();
    return err;
}

esp_err_t screen_draw_queued(int x, int y, int w, int h, const uint16_t *px)
{
    return screen_draw_queued_stride(x, y, w, h, px, w);
}

esp_err_t screen_draw_queued_stride(int x, int y, int w, int h, const uint16_t *px, int stride)
{
    if (x < 0) {
        px -= x;
        w += x;
        x = 0;
    }
    if (y < s_top) {
        px += (size_t)(s_top - y) * stride;
        h -= s_top - y;
        y = s_top;
    }
    if (x + w > BOARD_LCD_WIDTH) {
        w = BOARD_LCD_WIDTH - x;
    }
    if (y + h > BOARD_LCD_HEIGHT) {
        h = BOARD_LCD_HEIGHT - y;
    }
    if (w <= 0 || h <= 0) {
        return ESP_OK;
    }
    return DRAW(x, y, w, h, px, stride);
}

void screen_keep_top(int rows)
{
    screen_wait();
    s_top = rows < 0 ? 0 : rows > BOARD_LCD_HEIGHT ? BOARD_LCD_HEIGHT : rows;
}
