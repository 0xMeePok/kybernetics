// @vitest-environment happy-dom
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import { BOARD_STORAGE_KEY } from './boards.ts'
import { bottleName, newBottle, parseBottle } from './bottle/bottleCore.ts'
import { BUILT_IN_PROMPTS } from './bottle/decks.ts'
import { FLASH_COPY } from './flash/copy.ts'
import { readMediaHeader } from './flash/mediaImage.ts'
import { browserDriver, setFlashDriver, type FlashDriver } from './flash/useFlash.ts'
import { MEDIA_HEADER_BYTES } from './flashLayout.ts'
import { pageLoaded } from './pageLoaded.ts'

const PORT = { getInfo: () => ({ usbVendorId: 0x1a86 }) } as unknown as SerialPort

let root: Root | null = null
let written: Uint8Array | null

function fakeDriver(): FlashDriver {
  return {
    ...browserDriver,
    hasWebSerial: () => true,
    choosePort: async () => PORT,
    loadFirmware: async (board) => ({
      manifest: { name: 'ESPER player', version: '1.18.0', board, mediaOffset: 0x1d0000, builds: [{ chipFamily: 'ESP32', parts: [] }] },
      chipFamily: 'ESP32',
      parts: [{ data: new Uint8Array(4), address: 0x10000 }],
    }),
    writeOverUsb: async (_port, firmware, onProgress) => {
      written = firmware.parts.at(-1)!.data
      onProgress(1)
    },
  }
}

beforeEach(() => {
  document.body.innerHTML = ''
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  localStorage.setItem(BOARD_STORAGE_KEY, 'devkit-30')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.history.replaceState(null, '', '/bottle')
  written = null
  setFlashDriver(fakeDriver())
})

afterEach(() => {
  if (root) {
    act(() => root?.unmount())
    root = null
  }
  vi.useRealTimers()
  window.history.replaceState(null, '', '/pictures')
  setFlashDriver()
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
  await pageLoaded()
  await settle()
  return container
}

function button(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === name)
  if (!found) throw new Error(`no button "${name}"`)
  return found
}

async function click(element: HTMLElement, ms = 40) {
  await act(async () => {
    element.click()
  })
  await settle(ms)
}

