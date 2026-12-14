// The gyro board: an MPU-9250, 6500 or 9255 (or an MPU-6050) on I2C, on the
// pins in board.h. The shot counter counts tips with it, the way its placement
// says, and its liquid leans as the screen does (imu_core.h).
//
// The website (or a linked board's hub) sends "imu ?": what it reads now, in
// the log: the accelerometer (g), the gyro (deg/s), and how far it's tipped the
// way that counts in each place the screen can go (imu_core.h).
#pragma once

#include <stdbool.h>
#include "imu_core.h"

// Looks for the board at start-up and sets it going. False if there isn't one.
bool imu_start(void);

// Puts the board to sleep, before the ESP32 sleeps (power.h). Only from the
// main loop.
void imu_sleep(void);

// True once imu_start() found the board.
bool imu_ready(void);

// Reads the board, at most every 15 ms. Only from the main loop, between frames,
// while the screen's lines are quiet (see imu.c).
void imu_poll(void);

// The latest reading imu_poll() kept. False if it has stopped answering (or
// nothing is polling it).
bool imu_read(imu_sample_t *out);

// How it's tipped from upright in `place` (imu_core.h), for the shot counter
// turned `turn` quarter turns. False if it has stopped answering.
bool imu_tilt_now(int place, int turn, imu_tilt_t *out);

// An "imu ..." line.
void imu_serial_line(const char *line);
