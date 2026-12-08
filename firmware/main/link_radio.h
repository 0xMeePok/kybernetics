// The radio link's own pieces (link.c), for proximity (near.c), which shares
// the radio and its keys.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"
#include "link_core.h"
#include "psa/crypto.h"

typedef struct {
    psa_key_id_t id;
    uint8_t pub[LINK_PUB_LEN];
} link_keypair_t;

// An X25519 key pair for one pairing, and the secret it shares with `peer`.
bool link_keypair_new(link_keypair_t *k);
bool link_keypair_secret(const link_keypair_t *k, const uint8_t peer[LINK_PUB_LEN], uint8_t secret[32]);
void link_keypair_drop(link_keypair_t *k);

// Sends a frame built here, signed with `key` (none for an unsigned type).
esp_err_t link_radio_send(const uint8_t to[LINK_MAC_LEN], const uint8_t *key, uint8_t type, uint32_t seq,
                          uint32_t nonce, const void *payload, size_t len);
// Sends a whole frame as it is.
esp_err_t link_radio_send_raw(const uint8_t to[LINK_MAC_LEN], const uint8_t *frame, size_t len);
// Lets frames go to `mac` (ESP-NOW only sends to boards it knows).
void link_radio_peer(const uint8_t mac[LINK_MAC_LEN]);

const uint8_t *link_radio_mac(void);
// Picked afresh each time the board starts.
uint32_t link_radio_nonce(void);
// The longest frame the radio takes: 1470 bytes with ESP-NOW v2, else 250.
size_t link_radio_frame_max(void);
// Fills the screen with a colour for a moment, then puts back what it shows.
void link_radio_flash(uint16_t colour);
// How strongly a board must hear another to pair with it or join it: the two
// held side by side, a few centimetres apart (two DevKits).
#define LINK_NEAR_RSSI (-45)
// How many dB weaker this board's antenna sends and hears than a DevKit's
// (BOARD_ANTENNA_DB). It goes as one byte after the pairing frames (LINK_PAIR,
// LINK_PAIR_ACCEPT); players before 1.22.0 neither send nor read it, so they
// count as 0.
uint8_t link_radio_antenna_db(void);
// LINK_NEAR_RSSI for this board and the one that sent `f`, its antenna byte at
// `at` in the payload: a weak antenna at either end costs strength both ways.
int link_near_rssi(const link_frame_t *f, size_t at);
