// The gyro board (an MPU-9250, 6500, 9255 or 6050 on I2C) worked out into what
// the shot counter needs: how far it's tipped and which way, and whether that
// counts as a shot where the screen is placed. Plain C with no ESP-IDF headers, so the tests can run
// it on a computer (firmware/test/imu_host.c).
//
// Axes are the chip's own, printed on the board. Lying chip up beside the
// screen, with its pins along the same edge as the screen's (as in the wiring),
// Z points up out of the chip (the way the screen faces), X away from the pins
// (the screen's up) and Y towards VCC (the screen's left).
#pragma once

#include <stdbool.h>
#include <stdint.h>

#define IMU_REGS 14         // ACCEL_XOUT_H (0x3B) .. GYRO_ZOUT_L (0x48)
#define IMU_ONE_G 16384     // accelerometer counts per g, at +-2 g
#define IMU_TENTH_DPS 655   // gyro counts per 10 degrees a second, at +-500 deg/s
#define IMU_MAX_SLOPE 512   // slopes are tan x 256, kept to 63 degrees

// Where the screen goes (the shot counter's place, shots_core.h), and so which
// tilt counts as a shot, so everyday moves don't. All but lying flat stand the
// screen up on your head, facing out, its picture's top up (as the shot
// counter's turn says), and count your head going back past 45 degrees, held a
// moment; nods, turns and leaning sideways don't count.
enum {
    IMU_FLAT = 0,     // lying flat, screen up: tipped any way past 45 degrees
    IMU_FOREHEAD = 1, // on your forehead: head back, the screen faces up
    IMU_LEFT = 2,     // on the left side of your head: head back turns it in its own
                      // plane, the picture's right side going down
    IMU_RIGHT = 3,    // on the right side: the same, the picture's left side going down
    IMU_PLACES
};

typedef struct {
    int tip_deg;  // tipped this far the way that counts is a shot
    int back_deg; // and it has to come back within this before the next
    int hold_ms;  // held tipped this long: longer where everyday moves come close
} imu_place_t;

extern const imu_place_t IMU_PLACE[IMU_PLACES];

// What the accelerometer reads standing still in a place, the shot counter
// turned `turn` quarter turns: straight up out of the screen lying flat, else
// the picture's top.
void imu_upright(int place, int turn, int32_t up[3]);

typedef struct {
    int16_t accel[3]; // x, y, z: IMU_ONE_G is 1 g
    int16_t temp;
    int16_t gyro[3];  // x, y, z: IMU_TENTH_DPS is 10 degrees a second
} imu_sample_t;

// The 14 registers from ACCEL_XOUT_H, as the chip sends them (big-endian).
void imu_unpack(const uint8_t regs[IMU_REGS], imu_sample_t *out);

// For a gyro board laid a quarter turn round from the screen: pins towards the
// picture's right, VCC towards its bottom, as on a T-Display lying sideways on
// a breadboard. Turns the reading into the axes above.
void imu_quarter_turn(imu_sample_t *s);

typedef struct {
    int angle; // degrees from upright, 0..180
    // As shots_set_lean() takes them: tan of how far it has dipped x 256,
    // -512..512 (256 is 45 degrees).
    int lean;  // the picture's right side (+ lower); the liquid's surface settles at this slope
    int rise;  // the picture's top (+ lower): lying flat, the edge away from the screen's
               // pins dipping; standing, the screen tipped back to face up
    // The same in degrees, each in its own plane: 0 where too little of the tip
    // lies in it to say (standing on its side, forward and back mean nothing).
    int roll;  // -180..180, + right side lower
    int pitch; // -180..180, + top lower (tipped back)
} imu_tilt_t;

// How `accel` is tilted from `up` (what the accelerometer reads standing
// upright), for the shot counter turned `turn` quarter turns (shots_core.h).
// False when the reading is no use: nothing, falling, or shaken hard.
bool imu_tilt(const int16_t accel[3], const int32_t up[3], int turn, imu_tilt_t *out);

// Degrees the screen faces up (+) or down (-) from standing upright: 90 is
// straight up, -90 face down. IMU_NO_FACING if the reading is no use. The
// guessing game reads it (guess_core.h).
#define IMU_NO_FACING 1000
int imu_facing(const int16_t accel[3]);

// How far it's tipped the way that counts in `place` (degrees; 0 when it's
// tipped some other way).
int imu_tip(const imu_tilt_t *t, int place);

// Tipped, with some give: past the place's tip_deg it's tipped, and stays
// tipped until it's back within its back_deg.
bool imu_tipped(int tip, bool was_tipped, int place);

// The chip's name from its WHO_AM_I register (0x75).
const char *imu_chip_name(uint8_t who_am_i);
