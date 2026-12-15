// Pin map for the ESPER screen: a 1.9-inch ST7789 (170x320) wired to an ESP32
// DevKit, 38-pin or 30-pin, or an ESP32-C3 Super Mini; or a T-Display ESP32
// with its own 1.14-inch ST7789V (135x240) (pick in `idf.py menuconfig` ->
// "ESPER screen").
// The wirings are in firmware/README.md. If you move a wire, change the
// matching line here and build again.
#pragma once

#include "sdkconfig.h"
#include "driver/gpio.h"
#include "driver/spi_master.h"
#include "esp_lcd_panel_vendor.h" // esp_lcd_new_panel_st7789, built into ESP-IDF

#if CONFIG_ESPER_BOARD_C3_MINI
#define BOARD_ID            "c3-mini"
#define BOARD_NAME          "1.9-inch ST7789 on an ESP32-C3 Super Mini"
#elif CONFIG_ESPER_BOARD_T_DISPLAY
#define BOARD_ID            "t-display"
#define BOARD_NAME          "1.14-inch ST7789V on a T-Display ESP32"
#elif CONFIG_ESPER_BOARD_DEVKIT_30
#define BOARD_ID            "devkit-30"
#define BOARD_NAME          "1.9-inch ST7789 on an ESP32 DevKit 30-pin"
#else
#define BOARD_ID            "devkit-38"
#define BOARD_NAME          "1.9-inch ST7789 on an ESP32 DevKit 38-pin"
#endif

#if CONFIG_ESPER_BOARD_C3_MINI
// On a half breadboard the screen takes the C3's top row (GPIO 21 to 5), next
// to its pins, and the gyro board takes GPIO 0 and 1 on the bottom row. GPIO 2,
// 8 and 9 are boot pins (8 is the blue LED, 9 the BOOT button), so they stay
// free. GPIO 20 and 21 are free too: the C3 talks to the computer over its own
// USB, not a serial chip on those pins.
#define BOARD_LCD_SPI_HOST  SPI2_HOST   // the C3's only free SPI
#define BOARD_LCD_PIN_SCLK  GPIO_NUM_21 // screen SCL
#define BOARD_LCD_PIN_MOSI  GPIO_NUM_20 // screen SDA
#define BOARD_LCD_PIN_MISO  GPIO_NUM_NC // the screen never sends data back
#define BOARD_LCD_PIN_CS    GPIO_NUM_6  // screen CS
#define BOARD_LCD_PIN_DC    GPIO_NUM_7  // screen DC
#define BOARD_LCD_PIN_RST   GPIO_NUM_10 // screen RES
#define BOARD_LCD_PIN_BL    GPIO_NUM_5  // screen BLK, high = on
#define BOARD_PIN_IMU_SDA   GPIO_NUM_1
#define BOARD_PIN_IMU_SCL   GPIO_NUM_0
// The Super Mini's little antenna sends and hears about 20 dB weaker than a
// DevKit's: held right next to a DevKit it heard it at -60 dBm, not -40.
#define BOARD_ANTENNA_DB    20
// And sending at full power its antenna garbles the signal, so other boards
// hear nothing at all: 8.5 dBm (in quarter dBm) is the usual cure.
#define BOARD_RADIO_MAX_TX_QDBM 34
#elif CONFIG_ESPER_BOARD_T_DISPLAY
// The screen is on the board, wired as LilyGO's T-Display pin map shows.
// GPIO 21 and 22 (marked Wire_SDA and Wire_SCL) are free for the gyro board.
// Of the two buttons beside its USB-C, the right one (GPIO 35, the USB-C at the
// bottom) sends it to sleep when held, and wakes it (power.h).
// The left one (GPIO 0) is the BOOT button, left alone.
#define BOARD_ANTENNA_DB    0   // a PCB antenna like the DevKits'
#define BOARD_LCD_SPI_HOST  SPI3_HOST
#define BOARD_LCD_PIN_SCLK  GPIO_NUM_18
#define BOARD_LCD_PIN_MOSI  GPIO_NUM_19
#define BOARD_LCD_PIN_MISO  GPIO_NUM_NC
#define BOARD_LCD_PIN_CS    GPIO_NUM_5
#define BOARD_LCD_PIN_DC    GPIO_NUM_16
#define BOARD_LCD_PIN_RST   GPIO_NUM_23
#define BOARD_LCD_PIN_BL    GPIO_NUM_4  // high = on
#define BOARD_PIN_IMU_SDA   GPIO_NUM_21
#define BOARD_PIN_IMU_SCL   GPIO_NUM_22
#define BOARD_PIN_SLEEP_BUTTON GPIO_NUM_35 // pressed = low; the board pulls it up
// The battery in the board's JST socket, through a 2:1 divider to GPIO 34
// (ADC1 channel 6), as on LilyGO's T-Display; GPIO 14 switches the divider
// on, only while reading, so it doesn't drain the battery (battery.h).
#define BOARD_PIN_BATT_ADC     GPIO_NUM_34
#define BOARD_PIN_BATT_ADC_EN  GPIO_NUM_14 // high = divider on
#define BOARD_BATT_DIVIDER     2           // the battery's voltage is twice the pin's
// The gyro board sits past the screen's top end, chip up like the screen, its
// pins towards the T-Display and VCC on the left (wiring-t-display-perfboard-
// gyro.png): square with the screen, so its readings need no turning. On the
// half breadboard it can only sit a quarter turn round (pins up, VCC right,
// wiring-t-display-half-gyro.png): build that one with this at 1, and imu.c
// turns its readings back.
#define BOARD_IMU_QUARTER_TURN 0
#else
#define BOARD_ANTENNA_DB    0   // the DevKits' antennas, which LINK_NEAR_RSSI is set for
#define BOARD_LCD_SPI_HOST  SPI3_HOST   // "VSPI"; GPIO 18 and 23 are its own fast pins
#define BOARD_LCD_PIN_SCLK  GPIO_NUM_18 // screen SCL
#define BOARD_LCD_PIN_MOSI  GPIO_NUM_23 // screen SDA
#define BOARD_LCD_PIN_MISO  GPIO_NUM_NC // the screen never sends data back
#define BOARD_LCD_PIN_CS    GPIO_NUM_22 // screen CS
#define BOARD_LCD_PIN_DC    GPIO_NUM_21 // screen DC
#define BOARD_LCD_PIN_RST   GPIO_NUM_4  // screen RES
// On the 30-pin board GPIO 32 sits under the board on a breadboard, so the
// backlight moves to GPIO 17.
#if CONFIG_ESPER_BOARD_DEVKIT_30
#define BOARD_LCD_PIN_BL    GPIO_NUM_17 // screen BLK, high = on
#else
#define BOARD_LCD_PIN_BL    GPIO_NUM_32 // screen BLK, high = on
#endif

