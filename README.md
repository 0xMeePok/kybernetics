# Kybernetics

A free, open-source site that previews pictures and examples on a small color screen, and puts them on it with one click, from a phone over the screen's own Wi-Fi or from a computer over USB:

- 1.9-inch ST7789, 170×320, on an ESP32 DevKit (38-pin or 30-pin) or an ESP32-C3 Super Mini, all with 4 MB flash
- The T-Display ESP32, with its own 1.14-inch ST7789V (135×240): everything is made for 170×320 and drawn 3/4 size to fit, with a thin black strip each side

**Wi-Fi is on by default** (player 1.24.0 and newer). Every screen runs its own Wi-Fi, `ESPER-XXXXXX`, with a password printed on the card in the box. A phone joins it, and from then on the site sends pictures, games and commands, runs Boards and Proximity, and updates the firmware, with no cable and no buttons on the screen. See [Put it on my screen](#put-it-on-my-screen).

The site follows the design of ashleychung.xyz: paper with a graph-paper grid, ink lines, DM Sans, DM Mono and Instrument Serif, and a dark mode. A dock along the bottom has four sections, and each page's other pages are tabs under its title:

- **index**: the home page. Its screen plays everything the screen can do, one after another, each drawn by the same code as its page: the clock at your time, your newest upload, your sign, your callout, your shot count and drink, a round of Forehead, a spin of the bottle, and Proximity. Below it, a card for each page plays that page's screen while the card is in view.
- **show**: Pictures (`/pictures`), Screens (`/screens`) and Text (`/text`).
- **play**: Shots (`/shots`), Forehead (`/forehead`) and Spin the Bottle (`/bottle`).
- **link**: Boards (`/boards`, which `/wifi` now opens), Proximity (`/proximity`) and Update (`/update`).

In the browser you can:

- Pick an example: the Digital clock, or a Callout with a name and a short description you type.
- Upload a JPEG, PNG, WebP, or GIF. Pictures are shown whole (`object-fit: contain`) with dark bars where the shape doesn't match the screen.
- Find past uploads under **My uploads**. They are saved in this browser's IndexedDB and never leave the device.
- Crop and rotate an upload. The original file is kept; the crop is saved as settings, and GIFs keep playing.
- If an upload is too big for the screen's picture space (2.18 MB, see `firmware/partitions.media.csv`), pick Light, Balanced or Strong compression and preview the result on the screen. Pictures use MozJPEG (via jSquash) and GIFs use gifuct-js + gifenc, all in a Web Worker in the browser.
- Click **Put it on my screen** (ASH-19). The screen draws the Digital clock itself (`firmware/main/clock_core.c`, previewed pixel for pixel by `src/clock/clockCore.ts`). It has no clock that survives a power cut and never goes online, so it asks the site for the time, which answers from any page while connected over its Wi-Fi or USB; after a power cut it shows dashes until it's told again.
- On the **Text** page (under show in the dock), make a sign like an LED scroller: text in Plain, Neon or LED looks, nine kinds of lettering, any colour and size, placed and sized by dragging, turned to any angle, still, blinking or scrolling in any direction at the speed you pick, with pictures or a moving GIF behind. The screen can stand upright, sideways or upside down, and each design sets how bright the screen is. Layers always stay on the screen, so none can be lost off an edge. Designs are saved in this browser (IndexedDB) to open and change later, and sent to the screen like pictures.

- On the **Shots** page, a shot counter: a pixel-art drink and the count over a glass of it that sloshes, crashes against a wall on every tip of the screen (read by its gyro board) and splashes. A new count flashes bold. From 3 the screen starts to look groggy, stronger from 6 and the most from 8 (sway, bobbing, double vision, colours splitting, dark edges). Pour beer, tequila (clear), cognac or a blue cocktail, each with its own glass, and stand the screen upright, sideways (a wide glass, drink and count side by side) or upside down. The page plays it as the screen will, sets or resets the count (up to 999), and with the screen connected over its Wi-Fi or USB, changes to the count, drink and way up reach the screen at once and the screen's tips show up on the page.

## Shot counter

The player draws the counter itself (`firmware/main/shots_core.c`): an 85-column wave simulation for the beer, whole-number maths only, about 30 frames a second at every level with the drawing split across both cores. The preview is a line-for-line copy in TypeScript (`src/shots/shotsCore.ts`), and a test compiles the C and checks every pixel matches. The count, drink and way up are kept in the screen's NVS, so they survive a power cut; sending the counter again starts it from what's on the page. Turned, the player lays each band out the way it lands on the glass as it draws it (`shots_place`), and the test checks that against the Text page's own orientation maths. Over USB the page sends `shots N`, `shots drink N` and `shots turn N`, and reads the screen's `shots: count N` and `shots: drink …, turn N` log lines (`firmware/main/serial_cmd.c`).

## Text designs

The site doesn't send a GIF of scrolling text: that would be large and choppy. It draws each part of the design (a line of text, the LED dots, a picture) once into a small picture with see-through edges, a *sprite*, works out where it sits and how it moves on the screen, and sends those (`src/text/`). The player (1.6.0 and newer) moves and blinks the sprites itself, redrawing only what changed each step (`firmware/main/scene.c`), so text scrolls smoothly and a long message stays small. Anything behind the first moving part is drawn once into the background; a GIF at the back plays under the text.

The preview on the page uses the same sprites and the same timing code as the player (`src/text/sceneFormat.ts` mirrors `firmware/main/scene_format.c`), so it moves exactly like the screen. A screen with a player older than 1.6.0 needs updating before it takes designs; the site says so.

## Put it on my screen

**Over the screen's own Wi-Fi (the default).** Every screen with player 1.24.0 or newer runs its own Wi-Fi network all the time: `ESPER-` and the end of its MAC, WPA2, with a 12-digit password it makes on its first start. Both are on the card in the box, and a new screen shows them until something is sent to it, with a QR code under them: point the phone's camera at it to join without typing. On the phone, join that network (stay on it when the phone says it has no internet), then tap **Connect** on any page. The site is on https and the screen serves plain http, which a page can't call directly, so the site opens the screen's own page (`http://192.168.4.1/`, `firmware/main/update.html`) in a new tab and asks it with `postMessage` to make each call: send a picture, run a command, read the log. Leave that tab open. The connection carries over between pages (`src/flash/screenWifi.ts`, `src/components/ScreenWifiConnect.tsx`).

Everything that works over USB works this way: pictures, text designs, the clock, Shots, Forehead, Spin the Bottle, Boards and Proximity. The commands and log go over the same lines as USB (`POST /serial`, `GET /log`), so the site's Proximity code is the same over either.

**Updates over Wi-Fi.** The **Update** page downloads the new player while the phone still has internet, then sends it over the screen's Wi-Fi. The screen takes it only when it's signed with the Kybernetics update key (ECDSA P-256; the public half is built into the firmware), is for its board, and isn't older than what it runs. It then restarts on it, and goes back to the old one if the new one crashes. A screen older than 1.24.0 needs one install over USB first.

**Joining again.** The **Boards** page keeps each screen's own Wi-Fi name and password in the browser, with a QR code to join it again: learnt when the phone connects over that Wi-Fi (a screen on 1.25.0 or newer tells a phone on its own Wi-Fi its password, and never over another network), over USB, or typed from the card in the box.

**Boards: every screen on one network** (player 1.25.0 and newer). On the Boards page each screen is told a network to join, your phone's hotspot or your home Wi-Fi, over its own Wi-Fi, so the password goes nowhere else. Every screen joins the same one: joining moves a screen's radio to that network's channel. With the phone on that network too, the site connects through one screen's page and reaches each of the others straight at its address there (the screens let pages from private addresses call them), so you send to any of them, or several at once, and choose what each one shows. There is no main screen and nothing goes by radio. Updates are on the Update page.

The page follows that order: put the phone on the network, **Find your screens**, then choose what each one shows. From player 1.27.0, screens on the network find each other (each says hello by UDP broadcast every 5 s), so connecting through any one of them lists them all, not only those added from this browser. A new phone or browser learns them the same way, over any one screen's own Wi-Fi. Putting a new screen on the network, with each screen's QR code, is further down the same page.

**Over USB.** On a computer with Chrome or Edge, plug the screen in and click the button; the browser shows its device list once. The site installs the player and the picture with [esptool-js](https://github.com/espressif/esptool-js) (Espressif's own flasher) over Web Serial, restarts the screen, and then shows the screen's Wi-Fi name and password for the card in the box. USB is how a screen gets its first firmware, and how one older than 1.24.0 gets Wi-Fi.

Player 1.26.0 drops two older ways in: the home-network mode, where USB set the screen up on your Wi-Fi with [Improv Serial](https://www.improv-wifi.com/serial/) and the site then found it by name, and the radio hub, where one screen on USB passed pictures to others. The screen's own Wi-Fi and Boards replace both; the radio is now only for Proximity (see [firmware/README.md](firmware/README.md)).

What gets sent is always made for the screen: a baseline JPEG, or a GIF, no bigger than 170×320. A compressed choice is sent exactly as previewed. Anything else (an upload that fits, or the Callout drawn on a canvas) goes through the same compressor at the lightest strength that fits. Nothing is uploaded to a server.

The firmware the site installs lives in `public/firmware/esper-1.9/<board>/`, one build per board (38-pin and 30-pin DevKit, the C3 Super Mini and the T-Display), each with an ESP Web Tools-style manifest the site checks every download against. The site asks which board the screen is wired to before the first USB install, and shows the screen's serial output live, with what it reports about the picture. Rebuild it with `firmware/tools/build_web.sh` after changing the firmware; the build signs each player with your update key, which you make once with `firmware/tools/make_update_key.sh` and never commit or share. See [firmware/README.md](firmware/README.md).

## Reset a screen

To put a screen back the way it came, plug it in over USB and run:

```bash
npm run reset-screen
```

It finds the screen's port, reads its board from its start-up log, says what will be erased and asks first. Then it erases the whole flash and writes the player from `public/firmware/esper-1.9/<board>/`. The screen loses its picture or playlist, the network it was put on, paired boards, shot counts and its own Wi-Fi password, and starts on its join card with a new password. Close any tab or serial monitor using the screen first. Some boards (a 30-pin USB-C DevKit, for one) restart but don't switch into install mode by themselves, so esptool says "Wrong boot mode": hold the board's BOOT button while it connects, as with an install from the site. It needs esptool (`pip install esptool`). `--port`, `--board` (for a blank DevKit, whose board can't be read) and `--yes` (don't ask) are there when needed.

## Install

```bash
npm install
```

## Dev server

```bash
npm run dev
```

## Tests

```bash
npm test
```

The tests are in `src/`, next to what they cover, and fall into three kinds:

- **Pages** (`src/*Page.test.tsx`, `src/flash.test.tsx` and the like) render the whole site in happy-dom with a fake USB flasher (`setFlashDriver`) or a fake screen on its own Wi-Fi (`src/flash/fakeScreenWifi.ts`), and click through it as a person would.
- **The site's own logic** (cropping, compression, uploads, text designs, the send copy) is tested on its own.
- **The site against the firmware.** Where the site and the player must agree (the media header, text designs, the clock, Shots, Forehead, Spin the Bottle, Proximity, the screen's Wi-Fi), the player's C code is compiled for this computer (`firmware/test/`) and checked against the TypeScript copy, pixel for pixel or byte for byte. `src/near/nearSim.test.ts` goes further: it runs several boards' real radio and Proximity code as separate processes passing frames over localhost (`src/link/simBoards.ts`, `firmware/test/link_sim`). It can fail now and then when the computer is busy; it passes on its own.

`src/flash/deviceFormat.test.ts` compiles the player's own C code (the GIF decoder and the media header check) with the computer's C compiler and runs it on exactly what the site produces; `src/text/sceneFormat.test.ts` does the same for text designs, checking the player draws every pixel at every moment as the editor does. `src/flash/wifiUpdate.test.ts` does the same for the screen's Wi-Fi (its card, password, version and signature checks, and its QR code, checked module for module against [uqr](https://github.com/unjs/uqr)), and signs a player with the build's own signing code and checks the signature. They are skipped where there is no `cc` (or, for signing, no Python `cryptography`).

## Production build

```bash
npm run build
```

The production build writes a static site to `dist/`. Host that output on Vercel as a static SPA. `vercel.json` sends unknown paths to `index.html`; files in `public/` are still served as static assets.

Curated example metadata and assets go in `public/examples/` and are served from `/examples/`.

## Feature flags

Flags are Vite env vars, read at build time in `src/features.ts`.

| Flag | Default | What it does |
| --- | --- | --- |
| `VITE_FACTORY_APP` | off | Adds the 640 KB factory app (Wi-Fi + OTA downloader, ASH-33) that holding BOOT goes back to (ASH-32). It uses a different layout (one player slot plus the factory app, 2.43 MB of pictures). |

The factory app itself isn't built yet (ASH-33). With the flag on, the site uses the factory layout, and **Put it on my screen** refuses to install until firmware for that layout is in `public/firmware/`.

To turn the factory app on:

1. **On the live site:** in Vercel, open the project's **Settings → Environment Variables**, add `VITE_FACTORY_APP` with the value `true`, then redeploy.
2. **Locally:** put `VITE_FACTORY_APP=true` in `.env.local` and restart `npm run dev`.
3. **Firmware:** build the player with `firmware/partitions.factory.csv` instead of `firmware/partitions.media.csv`
   (`CONFIG_PARTITION_TABLE_CUSTOM_FILENAME` in `sdkconfig.defaults`), and flash the factory app at `0x10000`.

The two partition tables match `PLAYER_LAYOUT` and `FACTORY_LAYOUT` in `src/flashLayout.ts`, and a test checks that they stay in step. Every device must use the same layout as the site that flashes it. Switching the flag later means re-installing each screen once over USB.
