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
import { resetLinked } from './link/linked.ts'
import { parseNear } from './near/nearCore.ts'

const PORT = { getInfo: () => ({ usbVendorId: 0x1a86 }) } as unknown as SerialPort
const ME = '24:6f:28:00:00:01'
const BAR = '24:6f:28:aa:bb:cc'
const DOOR = '24:6f:28:11:22:33'

type Paired = { mac: string; name: string; line: string }

/** A board plugged in that answers "near ..." as firmware/main/near.c does. */
class FakeNear {
  lines: string[] = []
  name = 'ESPER-0001'
  pairing = false
  oldFirmware = false
  boards: Paired[] = [
    { mac: BAR, name: 'Bar left', line: 'here 21 -31 -30 0 -' },
    { mac: DOOR, name: 'Door', line: 'away - - - 14 -50' },
    { mac: '24:6f:28:55:66:77', name: 'Patio', line: 'far20 2512 -85 -84 0 -' },
  ]
  private readonly out: (line: string) => void

  constructor(out: (line: string) => void) {
    this.out = out
  }

  say(text: string) {
    queueMicrotask(() => this.out(`I (1) near: ${text}\n`))
  }

  async sendLine(text: string) {
    this.lines.push(text)
    if (this.oldFirmware) return
    const [, verb, ...rest] = text.split(' ')
    // The radio's up: the site asks before anything else (hubReady).
    if (text.startsWith('link ')) {
      if (verb === '?') queueMicrotask(() => this.out(`I (1) link: @me ${ME} free devkit-30 1.10.0 - -\n`))
      return
    }
    switch (verb) {
      case '?':
        this.say(`@near-me ${ME} ${this.pairing ? 1 : 0} ${this.name}`)
        for (const board of this.boards) this.say(`@near ${board.mac} ${board.line} ${board.name}`)
        return this.say('@near-list')
      case 'pair':
        this.pairing = rest[0] !== 'stop'
        return this.say(`@pairing ${this.pairing ? 60 : 0}`)
      case 'name':
        this.name = rest.join(' ')
        return this.say(`@near-me ${ME} 0 ${this.name}`)
      case 'forget':
        this.boards = this.boards.filter((board) => board.mac !== rest[0])
        return this.say(`@near-ok ${rest[0]}`)
      case 'calibrate': {
        const board = this.boards.find((item) => item.mac === rest[0])
        if (!board || board.line.startsWith('away')) return this.say(`@near-fail ${rest[0]} unseen`)
        board.line = 'close 100 -31 -30 0 -30'
        return this.say(`@near-ok ${rest[0]}`)
      }
    }
  }

  /** Another board held next to it pairs. */
  pairWith(mac: string, name: string) {
    this.boards.push({ mac, name, line: 'here 18 -29 - 0 -' })
    this.say(`@paired ${mac} ${name}`)
  }
}

let root: Root | null = null
let board: FakeNear
let usbImage: Uint8Array | null
let setup: Partial<FakeNear>

function fakeDriver(): FlashDriver {
  return {
    ...browserDriver,
    hasWebSerial: () => true,
    hubWaitScale: 0.01,
    choosePort: async () => PORT,
    loadFirmware: async (id) => ({
      manifest: { name: 'ESPER player', version: '1.10.0', board: id, mediaOffset: 0x1d0000, builds: [{ chipFamily: 'ESP32', parts: [] }] },
      chipFamily: 'ESP32',
      parts: [{ data: new Uint8Array(4), address: 0x10000 }],
    }),
    writeOverUsb: async (_port, firmware, onProgress) => {
      usbImage = firmware.parts.at(-1)!.data
      onProgress(1)
    },
    openImprov: async (_port, options) => {
      const encoder = new TextEncoder()
      board = new FakeNear((line) => options.onText?.(encoder.encode(line)))
      Object.assign(board, setup)
      return {
        restart: async () => {},
        waitForPlayer: async () => [],
        joinWifi: async () => [],
        close: async () => {},
        sendLine: (text: string) => board.sendLine(text),
        sendBytes: async () => {},
      }
    },
  }
}

beforeEach(() => {
  document.body.innerHTML = ''
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  localStorage.setItem(BOARD_STORAGE_KEY, 'devkit-30')
  resetLinked()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  usbImage = null
  setup = {}
  setFlashDriver(fakeDriver())
  window.history.replaceState(null, '', '/proximity')
})