// The shot counter's gyro board on I2C (imu.h): an MPU-9250, 6500 or
// 9255 board, or an MPU-6050. ADO to GND (address 0x68), NCS to 3.3 V, FSYNC to
// GND. GPIO 21 and 22, the usual I2C pins, already drive the screen.
#if CONFIG_ESPER_BOARD_DEVKIT_30
// On a breadboard only the 30-pin board's top row is free. GPIO 5 and 15 are
// boot pins, but they rest high (pulled up), just as I2C lines do.
#define BOARD_PIN_IMU_SDA   GPIO_NUM_5
#define BOARD_PIN_IMU_SCL   GPIO_NUM_15
#else
#define BOARD_PIN_IMU_SDA   GPIO_NUM_16
#define BOARD_PIN_IMU_SCL   GPIO_NUM_17
#endif
#endif

// Everything is drawn for a 170x320 screen standing upright: on the 1.9-inch
// screen with its pins along the bottom edge.
#define BOARD_LCD_WIDTH     170
#define BOARD_LCD_HEIGHT    320
#define BOARD_LCD_SWAP_XY   false
#if CONFIG_ESPER_BOARD_T_DISPLAY
// The T-Display's glass is 135x240, upright with its USB-C at the bottom.
// screen.c draws the 170x320 picture 3/4 size on it: 128x240, 3 columns in
// from the left. The ST7789V has memory for 240x320; the glass shows columns
// 52 to 186 and rows 40 to 279, counted from the far side when mirrored.
#define BOARD_PANEL_WIDTH   135
#define BOARD_PANEL_HEIGHT  240
#define BOARD_PANEL_SCALED  1
#if CONFIG_ESPER_SCREEN_MIRROR_X
#define BOARD_LCD_GAP_X     53
#else
#define BOARD_LCD_GAP_X     52
#endif
#define BOARD_LCD_GAP_Y     40
#else
// The ST7789 has memory for 240 columns. This 170-pixel panel shows the
// middle 170, so drawing starts 35 columns in.
#define BOARD_PANEL_WIDTH   BOARD_LCD_WIDTH
#define BOARD_PANEL_HEIGHT  BOARD_LCD_HEIGHT
#define BOARD_PANEL_SCALED  0
#define BOARD_LCD_GAP_X     35
#define BOARD_LCD_GAP_Y     0
#endif
#define board_lcd_new_panel esp_lcd_new_panel_st7789
