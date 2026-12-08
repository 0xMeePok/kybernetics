// @vitest-environment happy-dom
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import App from './App.tsx'
import { BOARD_STORAGE_KEY } from './boards.ts'
import { FLASH_COPY } from './flash/copy.ts'
import { readMediaHeader } from './flash/mediaImage.ts'
import { browserDriver, setFlashDriver, type FlashDriver } from './flash/useFlash.ts'
import { MEDIA_HEADER_BYTES } from './flashLayout.ts'
import { deckName, deckWord, parseGuess } from './guess/guessCore.ts'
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
      manifest: { name: 'ESPER player', version: '1.13.0', board, mediaOffset: 0x1d0000, builds: [{ chipFamily: 'ESP32', parts: [] }] },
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
  window.history.replaceState(null, '', '/forehead')
  written = null
  setFlashDriver(fakeDriver())
})

afterEach(() => {
  if (root) {
    act(() => root?.unmount())
    root = null
  }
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

async function fill(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const deckNames = () => [...document.querySelectorAll('.guess-deck__name')].map((item) => item.textContent)
const checkbox = (name: string) =>
  [...document.querySelectorAll<HTMLLabelElement>('.guess-deck__pick')].find((item) => item.textContent?.includes(name))!.querySelector('input')!

describe('Forehead page', () => {
  it('is in the navbar, with the three decks that come with it and a preview of the game', async () => {
    await mount()
    const link = [...document.querySelectorAll<HTMLAnchorElement>('.subtabs a')].find((item) => item.textContent === 'forehead')
    expect(document.querySelector('.dock [aria-current="page"]')?.textContent).toBe('play')
    expect(link?.getAttribute('aria-current')).toBe('page')
    expect(deckNames()).toEqual(['Animals', 'Food & Drink', 'Actions'])
    expect(document.querySelector('canvas.guess-preview__canvas')).not.toBeNull()
    expect(document.body.textContent).toContain('3 decks, 128 words, 60 s a round, held with its pins on the right')
  })

  it('is played with the gyro alone: tilting picks a deck, with no board button', async () => {
    await mount()
    const labels = [...document.querySelectorAll('.guess-preview__buttons button')].map((item) => item.textContent)
    expect(labels).toEqual(['Hold to forehead', 'Tip down: got it', 'Tip up: pass', 'Tilt left', 'Tilt right'])
    expect(button('Tilt right').disabled).toBe(false) // three decks to pick from
    expect(button('Tip down: got it').disabled).toBe(true) // not playing yet
    expect(document.body.textContent).toContain('tilt it left or right like a steering wheel to pick a deck')
    expect(document.body.textContent).not.toMatch(/board.s button|screen.s button|press the/i)
  })

  it('adds your own deck, keeps it, and sends it with the ticked decks', async () => {
    await mount()
    await click(button('Add your own deck'))
    await fill(document.querySelector<HTMLInputElement>('#guess-deck-name')!, 'Our café')
    await fill(document.querySelector<HTMLTextAreaElement>('#guess-deck-words')!, 'Señor Pepe’s\nThe beach ☀️\n\nLost passport, Sunburn')
    expect(document.querySelector('.guess-editor')?.textContent).toContain('4 words in “OUR CAFE”')
    expect(document.querySelector('.guess-editor')?.textContent).toContain('Left out: ☀')
    await click(button('Save deck'))
    expect(deckNames()).toEqual(['Animals', 'Food & Drink', 'Actions', 'Our café'])
    expect(JSON.parse(localStorage.getItem('kybernetics:forehead')!).mine[0]).toMatchObject({ name: 'Our café' })

    // Leave two of the built-in decks off, and make rounds 90 s.
    await click(checkbox('Food & Drink'))
    await click(checkbox('Actions'))
    await click(document.querySelector<HTMLInputElement>('input[type="radio"][value="90"]')!)
    await click(document.querySelector<HTMLInputElement>('input[type="radio"][value="3"]')!)
    expect(document.body.textContent).toContain('2 decks, 48 words, 90 s a round, held with its pins on the left')

    await click(button(FLASH_COPY.sendUsb), 200)
    expect(written).not.toBeNull()
    expect(readMediaHeader(written!)?.kind).toBe('guess')
    const index = parseGuess(written!.subarray(MEDIA_HEADER_BYTES))!
    expect([index.decks, index.seconds, index.turn]).toEqual([2, 90, 3])
    expect([deckName(index, 0), deckName(index, 1)]).toEqual(['ANIMALS', 'OUR CAFE'])
    expect([0, 1, 2, 3].map((k) => deckWord(index, 1, k))).toEqual(["SENOR PEPE'S", 'THE BEACH', 'LOST PASSPORT', 'SUNBURN'])
  })

  it('edits and deletes your own decks, and won’t send with none ticked', async () => {
    localStorage.setItem('kybernetics:forehead', JSON.stringify({ mine: [{ id: 'mine-1', name: 'Pets', words: ['Rex'] }], off: [] }))
    await mount()
    await click(button('Edit'))
    await fill(document.querySelector<HTMLTextAreaElement>('#guess-deck-words')!, 'Rex\nFluffy')
    await click(button('Save deck'))
    expect(document.body.textContent).toContain('2 words, yours')
    await click(button('Delete'))
    expect(deckNames()).toEqual(['Animals', 'Food & Drink', 'Actions'])
    for (const name of ['Animals', 'Food & Drink', 'Actions']) await click(checkbox(name))
    expect(document.body.textContent).toContain('Pick at least one deck to send.')
  })
})
