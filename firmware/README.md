# Firmware: the ESPER player

This is an [ESP-IDF](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/get-started/index.html)
project for the ESPER screen: a 1.9-inch ST7789 (170×320, portrait) wired to an
ESP32 DevKit, either the 38-pin one (ESP32-WROOM-32E, CP2102 USB-serial) or the
30-pin USB-C one (ESP32-WROOM, CH340C USB-serial), or to an **ESP32-C3 Super
Mini** (a different chip, with its own USB and no USB-serial chip). All three
have 4 MB of flash.

The boards put the screen's backlight (BLK) and the gyro board on
different pins, so each gets its own build. Firmware for the wrong board never switches
the backlight on, and the screen looks dead. The website asks which board you
have before installing, and the screen prints its board in its boot log.

It shows the picture or GIF the website sends, and runs the shot counter,
Forehead, Spin the Bottle, the clock, Boards and Proximity. **Wi-Fi is on by
default** (player 1.24.0 and newer): every screen runs its own Wi-Fi network,
so a phone sends to it, runs it and updates it with no cable and no buttons. A
computer can still do all of it over USB, and USB is how a screen gets its
first firmware.

**The screen's own Wi-Fi** (`CONFIG_ESPER_WIFI_UPDATE`, on by default; from
player 1.24.0): how a phone reaches the screen, with no cable and no buttons. The
screen always runs an access point, `ESPER-XXXXXX` (the end of its MAC), WPA2
with a 12-digit password it makes once and keeps in NVS (namespace `wifiup`),
on the radio link's channel so the link keeps working. The password is printed
on the card in the box: `wifi?` over USB answers `wifi: @own NAME PASSWORD`,
and the screen shows both on its join card (the test card) for 3 s at every
start-up (from player 1.28.0), and for good until something is sent to it,
with a QR code under them (`WIFI:T:WPA;S:NAME;P:PASSWORD;;`, version 3-L,
4 pixels a module) that a phone's camera joins it with.
The phone joins it and the website opens the screen's own page,
`http://192.168.4.1/` (`main/update.html`), in a new tab, and asks it with
`postMessage` to make each call: `GET /info`, `GET /log`, `POST /serial`
(lines and `link data` bytes, read just as USB's are), `POST /media` (a
picture) and `POST /update`. So pictures, commands, Boards and Proximity
all work from a phone, exactly as over USB. `GET /info` includes the own
Wi-Fi's password only when asked over that Wi-Fi (the asker's address is in the
screen's own 192.168.4.x range), so the website can keep it for its Boards page.

**Signed updates:** `POST /update?board=ID&sig=HEX` takes the player only when
it's signed with the Kybernetics update key (ECDSA P-256 over SHA-256 of the
whole image, r then s). The public half is built in (`main/update_key.h`); the
private half never leaves the machine that builds the website's copy (see
below). The screen also refuses a player for another board, one that isn't
this project, and one older than the version it runs, then restarts on it
(rollback still applies).