afterEach(() => {
  if (root) {
    act(() => root?.unmount())
    root = null
  }
  window.history.replaceState(null, '', '/pictures')
  setFlashDriver()
  vi.useRealTimers()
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

function button(name: string, within: ParentNode = document): HTMLButtonElement {
  const found = [...within.querySelectorAll('button')].find((item) => item.textContent?.trim() === name)
  if (!found) throw new Error(`no button "${name}"`)
  return found
}

async function click(element: HTMLElement, ms = 60) {
  await act(async () => {
    element.click()
  })
  await settle(ms)
}

function row(name: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('.near-board')].find((item) => item.querySelector('h3')?.textContent === name)
  if (!found) throw new Error(`no board "${name}"`)
  return found
}

const preview = () => document.querySelector('.near-preview__canvas')?.getAttribute('aria-label')

describe('Proximity page', () => {
  it('is in the navbar, and shows an example screen before a board is connected', async () => {
    await mount()
    const link = [...document.querySelectorAll<HTMLAnchorElement>('.subtabs a')].find((item) => item.textContent === 'proximity')
    expect(document.querySelector('.dock [aria-current="page"]')?.textContent).toBe('link')
    expect(link?.getAttribute('aria-current')).toBe('page')
    expect(preview()).toContain('Bar left, right here')
    expect(document.body.textContent).toContain('An example: connect a board to see its own.')
  })

  it('connects, and lists the paired boards and how near each one is', async () => {
    await mount()
    await click(button('connect over USB'))
    expect(board.lines[0]).toBe('near ?')
    expect(row('Bar left').textContent).toContain('Right here')
    expect(row('Bar left').textContent).toContain('This board hears it at -31 dBm; it hears this one at -30 dBm.')
    expect(row('Door').textContent).toContain('Away: not heard for 14 s')
    expect(row('Patio').textContent).toContain('20 to 30 m away')
    expect(preview()).toBe('The proximity screen: Bar left, right here; Door, away; Patio, 20 to 30 m')
    expect(document.querySelector<HTMLInputElement>('.near-name input')?.value).toBe('ESPER-0001')
    // It keeps asking, without filling the serial output with the answers.
    await settle(2200)
    expect(board.lines.filter((line) => line === 'near ?').length).toBeGreaterThan(1)
    expect(document.querySelector('.serial pre')?.textContent ?? '').not.toContain('@near')
  })

  it('says when the board has firmware from before proximity', async () => {
    setup = { oldFirmware: true }
    await mount()
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    await act(async () => {
      button('connect over USB').click()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    vi.useRealTimers()
    await settle()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('firmware from before proximity')
  })

  it('pairs a board held next to it', async () => {
    await mount()
    await click(button('connect over USB'))
    await click(button('Look for a board'))
    expect(board.lines).toContain('near pair')
    expect(document.querySelector('.near-pairing')?.textContent).toMatch(/Looking for a board… \d+ s left/)
    await act(async () => board.pairWith('24:6f:28:99:88:77', 'Sam'))
    await settle(2200)
    expect(document.querySelector('.near-pairing')?.textContent).toContain('Paired: Sam')
    expect(row('Sam').textContent).toContain('Right here')
    await click(button('Stop looking'))
    expect(board.lines).toContain('near pair stop')
  })

  it('renames the board, calibrates a pair, and forgets one after asking', async () => {
    await mount()
    await click(button('connect over USB'))
    const field = document.querySelector<HTMLInputElement>('.near-name input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Alex')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(button('Save'))
    expect(board.lines).toContain('near name Alex')

    expect(button('Calibrate at 1 m', row('Door')).disabled).toBe(true) // away: nothing to measure
    await click(button('Calibrate at 1 m', row('Bar left')))
    await click(button('Calibrate now'))
    expect(board.lines).toContain(`near calibrate ${BAR}`)
    expect(row('Bar left').textContent).toContain('Calibrated: -30 dBm is 1 m.')
    expect(row('Bar left').textContent).toContain('Close by: about 1 m')

    await click(button('Forget', row('Door')))
    expect(board.lines.some((line) => line.startsWith('near forget'))).toBe(false)
    await click(button('Forget it'))
    expect(board.lines).toContain(`near forget ${DOOR}`)
    expect(document.querySelectorAll('.near-board')).toHaveLength(2)
  })

  it('sends the proximity screen to the board over USB', async () => {
    await mount()
    await click(button(FLASH_COPY.sendUsb), 200)
    const image = usbImage!
    expect(readMediaHeader(image)).toMatchObject({ kind: 'near', length: 8 })
    expect(parseNear(image.subarray(MEDIA_HEADER_BYTES))).toBe(true)
  })
})
