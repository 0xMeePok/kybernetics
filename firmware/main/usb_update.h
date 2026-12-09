// Updates the player over the USB cable, through the player that's running
// (player 1.29.0 and newer), for boards whose USB chip can't put the ESP32 in
// install mode without the BOOT button. The protocol is in usb_update_core.h;
// the checks and the writing are the Wi-Fi update's own (wifi_update.h).
//
// Commands (serial_cmd.h):
//   version?               -> "update: @version VERSION BOARD"
//   update BOARD SIZE SIG  -> "update: @ready CHUNK", then the frames (USB only)
#pragma once

#include <stdbool.h>

// "update: @version VERSION BOARD", for the website to tell whether it can
// send the update this way.
void usb_update_say_version(void);

// An "update ..." line that came over USB. True when it was taken and the
// frames should follow: call usb_update_receive() next, outside the command
// lock. Otherwise says why not ("@failed WHY").
bool usb_update_line(const char *line);

// Reads the frames straight from the USB port until the whole update has
// arrived (then checks it and restarts on it) or it's given up. Blocks
// meanwhile, so call it from the task that reads the port.
void usb_update_receive(void);