**One network, for Boards only:** `POST /network` (or `wifi network
ssid=..&password=..` over USB) saves a Wi-Fi network the screen joins as well,
whenever it's in range, retrying less often each time, and not while a phone is
on its own Wi-Fi. Joining moves the screen (and the radio link) to that
network's channel, so every screen in a group joins the same network, or none.
A phone on the network then reaches each screen at its address there: the
website opens one screen's page and asks it to call the others (a `target`
of `http://ADDRESS`), and every screen answers CORS requests from pages served
at a private IPv4 address (10/8, 172.16/12, 192.168/16; `wu_private_origin`),
preflights included. On the network every screen (1.27.0 and newer) says
hello by UDP broadcast to port 47019 every 5 s ("ESPER1 ESPER-A1B2C3 c3-mini
1.27.0"), answers a newcomer straight away, and keeps the screens it hears
for 30 s. `GET /screens` lists them, itself first, so the website learns
where every screen is from any one of them, over the network or over that
screen's own Wi-Fi. The password only ever goes to a screen over its own
Wi-Fi or USB, never by radio. `wifi forget` clears it. The serial lines
are listed in `main/wifi_update.h`.

**The radio between boards** (`CONFIG_ESPER_LINK`, on) is there for
Proximity. It sends ESP-NOW frames: Wi-Fi frames straight from board to board
on the screen's Wi-Fi channel, with no router. Two boards pair by working out a
shared key with X25519, and their frames are signed (HMAC-SHA256) with it, so
no other board can pass itself off as one of them. The frames are in
`main/link_core.h`; over USB, `link ?` says the board's MAC and version, or
that the radio is off (`main/link.h`).

Players before 1.26.0 also had a **hub**: a board plugged in over USB passed
pictures, commands and firmware by radio to boards it had added. The website
stopped using it when Boards moved to one network, and 1.26.0 takes it out. A
board that was a hub or one of its boards forgets that on its first start, and
the hub's frames are dropped.

**Proximity** (with the radio): two boards pair once on the website's
Proximity page, held side by side: heard at -45 dBm or stronger, a few
centimetres. The ESP32-C3 Super Mini's small antenna sends and hears about
20 dB weaker than a DevKit's (`BOARD_ANTENNA_DB`), so each board says what its
antenna costs when pairing, and "side by side" allows for both: -65 dBm for a
C3 and a DevKit, -85 for two C3s. A board can pair with up to 8 others,
whatever it shows. After that each one sends a short "I'm here" frame
every second: its name, and how strongly it hears each of its boards, with a
tag for each made with that pair's key, so only they can check it. Each board
smooths what it hears, averages it with what the other says it hears, and
turns that into a distance: the pair's 1 m reading (until it's calibrated on
the website, -50 dBm less each board's antenna allowance, which rides in the
last byte of the name in its "I'm here" frame: -70 for a DevKit and a C3 Super
Mini), ten times further for every 25 dB weaker. That gives right
here (under 50 cm), close (to 3 m) and in the room (to 10 m), shown in whole
metres, then only bands: 10-20 m, 20-30 m, 30-40 m and 40 m or more, and away
(not heard for 10 s). Signal strength moves with walls, people and which way a
board faces, so it's a guide rather than a measurement; the far bands are only
a few dB apart, so they're the roughest.
The proximity screen (media kind 6, `main/near_core.h`) shows the board's
paired boards on a radar and in a list. The "near ..." commands are in
`main/near.h`.

**Forehead** (media kind 7, `main/guess_core.h`) is a guessing game for the
gyro board. The website's Forehead page sends decks of words (three built in,
and any the person makes) with a round length and which way the screen is
held. Held sideways on a forehead, facing out, it shows a word for friends to
describe; tipped face down past 45° it counts the word got, face up past 45°
a pass, and it has to come back within 20° before the next. Between rounds,
tilting it 35° left or right in its own plane (like a steering wheel) picks
the deck before or after, and held level and steady for 2 s it counts down
3, 2, 1. When the time's up it shows the score, and the words got and passed,
a page every 3 s; a tilt goes back to the decks. It all comes from the gyro:
the board has no button. Words are drawn in the same 5 x 7 dot
font as the clock: capitals, digits and `! ' & ? , . : - + / ( ) "`. The log
says what happens ("guess: got ELEPHANT (got 3, passed 1)", "guess: round
over: got 7, passed 3").

**Spin the Bottle** (media kind 8, `main/bottle_core.h`) is for the screen
lying flat on the table. The website's Bottle page sends the truths and dares
ticked there (family-friendly and 18+ lists built in, and any the person types),
up to 120 of each, and how many slices to cut the table into (none, or 2 to 20)
with a name for each. A pixel bottle lies on a round table; a quick twist of the
screen on the table (the gyro turning faster than 150°/s) spins it, and the
harder the twist the further it goes: its fastest over the first 0.1 s counts,
from a 20th of a turn at 150°/s to about eight turns at 480°/s (the gyro reads
up to 500°/s), plus up to a quarter more by chance. It slows evenly to a stop. Its cap flashes at whoever it
points to for 1.5 s (with slices, their slice lights up and their name shows),
then it asks "truth or dare?": lifted and tilted 30° towards whoever reads it
(its top edge up) for a truth, or away (its top edge down) for a dare, after
lying within 15° of level. It deals one, shuffled so none comes up twice until
all have. With only truths or only dares it goes straight to one; with neither
it's just the bottle. Without the gyro board, or as well as it, the website
spins and picks over USB ("bottle spin", "bottle truth", "bottle dare"). The
log says what happens ("bottle: stopped, pointing 212 degrees, at SAM",
"bottle: dare: TWERK FOR 20 SECONDS.").

A text design from the website's Text page (media kind 3, see
`main/scene_format.h`) is a background plus up to 32 sprites: pictures with
see-through edges that the player moves and blinks itself, redrawing only what
changed. The background is a colour, an exact picture, or a GIF that plays
under the sprites. A picture background is copied into memory when there's
room, since memory is much quicker to read than flash; a GIF background always
is (about 108 KB). A design can also dim the screen: the backlight pin is
driven with PWM (10 kHz), and pictures and the test card go back to full.