async function fill(field: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function pick(select: HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

const list = (kind: string, rating: string) =>
  [...document.querySelectorAll<HTMLElement>('.bottle-list')].find(
    (item) => item.querySelector('.bottle-list__name')?.textContent === kind && item.querySelector('.bottle-list__rating')?.textContent === rating,
  )!
const ticked = (kind: string, rating: string) => list(kind, rating).querySelector('input')!.checked

describe('Bottle page', () => {
  it('is in Play, with family and 18+ truths and dares, family ticked to start', async () => {
    await mount()
    const link = [...document.querySelectorAll<HTMLAnchorElement>('.subtabs a')].find((item) => item.textContent === 'bottle')
    expect(document.querySelector('.dock [aria-current="page"]')?.textContent).toBe('play')
    expect(link?.getAttribute('aria-current')).toBe('page')
    expect(document.querySelector('h1')?.textContent).toBe('Bottle')
    expect([ticked('Truths', 'Family'), ticked('Dares', 'Family'), ticked('Truths', '18+'), ticked('Dares', '18+')]).toEqual([true, true, false, false])
    expect(document.querySelector('canvas.bottle-preview__canvas')?.getAttribute('width')).toBe('170')
    expect(document.body.textContent).toContain('with 40 truths and 40 dares.')
    expect(document.body.textContent).not.toContain('for adults only')
  })

  it('spins the bottle from the page, then deals a truth or a dare', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await mount()
    expect(button('Truth').disabled).toBe(true)
    await click(button('Spin the bottle'))
    expect(button('Spinning…').disabled).toBe(true)
    // The longest spin is under 6 s, then it points for 1.5 s and asks.
    await act(async () => {
      vi.advanceTimersByTime(8000)
    })
    await settle()
    expect(document.querySelector('.bottle-preview__prompt')?.textContent).toBe('Truth or dare?')
    await click(button('Dare'))
    const family = BUILT_IN_PROMPTS.find((item) => item.id === 'dare-family')!.prompts
    const shown = document.querySelector('.bottle-preview__prompt')!.textContent!
    expect(shown.startsWith('Dare ')).toBe(true)
    expect(family).toContain(shown.slice('Dare '.length))
    expect(button('Another dare').disabled).toBe(false)
  })

  it('sends the ticked lists and your own, 18+ included when ticked', async () => {
    await mount()
    await click(list('Truths', '18+').querySelector('input')!)
    await click(list('Dares', 'Family').querySelector('input')!)
    expect(document.body.textContent).toContain('for adults only')
    await fill(document.querySelector<HTMLTextAreaElement>('#bottle-own-dares')!, 'Sing like a pirate\n\nBe the café’s DJ ☕')
    expect(JSON.parse(localStorage.getItem('kybernetics:bottle')!)).toMatchObject({ off: ['dare-adult', 'dare-family'] })
    expect(document.body.textContent).toContain('with 80 truths and 2 dares.')

    await click(button(FLASH_COPY.sendUsb), 200)
    expect(readMediaHeader(written!)?.kind).toBe('bottle')
    const deck = parseBottle(written!.subarray(MEDIA_HEADER_BYTES))!
    expect([deck.truths, deck.dares]).toEqual([80, 2])
    const at = deck.dareAt[1]!
    expect(String.fromCharCode(...deck.data.subarray(at + 1, at + 1 + deck.data[at]!))).toBe("BE THE CAFE'S DJ")
  })

  it('cuts the table into 2 to 20 named slices, and sends them', async () => {
    await mount()
    const count = document.querySelector<HTMLSelectElement>('#bottle-slices')!
    expect([...count.options].map((option) => Number(option.value))).toEqual([0, ...Array.from({ length: 19 }, (_, k) => k + 2)])
    expect(document.querySelectorAll('.bottle-players__name')).toHaveLength(0)
    await pick(count, '4')
    const fields = [...document.querySelectorAll<HTMLInputElement>('.bottle-players__name input')]
    expect(fields.map((field) => field.placeholder)).toEqual(['Player 1', 'Player 2', 'Player 3', 'Player 4'])
    await fill(fields[0]!, 'Sam')
    await fill(fields[2]!, 'Zoë Q')
    expect(JSON.parse(localStorage.getItem('kybernetics:bottle')!)).toMatchObject({ slices: 4, names: ['Sam', '', 'Zoë Q'] })

    await click(button(FLASH_COPY.sendUsb), 200)
    const deck = parseBottle(written!.subarray(MEDIA_HEADER_BYTES))!
    expect(deck.slices).toBe(4)
    const b = newBottle(deck, 1)
    expect([0, 1, 2, 3].map((k) => bottleName(b, k))).toEqual(['SAM', '2', 'ZOE Q', '4'])
  })

  it('sends the brightness set on the page, and keeps it for next time', async () => {
    await mount()
    await click(button(FLASH_COPY.sendUsb), 200)
    expect(written![0x18]).toBe(100)
    const field = document.querySelector<HTMLInputElement>('.brightness-panel input[type="number"]')!
    expect(field.value).toBe('100')
    await fill(field, '40')
    expect(localStorage.getItem('kybernetics:brightness:bottle')).toBe('40')
    expect(document.querySelector<HTMLCanvasElement>('canvas.bottle-preview__canvas')!.style.filter).toBe('brightness(0.4)')
    await click(button(FLASH_COPY.sendUsb), 200)
    expect(written![0x18]).toBe(40)
  })

  it('says to lift it towards you for a truth and away for a dare', async () => {
    await mount()
    expect(document.body.textContent).toContain('tilt it towards themselves for a truth, or away from themselves (its top edge down) for a dare')
    expect(document.body.textContent).not.toMatch(/tip (it |the screen )?left|tip (it )?right/i)
  })
})
