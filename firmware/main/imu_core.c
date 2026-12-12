// See imu_core.h.
#include "imu_core.h"
#include <math.h>

#define PI_F 3.14159265f

void imu_unpack(const uint8_t r[IMU_REGS], imu_sample_t *out)
{
    for (int k = 0; k < 3; k++) {
        out->accel[k] = (int16_t)((r[2 * k] << 8) | r[2 * k + 1]);
        out->gyro[k] = (int16_t)((r[8 + 2 * k] << 8) | r[9 + 2 * k]);
    }
    out->temp = (int16_t)((r[6] << 8) | r[7]);
}

static int16_t negate(int16_t v)
{
    return v == INT16_MIN ? INT16_MAX : (int16_t)-v;
}

void imu_quarter_turn(imu_sample_t *s)
{
    // The chip's X points to the picture's left and its Y to the bottom, so
    // the picture's up is -Y and its left is X. Z still faces out of the glass.
    int16_t x = s->accel[0];
    s->accel[0] = negate(s->accel[1]);
    s->accel[1] = x;
    x = s->gyro[0];
    s->gyro[0] = negate(s->gyro[1]);
    s->gyro[1] = x;
}

const imu_place_t IMU_PLACE[IMU_PLACES] = {
    {45, 30, 60},  // lying flat
    {45, 30, 300}, // on your forehead: a glance up is quicker than a shot
    {45, 30, 300}, // on the left side of your head
    {45, 30, 300}, // on the right side
};

// The picture's top in the chip's axes standing up, for each of the turns.
static const int8_t TOP[4][3] = {
    {1, 0, 0},  // upright: away from the screen's pins
    {0, -1, 0}, // sideways with the pins on the right: the screen's right
    {-1, 0, 0}, // upside down
    {0, 1, 0},  // sideways with the pins on the left
};

void imu_upright(int place, int turn, int32_t up[3])
{
    for (int k = 0; k < 3; k++) {
        up[k] = place == IMU_FLAT ? (k == 2 ? IMU_ONE_G : 0) : TOP[turn & 3][k] * IMU_ONE_G;
    }
}

// The picture's right in the chip's axes, for each of the shot counter's turns.
static const int8_t RIGHT[4][3] = {
    {0, -1, 0}, // upright: the screen's right, away from VCC
    {-1, 0, 0}, // sideways with the screen's pins on the right: towards the pins
    {0, 1, 0},  // upside down
    {1, 0, 0},  // sideways with the pins on the left
};

static float length(const float v[3])
{
    return sqrtf(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
}

static float dot(const float a[3], const float b[3])
{
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

// Degrees of a dip whose sine is `s`, `z` being how upright it still is, in a
// plane; 0 when too little of the tip lies in that plane to say.
static int degrees(float s, float z)
{
    if (s * s + z * z < 0.25f) {
        return 0;
    }
    return (int)lroundf(atan2f(s, z) * 180 / PI_F);
}

// tan x 256 of a dip whose sine is `s`, `z` being how upright it still is (the
// cosine), kept to IMU_MAX_SLOPE: past upside down it's as steep as it gets.
static int slope(float s, float z)
{
    if (z <= 0.01f) {
        return s > 0 ? IMU_MAX_SLOPE : s < 0 ? -IMU_MAX_SLOPE : 0;
    }
    long t = lroundf(s / z * 256);
    return t > IMU_MAX_SLOPE ? IMU_MAX_SLOPE : t < -IMU_MAX_SLOPE ? -IMU_MAX_SLOPE : (int)t;
}

bool imu_tilt(const int16_t accel[3], const int32_t up[3], int turn, imu_tilt_t *out)
{
    float a[3] = {accel[0], accel[1], accel[2]};
    float u[3] = {(float)up[0], (float)up[1], (float)up[2]};
    float la = length(a), lu = length(u);
    // Under a quarter of a g it's falling (or nothing was read); near the 2 g
    // the chip can measure, it's being shaken, or the reading is garbled.
    if (la < IMU_ONE_G / 4 || la > IMU_ONE_G * 19 / 10 || lu < IMU_ONE_G / 4) {
        return false;
    }
    for (int k = 0; k < 3; k++) {
        a[k] /= la;
        u[k] /= lu;
    }
    float c = dot(a, u);
    c = c > 1 ? 1 : c < -1 ? -1 : c;
    out->angle = (int)lroundf(acosf(c) * 180 / PI_F);
    // Measured from how it stands upright: the picture's right made square to
    // upright, then the way its top faces, square to both (lying flat, the
    // edge away from the screen's pins). Standing still the accelerometer
    // reads straight up, so a direction dips when it points away from up.
    float r[3] = {RIGHT[turn & 3][0], RIGHT[turn & 3][1], RIGHT[turn & 3][2]};
    float ru = dot(r, u);
    for (int k = 0; k < 3; k++) {
        r[k] -= ru * u[k];
    }
    float lr = length(r);
    if (lr < 0.1f) { // set upright with the picture's right pointing up: no sides to speak of
        out->lean = out->rise = out->roll = out->pitch = 0;
        return true;
    }
    for (int k = 0; k < 3; k++) {
        r[k] /= lr;
    }
    float f[3] = {u[1] * r[2] - u[2] * r[1], u[2] * r[0] - u[0] * r[2], u[0] * r[1] - u[1] * r[0]};
    out->lean = slope(-dot(a, r), c);
    out->rise = slope(-dot(a, f), c);
    out->roll = degrees(-dot(a, r), c);
    out->pitch = degrees(-dot(a, f), c);
    return true;
}

int imu_facing(const int16_t accel[3])
{
    float a[3] = {accel[0], accel[1], accel[2]};
    float la = length(a);
    if (la < IMU_ONE_G / 4 || la > IMU_ONE_G * 19 / 10) {
        return IMU_NO_FACING;
    }
    float s = a[2] / la; // Z points the way the screen faces
    s = s > 1 ? 1 : s < -1 ? -1 : s;
    return (int)lroundf(asinf(s) * 180 / PI_F);
}

int imu_tip(const imu_tilt_t *t, int place)
{
    switch (place) {
    case IMU_FOREHEAD:
        return t->pitch > 0 ? t->pitch : 0;
    case IMU_LEFT: // your face is on the picture's left as it's seen: back, it rises
        return t->roll > 0 ? t->roll : 0;
    case IMU_RIGHT:
        return t->roll < 0 ? -t->roll : 0;
    default: // lying flat: any way
        return t->angle;
    }
}

bool imu_tipped(int tip, bool was_tipped, int place)
{
    const imu_place_t *p = &IMU_PLACE[place < 0 || place >= IMU_PLACES ? IMU_FLAT : place];
    return was_tipped ? tip > p->back_deg : tip >= p->tip_deg;
}

const char *imu_chip_name(uint8_t who_am_i)
{
    switch (who_am_i) {
    case 0x68:
        return "MPU-6050";
    case 0x70:
        return "MPU-6500";
    case 0x71:
        return "MPU-9250";
    case 0x73:
        return "MPU-9255";
    default:
        return "MPU (unknown kind)";
    }
}