Every start-up shows the join card first: the colour test card with the
screen's own Wi-Fi name, password and QR code, for 3 s (`JOIN_CARD_MS` in
`main.c`; the screen's own Wi-Fi is up meanwhile, and a picture sent then ends
it early). Then what was sent shows. Before anything has been sent, or if
what's stored is damaged, the join card stays. `npm run reset-screen` (see the
top-level README) erases a screen back to only that. If several pictures are stored one after another (see
below), each shows for 15 s, then the next.

You don't need any of this to use the screen: the website builds nothing and
installs the copy in `public/firmware/esper-1.9/`. This folder is for changing
the player.

**The older home-network mode** is gone from player 1.26.0: setting the screen
up on your Wi-Fi over USB with [Improv Serial](https://www.improv-wifi.com/serial/)
or a setup hotspot, then finding it by name and sending from its own page. The
screen's own Wi-Fi and Boards replace it. Older players still put Improv
packets in their USB log, and the website takes them out.

**Updates over USB with no BOOT button** (player 1.29.0 and newer): some
boards' USB chips (a 30-pin USB-C DevKit with a CH340, for one) restart the
ESP32 but never hold GPIO 0 low, so esptool, and the website's "Update over
USB" with it, only reach the ROM's install mode while BOOT is held. The running
player takes the update itself instead (`main/usb_update.h`): the website asks
`version?` (`update: @version VERSION BOARD`), sends `update BOARD SIZE SIG`,
and on `update: @ready 4096` sends the signed player in frames of up to 4 KB
(magic `0xA5`, seq and length as u16 LE, the bytes, CRC-32 LE), one at a time,
each answered `@ack SEQ` or `@nak SEQ` (`main/usb_update_core.h`). It's
checked and written exactly as `POST /update` is (the same code in
`wifi_update.c`): signed, for this board, the player, not older; then
`wifi: @updated VERSION` and a restart. At 115200 baud (about 11 KB a second)
that should take a little over a minute; not timed on a board yet.
A player that doesn't answer `version?` (older ones, or a blank board) gets
esptool-js as before, and the bootloader and partition table only ever go on
that way, so a first install still needs install mode.

## Wiring

Wire with the USB cable unplugged. The screen runs on **3.3 V only**: never
connect its VCC to 5V.

| Screen pin | ESP32 DevKit pin |
| --- | --- |
| SCL | GPIO 18 |
| SDA | GPIO 23 |
| RES | GPIO 4 |
| DC | GPIO 21 |
| CS | GPIO 22 |
| BLK | GPIO 32 (38-pin) or GPIO 17 (30-pin) |
| VCC | 3V3 |
| GND | GND |

For the shot counter, a **gyro board**: an MPU-9250, 6500 or 9255 board
(GY-9250), or an MPU-6050 one, on I2C. The player looks for it at start-up and
counts tips with it. Which tilt counts depends on where the screen goes, picked
on the website's Shots page, so everyday moves don't count:

| Placement | A shot | Held | Not a shot |
| --- | --- | --- | --- |
| Lying flat | tipped any way past 45° | 60 ms | |
| On your forehead, facing forward | your head back past 45° (the screen facing up) | 0.3 s | nods, turns, leaning sideways |
| On the left side of your head, facing out | your head back past 45° (the picture's right side going down) | 0.3 s | nods, turns, leaning sideways |
| On the right side of your head, facing out | your head back past 45° (the picture's left side going down) | 0.3 s | nods, turns, leaning sideways |

After a shot it has to come back within 30° for 250 ms before the next, and
two never count within 0.7 s. The liquid follows the gyro whatever the
placement: tilt the screen and its surface stays level with the world, as a
real drink's does; dip its top (lying flat, the edge away from the pins; on
your forehead, the screen tipping back) and the level rises up the glass, as
when drinking. A shot throws it the way it was tipped: into that side, up and
over the rim, or down with a slam, and the log says which ("count 4 (tipped
towards the top)").

| Gyro board pin | 38-pin | 30-pin |
| --- | --- | --- |
| VCC | 3V3 | 3V3 |
| GND | GND | GND |
| SDA | GPIO 16 | GPIO 5 |
| SCL | GPIO 17 | GPIO 15 |
| ADO | GND (address 0x68) | GND |
| NCS | 3V3 (keeps it on I2C) | 3V3 |
| FSYNC | GND | GND |

EDA, ECL and INT stay empty. The board has its own regulator and pull-ups, so
nothing else is needed. Lay it with its pins along the same edge as the
screen's, as in the wiring pictures: that's how the player tells its sides and
its top apart. `imu ?` over USB says what it reads, and how far it's tipped the
way that counts in each placement. The breadboard wiring with the screen and
the gyro board is in `wiring-30pin-gyro.png` (30-pin) and `wiring-38pin-gyro.png`
(38-pin) at the top of the repo. There's no button: everything comes from the
gyro.

### ESP32-C3 Super Mini, on a half breadboard

The C3 sits across the middle with its USB-C off the right end. The screen
lies over the top rails, its pins next to the C3's top row, and the gyro board
over the bottom rails, so the whole thing fits on a half-size breadboard. The
picture is `wiring-c3-half-gyro.png` at the top of the repo.

| Screen pin | C3 Super Mini pin |
| --- | --- |
| SCL | GPIO 21 |
| SDA | GPIO 20 |
| RES | GPIO 10 |
| DC | GPIO 7 |
| CS | GPIO 6 |
| BLK | GPIO 5 |
| VCC | 3.3 |
| GND | G |

| Gyro board pin | C3 Super Mini pin |
| --- | --- |
| SDA | GPIO 1 |
| SCL | GPIO 0 |
| VCC, NCS | 3.3 |
| GND, ADO, FSYNC | G |

The C3's **3.3** and **G** go to the bottom rails, with two jumpers carrying
them up to the top rails for the screen. GPIO 2, 8 and 9 stay empty: they
decide how the C3 starts (8 is the blue LED, 9 the BOOT button). GPIO 20 and 21
are free for the screen because the C3 talks to the computer over its own USB,
which also carries the log.

### T-Display ESP32, on a half breadboard

The T-Display (LilyGO's, or a clone such as TENSTAR's with a CH9102 USB chip)
has its own 1.14-inch ST7789V, 135×240, wired on the board: SCLK GPIO 18, MOSI
19, CS 5, DC 16, RST 23, backlight 4. The player draws everything for 170×320
as on the other boards and shrinks it 3/4 to 128×240 in `screen.c`, so the
website, pictures and pages are the same; the picture has a 3-pixel black strip
each side.

**Sleep button** (player 1.30.0 and newer): hold the right-hand of the two
buttons beside the USB-C (GPIO 35) for 2 seconds and the screen shows
"Sleeping"; let go and the backlight, the screen, the gyro board and the ESP32
go to sleep. Press it again to wake: the player starts up as if switched on,
join card first. It's a soft off between uses, not a true one: asleep, the
board still draws a little from the battery (its USB chip and power regulator
stay on), so a battery that sits for days wants a switch in its red lead. The
left button (GPIO 0) is the BOOT button, and stays unused. The timing is in
`main/power_core.c`, the sleep in `main/power.c`.

**Battery level** (player 1.31.0 and newer): with a LiPo in the board's JST
socket, the player reads it every 10 seconds on GPIO 34 (ADC1 channel 6),
through the board's 2:1 divider, which GPIO 14 switches on only while it
reads. That's LilyGO's T-Display wiring, and TENSTAR's clone has it too; if
nothing is on GPIO 34 the player says nothing about a battery. Sixteen samples make a
reading, smoothed over the last few, then a table makes it a percent. Since
1.32.0 the table is for the voltage the running board reads, measured on the
hairclip's RNABAU 603040 charged full: 4.14 V on its own, 4.12 V running the
T-Display. So 4.12 V is 100 %, and below that a LiPo's usual curve 20 mV lower
for the board's draw: 3.98 V 80 %, 3.83 V 60 %, 3.73 V 40 %, 3.63 V 20 %,
3.48 V 5 %, 3.38 V and below 0 %, straight lines between
(`hardware/battery-runs.xlsx` works it out). The join card, which every
start-up shows (the reset button too), has it at the top, above the Wi-Fi
details: a little battery and the percent, with "CHARGING" on USB. At 20 % or
less a thin orange "BATTERY LOW" strip sits across the top of the screen over
whatever shows, until it's charging; on USB a green strip of the same size
shows a battery filling and "CHARGING" (1.34.0 and newer) instead
(`screen_keep_top` in `main/screen.c` keeps those rows from everything else). Below 3.35 V for 30 seconds the
screen shows "Battery empty" and sleeps as the sleep button does, so the cell isn't run flat; charge it, then
press the button. On USB the pin reads the charger's supply, not the battery
(the TENSTAR clone reads 4.5 to 4.8 V, more than a LiPo ever has): above
4.35 V the player calls that "on USB" (until it's under 4.30 V), never says
low, and never sleeps for it. Since 1.33.0 the percent while charging is
worked out instead: the last percent read on battery (kept in NVS, so a reset
or a battery that ran flat still has it), plus what the time on USB has put
in, steadily up to 80 % and three times slower after, at most 99 % (only
unplugging can say 100 %). The rate starts at 40 % an hour; a minute after
each unplugging the player reads the real percent and moves the rate halfway
to what that charge showed (`@charge ...` in the log). With nothing to start
from (the very first charge) it says just "CHARGING". The Boards page shows
"About 64%, charging". The Boards
page shows each screen's battery beside it: in `GET /info`, in `GET /screens`,
and in a second hello on the network, `ESPER1-BATTERY ESPER-A1B2C3 87 battery`,
that older screens leave out. Every reading goes in the log, such as
`battery: GPIO 34 1934 mV x2 = battery 3868 mV, smoothed 3871 mV: 63%`: check
`battery` against a multimeter across the battery's leads. The sums are in
`main/battery_core.c` (tested in `src/battery.test.ts`), the ADC in
`main/battery.c`.

To time a charge, unplug USB and leave it running. The player counts the
minutes it's awake on battery from the moment it's unplugged, and every 5
minutes saves them with the voltage then (a reset or the sleep button carries
on the count; up to 12 hours of points). It stops at "Battery empty" or when
USB goes back in. Its next start-up says how it went in the log:
`battery: @run last battery run: 239 min (3h 59m) on battery, 4120 -> 3349 mV,
ended by "Battery empty"`, then the curve a line an hour, `@run curve 0 min:
4120 4098 ...` (mV, 5 minutes apart; the last point is the end). Before
1.32.0 a wobble of the voltage near empty could pass for USB and start the
count again, so only the last minutes were timed.

On a 30 × 70 mm perfboard the T-Display's pins go down the two side columns
and the gyro board's along a row past the screen's top end, chip up like the
screen, pins towards the T-Display, VCC on the left. Seven thin wires on the
back join them: `wiring-t-display-perfboard-gyro.png` at the top of the repo.
On a half breadboard it straddles the middle channel with its USB-C off the
right end, and the gyro board lies over the bottom rails
(`wiring-t-display-half-gyro.png`).

| Gyro board pin | T-Display pin |
| --- | --- |
| SDA | GPIO 21 |
| SCL | GPIO 22 |
| VCC, NCS | 3V |
| GND, ADO, FSYNC | G |

On the perfboard the gyro board sits square with the screen, as on the other
boards, and the T-Display build (1.34.0 and newer) expects it that way. On the
half breadboard it can only sit a quarter turn round (pins up, VCC on the
right): set `BOARD_IMU_QUARTER_TURN` in `main/board.h` to 1 and build again,
and it turns the readings back. Either way, lay it as in its picture.

Go by the labels printed on your screen. If its pins are in a different order,
move the wires to match the labels, not the positions. The pins live in
`main/board.h`; if you wire a pin differently, change that line and build again.

## Flash layout (4 MB)

From `partitions.media.csv`, which `src/flashLayout.ts` on the website follows:

| Partition | Offset | Size | Holds |
| --- | --- | --- | --- |
| bootloader | 0x1000 (0x0 on the C3) | 26 KB | ESP-IDF bootloader |
| partition table | 0x8000 | 3 KB | |
| nvs | 0x9000 | 20 KB | Wi-Fi details, the shot count, linked and paired boards |
| otadata | 0xE000 | 8 KB | which player slot to start |
| ota_0 | 0x10000 | 896 KB | the player (about 830 KB on a DevKit, 850 KB on the C3) |
| ota_1 | 0xF0000 | 896 KB | room for the next player version |
| media | 0x1D0000 | 2,240 KB | a 4 KB header, then the JPEG or GIF (up to 2.18 MB) |

There are two player slots so a new version can be written into the spare one
while the current one keeps running. With rollback on
(`CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`), a new version that crashes before it
has started goes back to the one before. A USB install always writes slot
`ota_0` and resets `otadata`. An update over Wi-Fi goes into the spare slot, and only when it's signed with the Kybernetics
update key and isn't older than the version running. So does an update over
USB through the running player (below).

To fit Wi-Fi updates in the 896 KB slot (which can't grow: boards updated
without a cable keep their partition table), `sdkconfig.defaults` leaves out
WPA3, TLS ciphers and curves nothing here uses, IP fragments and assertion
messages.

The media header is described in `main/media_format.h`; the website writes it
in `src/flash/mediaImage.ts`. The player checks the CRC of the whole picture
before drawing it.

`partitions.factory.csv` is the layout for the website's `VITE_FACTORY_APP`
flag (a 640 KB factory app, ASH-33). It is not used yet.

## How it fits together

```
main/
├── main.c           start-up, the main loop, a playlist's pictures in turn
├── version.h        the player's name and version
├── board.h          pins
├── screen.c         ST7789 set-up and drawing (esp_lcd, double-buffered DMA)
├── media.c          the media partition: check, draw, receive; GIF frames worked out a frame ahead
├── media_format.c   the header and CRC-32 (plain C, tested on a computer)
├── scene.c          plays text designs: background, moving sprites, what to redraw
├── scene_format.c   reads designs, motion and drawing (plain C, tested on a computer)
├── shots.c          the shot counter on the screen: tips from the gyro by placement, count/drink/turn/place in NVS, both cores drawing
├── shots_core.c     the shot counter's drinks, liquid, groggy effects and turning (plain C, tested on a computer)
├── imu.c            the gyro board on I2C, read between frames, and "imu ?"
├── imu_core.c       how far it's tipped, which way, and whether that's a shot where it's placed (plain C, tested on a computer)
├── clock.c          the digital clock on the screen: keeps time once told it, redraws only what changes
├── clock_core.c     the clock's face and calendar (plain C, tested on a computer)
├── guess_screen.c   Forehead, the guessing game, on the screen: the gyro for it, redrawn when it changes
├── guess_core.c     the game's rules, its gestures and its picture (plain C, tested on a computer)
├── bottle_screen.c  Spin the Bottle on the screen: the gyro's twists and tips, the website's spins and picks
├── bottle_core.c    the bottle's spin, truth or dare, and its picture (plain C, tested on a computer)
├── link.c           the radio between boards (ESP-NOW) and its keys, for Proximity
├── link_core.c      the radio's frames, SHA-256, HMAC and keys (plain C, tested on a computer)
├── near.c           Proximity: pairing, "I'm here" frames and distances
├── near_core.c      Proximity's distances and its radar screen (plain C, tested on a computer)
├── near_screen.c    the radar screen on the board
├── usb_port.c       the USB serial port: UART0 through the DevKit's USB chip, or the C3's own USB
├── serial_cmd.c     "shots N", "shots drink N", "shots turn N", "shots place N", "shots?", "bottle spin|truth|dare", "imu ?", "time MS OFFSET", "version?" and "update ..." from the website over USB
├── usb_update.c     updates over the USB cable through the running player, with no BOOT button
├── usb_update_core.c their frames: reading, CRC and order (plain C, tested on a computer)
├── gif_decoder.c    streaming GIF decoder (plain C, tested on a computer)
├── wifi_update.c    the screen's own Wi-Fi, always on: GET /, /info, /log, POST /serial, /media, /update (signed), /network
├── wifi_update_core.c a new screen's Wi-Fi card and its QR code, password, version and signature checks, form reading (plain C, tested on a computer)
├── update.html      the screen's page: the website asks it to make each call, from a new tab
├── update_key.h     the public half of the update key (tools/make_update_key.sh)
├── logbuf.c         keeps the last 8 KB of log for GET /log (reading it over Wi-Fi)
└── test_card.c      the colour test card
```

JPEGs are decoded by the TJpgDec copy in the ESP32's (or the C3's) ROM, which reads only
baseline JPEGs; the website always sends baseline. GIFs are decoded row by row
straight to the screen, so no full-frame buffer is needed.

The drawing loops (`scene.c`, `scene_format.c`, `screen.c`, `gif_decoder.c`)
are built with `-O2` rather than the project's size setting, and FreeRTOS
ticks every millisecond so animation steps start on time. On the 30-pin board
a scrolling LED line (about 18,000 pixels a step) redraws in about 20 ms; the
screen's 40 MHz SPI link is the limit for big changes, about 0.4 µs a pixel.

## Build and flash by hand

Open the ESP-IDF terminal (Windows) or run `. $HOME/esp/esp-idf/export.sh`
(macOS/Linux) first, then:

```bash
cd firmware
idf.py set-target esp32      # only the first time; esp32c3 for the C3 Super Mini
idf.py menuconfig            # ESPER screen -> pick your board (38-pin is the default)
idf.py build
idf.py -p PORT flash monitor
```

`PORT` is the board's serial port, such as `COM5` on Windows,
`/dev/cu.usbserial-0001` on macOS, or `/dev/ttyUSB0` on Linux. If flashing
doesn't start, hold **BOOT**, tap **EN**, release **BOOT**, and try again.
The C3 Super Mini shows up as `/dev/cu.usbmodem…` on macOS (`/dev/ttyACM0` on
Linux); for the C3 also add `-D SDKCONFIG_DEFAULTS="sdkconfig.defaults;sdkconfig.board.c3-mini"`
the first time, for its USB log and 160 MHz clock. If it won't flash, hold
**BOOT** while plugging it in.

To put a picture on without the website, size it to 170×320 or smaller, save it
as a baseline JPEG or a GIF, then:

```bash
python tools/make_media.py picture.jpg media.bin
python -m esptool --chip esp32 write_flash 0x1D0000 media.bin   # --chip esp32c3 for the C3
```

Give it several pictures to store them all; each then shows for 15 s, in that
order (firmware 1.14.0 and newer; from 1.5.0 a button stepped through them, and
older players show only the first).
Each header except the last says "NEXT" at byte 0x14, and the next picture
starts at the following 4 KB boundary. Sending a picture from the website
replaces the whole set with that one picture.

Byte 0x18 of a header sets the backlight while that picture shows, 1 to 100
percent (firmware 1.19.0 and newer). Each page of the website has a Brightness
slider for it. Any other value (0xFF, as older websites and `make_media.py`
write) means full, or a text design's own brightness.

```bash
python tools/make_media.py koi.gif rain.gif meadow.gif media.bin
```

## Update the copy the website installs

Once, make the update key: the private half goes to
`~/.kybernetics/update_key.pem` (keep it safe, never share or commit it; lose it
and screens sold with its public half only update over USB), the public half
into `main/update_key.h`, which is committed:

```bash
firmware/tools/make_update_key.sh
```

After changing the player, rebuild it into the website and commit the result.
The build signs each player with the key and refuses a key that doesn't match
`main/update_key.h`:

```bash
cd firmware
tools/build_web.sh
# or, without ESP-IDF installed:
docker run --rm -v "$PWD/..":/project -v ~/.kybernetics:/keys:ro -e KYBERNETICS_UPDATE_KEY=/keys/update_key.pem -w /project/firmware espressif/idf:v6.1 tools/build_web.sh
```

That builds once per board (`sdkconfig.board.devkit-38`,
`sdkconfig.board.devkit-30`, `sdkconfig.board.c3-mini` and
`sdkconfig.board.t-display` on top of `sdkconfig.defaults`), or only the boards
named (`tools/build_web.sh t-display`, leaving the others' builds as they are),
and writes
`public/firmware/esper-1.9/<board>/`: bootloader, partition table, player and a
`manifest.json` in the ESP Web Tools format (`builds` → `chipFamily` → `parts`),
plus the board, each part's size and SHA-256, and the player's signature. The website refuses to install
if a download doesn't match, if the manifest is for another board, or if the
firmware keeps pictures somewhere other than where the site writes them. After
writing, esptool-js checks each part against the MD5 the chip reads back from
its flash.

## Check that an install worked

The screen logs these lines at 115200 baud when it starts. The website shows
them under "Your screen's serial output", or use any serial monitor:

```
I (…) esper: ESPER player 1.1.0 on a 170x320 screen
I (…) esper: board devkit-30: 1.9-inch ST7789 on an ESP32 DevKit 30-pin, BLK GPIO 17
I (…) media: JPEG, 23456 bytes, CRC 0x1a2b3c4d OK
I (…) media: drew JPEG 170x320 at (0,0)
I (…) esper: backlight on: showing the picture
```

The website compares the CRC with the one it sent.

Without a USB cable, the website reads the same lines over the screen's own
Wi-Fi while it's connected: `GET /log?since=N`
returns the log written since byte N from the last 8 KB the player keeps,
with `X-Log-Start` (where the text really starts) and `X-Log-Next` (what to
ask for next). It starts once the player is running, so the ROM and
bootloader lines are still only on USB.

## Tests

`npm test` at the top of the repo compiles `gif_decoder.c`, `media_format.c`,
`scene_format.c`, `shots_core.c`, `link_core.c`, `wifi_update_core.c` and
`usb_update_core.c` with your computer's C compiler (`test/host.c`,
`test/scene_host.c`, `test/shots_host.c`, `test/link_host.c`,
`test/wifi_update_host.c`, `test/usb_update_host.c`) and runs
them on exactly what the website produces. `test/link_sim` runs several
boards' real radio and Proximity code as separate processes.

## If the picture looks wrong

The test card shows when nothing usable is stored (install the player over USB
without sending anything to see it): seven bars (white, yellow, cyan, green,
magenta, red, blue), a grey ramp, a white triangle in the top-left corner, and
a thin white frame round the edge. Then run `idf.py menuconfig`,
open **ESPER screen**, change one setting, and build and flash again.

| What you see | Setting |
| --- | --- |
| Red and blue are swapped | flip **Screen uses BGR colour order** |
| Colours look like a photo negative (white bar looks black) | flip **Invert colours** |
| The corner triangle is top right | flip **Mirror the picture left to right** |
| Picture is upside down | flip both mirror settings (both come on: the 1.9-inch screen's own top is its pin edge, and they turn the picture round so it stands upright with the pins at the bottom, as wired) |
| Noise, stripes or a garbled picture | lower **SPI clock** to 20 MHz |
| An edge of the white frame is missing, or a stripe of noise down one side | the 35-column offset in `board.h` is wrong for your screen |
| Screen stays dark | check the wiring, especially VCC on 3V3 and BLK on GPIO 32 |

## Not checked on a real board yet

This builds cleanly with ESP-IDF v6.1, and the GIF decoder, media header and
radio frames are tested on a computer against what the website sends. It has
not run on hardware. These parts are best guesses until it does:

- **Colour order, invert and the 35-column offset.** RGB with colours inverted
  is what most 1.9-inch IPS ST7789 screens need.
- **JPEG drawing**, which uses the ROM decoder and can't run on a computer.
- **The screen's own Wi-Fi.** It builds, and its card, password, version and
  signature checks, and the build's signing are tested on a computer, and a C3
  boots 1.24.0 and answers `wifi?` with its name and password. Not yet tried
  with a phone: the access point next to the radio link, joining a
  network for Boards, the website's page in a background tab on a phone
  (iPhones may pause it), and writing the spare slot as it arrives.
- **The ESP32-C3 Super Mini build.** It builds, but hasn't run on a C3: the
  website's commands over the C3's own USB, restarting it from the website,
  and how fast it draws at 160 MHz on one core (the shot counter draws on one
  core instead of two) are untested.
- **The T-Display build.** A TENSTAR T-Display (CH9102, 16 MB flash) runs
  1.29.0 and shows the test card the right way up, in the right colours, with
  its whole frame. Its MPU-6500, wired as in the picture, reads 1 g towards
  the picture's top standing upright, so the quarter turn is right. Not yet
  tried: pictures and pages drawn 3/4 size, and how fast it draws. The sleep
  button (1.30.0) builds and its timing passes its tests, but hasn't been
  pressed on a T-Display yet: sleeping, waking, and the current it draws
  asleep are unmeasured. The battery level (1.31.0) runs on the TENSTAR
  T-Display with an 800 mAh LiPo: on USB it reads a steady 4.57 V (2285 mV
  at GPIO 34) and says "100%, on USB". Not yet checked: readings on battery
  alone against a multimeter, and the "BATTERY LOW" strip and "Battery empty"
  sleep on a real low battery. A full charge ran the stress test (a
  full-screen GIF changing every pixel each frame, 100 % brightness, Wi-Fi on)
  for 3 h 59 min (`hardware/battery-runs.xlsx`).
