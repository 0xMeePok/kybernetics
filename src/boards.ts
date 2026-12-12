/**
 * The boards the 1.9-inch screen can be wired to: two ESP32 DevKits and an ESP32-C3 Super Mini;
 * and the T-Display, with its own 1.14-inch screen, which shows the same 170x320 pictures 3/4 size.
 * Like ESPVerse, each board gets its own firmware build, because the backlight and gyro pins
 * differ (and the C3 is another chip): firmware made for one board's wiring leaves the other's
 * backlight pin alone, and the screen looks dead.
 * Keep in step with ESPER_BOARD in firmware/main/Kconfig.projbuild.
 */
export const boards = [
  {
    id: 'devkit-38',
    title: '38-pin DevKit',
    detail: 'CP2102 USB chip. Screen BLK on GPIO 32, gyro board on GPIO 16 and 17.',
  },
  {
    id: 'devkit-30',
    title: '30-pin USB-C DevKit',
    detail: 'CH340C USB chip. Screen BLK on GPIO 17, gyro board on GPIO 5 and 15.',
  },
  {
    id: 'c3-mini',
    title: 'ESP32-C3 Super Mini',
    detail: 'Its own USB, no USB chip. Screen BLK on GPIO 5, gyro board on GPIO 0 and 1.',
  },
  {
    id: 't-display',
    title: 'T-Display ESP32',
    detail: 'Its own 1.14-inch screen, which shows everything 3/4 size. CH9102 USB chip, gyro board on GPIO 21 and 22.',
  },
] as const

export type Board = (typeof boards)[number]
export type BoardId = Board['id']

export const BOARD_STORAGE_KEY = 'kybernetics:board'

export function isBoardId(value: unknown): value is BoardId {
  return boards.some((board) => board.id === value)
}

export function boardFor(id: BoardId): Board {
  return boards.find((board) => board.id === id)!
}

/** The board picked until another is: the 30-pin USB-C DevKit, the one ESPER screens are built on. */
export const DEFAULT_BOARD: BoardId = 'devkit-30'

export function readBoard(): BoardId {
  try {
    const value = localStorage.getItem(BOARD_STORAGE_KEY)
    return isBoardId(value) ? value : DEFAULT_BOARD
  } catch {
    return DEFAULT_BOARD
  }
}

export function saveBoard(id: BoardId) {
  try {
    localStorage.setItem(BOARD_STORAGE_KEY, id)
  } catch {
    // Private mode or storage off: the board is asked for again next time.
  }
}
