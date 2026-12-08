// @vitest-environment happy-dom
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import { BOARD_STORAGE_KEY } from './boards.ts'
import { FLASH_COPY } from './flash/copy.ts'
import { readMediaHeader } from './flash/mediaImage.ts'
import { browserDriver, setFlashDriver, type FlashDriver } from './flash/useFlash.ts'
import { MEDIA_HEADER_BYTES } from './flashLayout.ts'
import { parseShots } from './shots/shotsCore.ts'

const PORT = { getInfo: () => ({ usbVendorId: 0x10c4 }) } as unknown as SerialPort

let root: Root | null = null
let sent: string[]
let written: Uint8Array | null
let screenSays: ((text: string) => void) | null

/** A screen on USB that records what it's sent, and can print lines of its own. */
function fakeDriver(): FlashDriver {
  return {
    ...browserDriver,
    hasWebSerial: () => true,
    choosePort: async () => PORT,
    loadFirmware: async (board) => ({
      manifest: { name: 'ESPER player', version: '1.7.0', board, mediaOffset: 0x1d0000, builds: [{ chipFamily: 'ESP32', parts: [] }] },
      chipFamily: 'ESP32',
      parts: [{ data: new Uint8Array(4), address: 0x10000 }],
    }),
    writeOverUsb: async (_port, firmware, onProgress) => {
      written = firmware.parts.at(-1)!.data
      onProgress(1)
    },
    openImprov: async (_port, options) => {
      screenSays = (text) => options.onText?.(new TextEncoder().encode(text))
      return {
        restart: async () => {},
        waitForPlayer: async () => [],
        joinWifi: async () => [],
        close: async () => {},
        sendLine: async (text: string) => {
          sent.push(text)
        },
      }
    },
  }
}

beforeEach(() => {
  document.body.innerHTML = ''
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  localStorage.setItem(BOARD_STORAGE_KEY, 'devkit-30')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.history.replaceState(null, '', '/shots')
  sent = []
  written = null
  screenSays = null
  setFlashDriver(fakeDriver())
})

afterEach(() => {
  if (root) {
    act(() => root?.unmount())
    root = null
  }
  window.history.replaceState(null, '', '/pictures')
  setFlashDriver()
  vi.unstubAllEnvs()
})

async function settle(ms = 40) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

async function mount() {
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root?.render(<App />))
  await settle()
  return container
}

function button(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === name)
  if (!found) throw new Error(`no button "${name}"`)
  return found
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.click()
  })
  await settle()
}

async function type(field: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function pointer(element: HTMLElement, type: 'pointerdown' | 'pointerup') {
  await act(async () => {
    element.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1 }))
  })
}

const shown = () => document.querySelector('.shots-count__number')?.textContent

function radio(value: string): HTMLInputElement {
  const found = document.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)
  if (!found) throw new Error(`no choice "${value}"`)
  return found
}
const level = () => document.querySelector('.shots-levels__item[aria-current="step"] strong')?.textContent

describe('Shots page', () => {
  it('is in the navbar', async () => {
    await mount()
    const link = [...document.querySelectorAll<HTMLAnchorElement>('.subtabs a')].find((item) => item.textContent === 'shots')
    expect(document.querySelector('.dock [aria-current="page"]')?.textContent).toBe('play')
    expect(link?.getAttribute('href')).toBe('/shots')
    expect(link?.getAttribute('aria-current')).toBe('page')
  })

  it('counts up, down, resets, and sets any count up to 999', async () => {
    await mount()
    expect(shown()).toBe('0')
    expect(button('−1').disabled).toBe(true)
    await click(button('+1'))
    await click(button('+1'))
    await click(button('−1'))
    expect(shown()).toBe('1')

    const field = document.querySelector<HTMLInputElement>('#shots-set')!
    await type(field, '1000')
    expect(button('Set').disabled).toBe(true)
    expect(document.body.textContent).toContain('A whole number from 0 to 999.')
    await type(field, '42')
    await act(async () => {
      field.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(shown()).toBe('42')
    expect(localStorage.getItem('kybernetics:shots-count')).toBe('42')

    await click(button('Reset to 0'))
    expect(shown()).toBe('0')
  })

  it('counts one per tip of the glass, and gets groggier', async () => {
    localStorage.setItem('kybernetics:shots-count', '2')
    await mount()
    expect(level()).toBe('Normal')
    const tip = button('Hold to tip the glass')
    await pointer(tip, 'pointerdown')
    expect(shown()).toBe('3')
    expect(tip.getAttribute('aria-pressed')).toBe('true')
    await pointer(tip, 'pointerup')
    expect(level()).toBe('Groggy')
    for (let i = 0; i < 3; i++) {
      await pointer(tip, 'pointerdown')
      await pointer(tip, 'pointerup')
    }
    expect(shown()).toBe('6')
    expect(level()).toBe('Stronger')
    for (let i = 0; i < 2; i++) {
      await pointer(tip, 'pointerdown')
      await pointer(tip, 'pointerup')
    }
    expect(level()).toBe('The most')
  })

  it('sends the counter over USB, starting from the count, drink, way up and placement shown', async () => {
    localStorage.setItem('kybernetics:shots-count', '5')
    await mount()
    await click(radio('tequila'))
    await click(radio('90'))
    await click(radio('forehead'))
    const canvas = document.querySelector<HTMLCanvasElement>('.shots-preview__canvas')!
    expect([canvas.width, canvas.height]).toEqual([320, 170])
    expect(document.body.textContent).toContain('tequila, sideways ↺, on your forehead, starting from 5')
    await click(button(FLASH_COPY.sendUsb))
    await settle(80)
    expect(written).not.toBeNull()
    expect(readMediaHeader(written!)?.kind).toBe('shots')
    expect(parseShots(written!.subarray(MEDIA_HEADER_BYTES))).toEqual({ count: 5, drink: 1, turn: 1, place: 1 })
    expect(JSON.parse(localStorage.getItem('kybernetics:shots-look')!)).toEqual({ drink: 1, turn: 1, place: 1 })
  })

  it('asks where the screen goes, and says which tilt counts there', async () => {
    await mount()
    const options = [...document.querySelectorAll<HTMLLabelElement>('.placement-option')]
    expect(options.map((option) => option.querySelector('.placement-option__label')?.textContent)).toEqual([
      'Lying flat',
      'On your forehead',
      'On the left side of your head',
      'On the right side of your head',
    ])
    expect(radio('flat').checked).toBe(true)
    for (const option of options.slice(1)) {
      expect(option.textContent).toContain('Tip your head back past 45°')
      expect(option.textContent).toContain('Nods, turns and leaning sideways don’t count.')
    }
    // Nothing stands on a table or a cup any more.
    expect(document.body.textContent).not.toMatch(/standing up|on your cup/i)
    expect(options.every((option) => option.querySelector('canvas.placement-option__art'))).toBe(true)
    // Nothing about a tilt switch, nor how to wire the gyro board.
    expect(document.body.textContent).not.toMatch(/tilt switch/i)
    expect(document.body.textContent).not.toContain('The gyro board')
  })

  it('changes the count on a connected screen, and follows the tips it counts', async () => {
    await mount()
    await click(button('Connect over USB'))
    expect(document.body.textContent).toContain('Connected: the count changes on your screen too.')

    await click(button('+1'))
    expect(sent).toEqual(['shots 1'])

    // The screen counts a real tip: the page follows, and doesn't send it back.
    await act(async () => screenSays!('I (5120) shots: count 7 (tipped to the right)\r\n'))
    await settle()
    expect(shown()).toBe('7')
    expect(sent).toEqual(['shots 1'])

    // The drink, the way up and the placement go live too, and the page follows what the screen says it shows.
    await click(radio('cognac'))
    await click(radio('270'))
    await click(radio('right'))
    expect(sent).toEqual(['shots 1', 'shots drink 2', 'shots turn 3', 'shots place 3'])
    await act(async () => screenSays!('I (5300) shots: drink cocktail, turn 2, place left\r\n'))
    await settle()
    expect(radio('cocktail').checked).toBe(true)
    expect(radio('180').checked).toBe(true)
    expect(radio('left').checked).toBe(true)
    expect(sent).toHaveLength(4)
    // Older firmware doesn't say where it goes: the page keeps what it had.
    await act(async () => screenSays!('I (5400) shots: drink beer, turn 2\r\n'))
    await settle()
    expect(radio('left').checked).toBe(true)

    await act(async () => screenSays!('W (6000) shots: not showing the shot counter: send it from the Shots page first\r\n'))
    await settle()
    expect(document.body.textContent).toContain('isn’t showing the shot counter yet')
  })
})
