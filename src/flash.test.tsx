// @vitest-environment happy-dom
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import { BOARD_STORAGE_KEY } from './boards.ts'
import { FLASH_COPY } from './flash/copy.ts'
import { parseClock } from './clock/clockCore.ts'
import { resetExampleTurn } from './exampleTurn.ts'
import { CLOCK_TYPE, readMediaHeader } from './flash/mediaImage.ts'
import { browserDriver, setFlashDriver, type FlashDriver } from './flash/useFlash.ts'
import { UsbError } from './flash/usb.ts'
import { fakeScreenWifi } from './flash/fakeScreenWifi.ts'
import { setScreenWifi } from './flash/screenWifi.ts'
import { pageLoaded } from './pageLoaded.ts'

class FakeImage {
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  naturalWidth = 400
  naturalHeight = 600
  #src = ''
  set src(value: string) {
    this.#src = value
    queueMicrotask(() => this.onload?.())
  }
  get src() {
    return this.#src
  }
}

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9])
const PORT = { getInfo: () => ({ usbVendorId: 0x10c4 }) } as unknown as SerialPort

let root: Root | null = null
let calls: Record<string, unknown[][]>

type Fakes = {
  usb?: boolean
  port?: SerialPort | null
  write?: FlashDriver['writeOverUsb']
  /** What the fake screen prints once its port is opened, as a real one would. */
  boardOutput?: (sent: { crc32: number; length: number } | null) => string
}

/** The last picture handed to the fake flasher, read back from its header. */
let lastSent: { crc32: number; length: number } | null = null

function fakeDriver(fakes: Fakes = {}): FlashDriver {
  const record = (name: string, ...args: unknown[]) => {
    calls[name] = [...(calls[name] ?? []), args]
  }
  return {
    ...browserDriver,
    hasWebSerial: () => fakes.usb ?? true,
    choosePort: async () => {
      record('choosePort')
      return fakes.port === undefined ? PORT : fakes.port
    },
    loadFirmware: async (board) => {
      record('loadFirmware', board)
      return {
        manifest: { name: 'ESPER player', version: '1.1.0', board, mediaOffset: 0x1d0000, builds: [{ chipFamily: 'ESP32', parts: [] }] },
        chipFamily: 'ESP32',
        parts: [
          { data: new Uint8Array(10), address: 0x1000 },
          { data: new Uint8Array(3), address: 0x8000 },
          { data: new Uint8Array(20), address: 0x10000 },
        ],
      }
    },
    prepareDeviceAsset: async (source, screen, budget) => {
      record('prepare', source, screen, budget)
      return { kind: 'jpeg', bytes: JPEG, strength: 'light' }
    },
    writeOverUsb:
      fakes.write ??
      (async (port, firmware, onProgress, onLog) => {
        record('write', port, firmware.parts)
        const header = readMediaHeader(firmware.parts.at(-1)!.data)
        lastSent = header && { crc32: header.crc32, length: header.length }
        onLog?.('Chip is ESP32-D0WD-V3 (revision v3.1)\n')
        onProgress(0.5)
        await new Promise((resolve) => setTimeout(resolve, 5))
        onProgress(1)
      }),
    openUsb: async (port, options) => {
      record('openUsb', port, options.restart)
      if (fakes.boardOutput) options.onText?.(new TextEncoder().encode(fakes.boardOutput(lastSent)))
      return {
        restart: async () => record('restart'),
        close: async () => record('closeUsb'),
        sendLine: async (text: string) => record('sendLine', text),
      }
    },
  }
}

beforeEach(() => {
  document.body.innerHTML = ''
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  resetExampleTurn()
  localStorage.setItem(BOARD_STORAGE_KEY, 'devkit-30')
  calls = {}
  lastSent = null
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('Image', FakeImage)
})

afterEach(() => {
  if (root) {
    act(() => root?.unmount())
    root = null
  }
  setScreenWifi(null)
  setFlashDriver()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  window.history.replaceState(null, '', '/pictures')
})

async function settle(ms = 40) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

/** Mounts the site on a page: Pictures by default, or the Screens page for the examples. */
async function mount(path: '/pictures' | '/screens' = '/pictures') {
  window.history.replaceState(null, '', path)
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root?.render(<App />))
  await pageLoaded()
  await settle()
  return container
}

async function upload(container: HTMLElement) {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [new File([new Uint8Array(500)], 'cat.png', { type: 'image/png' })],
  })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  await settle(60)
}

async function click(element: Element | null | undefined) {
  if (!element) throw new Error('missing element')
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
}

function button(label: string) {
  return [...document.querySelectorAll('button')].find((element) => element.textContent === label)
}

const usbButton = () => button(FLASH_COPY.sendUsb)
const wifiButton = () => button(FLASH_COPY.sendWifi)

function flashText() {
  return document.querySelector('section.flash')?.textContent ?? ''
}

/** Connects the page to a fake screen over its own Wi-Fi, as a phone that joined it would. */
async function connectOverWifi() {
  let fake: ReturnType<typeof fakeScreenWifi> | undefined
  await act(async () => {
    fake = fakeScreenWifi()
  })
  return fake!
}

describe('put it on my screen (ASH-19)', () => {
  it('waits for something to send', async () => {
    setFlashDriver(fakeDriver())
    await mount()
    expect(usbButton()?.getAttribute('aria-disabled')).toBe('true')
    expect(wifiButton()?.getAttribute('aria-disabled')).toBe('true')
    expect(flashText()).toContain(FLASH_COPY.nothing)
    await click(usbButton())
    expect(calls.choosePort).toBeUndefined()
  })

  it('sends the clock for the screen to draw, then tells it the time when it asks', async () => {
    setFlashDriver(
      fakeDriver({
        boardOutput: () => ['I (480) media: Clock, 16 bytes, CRC 0x01020304 OK', 'I (520) clock: needs the time: connect over USB', ''].join('\r\n'),
      }),
    )
    const container = await mount('/screens')
    const clock = [...container.querySelectorAll('[role="radio"]')].find((row) => row.textContent?.includes('Digital clock'))
    await click(clock)
    await settle()
    expect(usbButton()?.getAttribute('aria-disabled')).toBeNull()
    await click(usbButton())
    await settle(60)
    // Sent as it is (the screen draws the clock), with this computer's time zone.
    const [source] = calls.prepare![0]! as [{ kind: string; type: string; blob: Blob }]
    expect(source).toMatchObject({ kind: 'ready', type: CLOCK_TYPE })
    expect(parseClock(new Uint8Array(await source.blob.arrayBuffer()))?.offsetMin).toBe(-new Date().getTimezoneOffset())
    // The screen asked for the time: it gets this computer's, once.
    expect(calls.sendLine).toHaveLength(1)
    expect(String(calls.sendLine![0]![0])).toMatch(new RegExp(`^time \\d{13} ${-new Date().getTimezoneOffset()}$`))
  })

  it('lays the clock on its side when the screen stands that way, and says so when it sends it', async () => {
    setFlashDriver(fakeDriver())
    const container = await mount('/screens')
    const clock = [...container.querySelectorAll('[role="radio"]')].find((row) => row.textContent?.includes('Digital clock'))
    await click(clock)
    const canvas = () => container.querySelector<HTMLCanvasElement>('.example-canvas')!
    expect([canvas().width, canvas().height]).toEqual([170, 320])
    await click(container.querySelector('input[type="radio"][value="270"]'))
    // The preview turns to read as the screen will: wider than tall.
    expect([canvas().width, canvas().height]).toEqual([320, 170])
    expect(container.querySelector('.board-caption')?.textContent).toBe('Your screen on its side (320 × 170)')
    expect(localStorage.getItem('kybernetics:example-turn')).toBe('3')
    await click(usbButton())
    await settle(60)
    const [source] = calls.prepare![0]! as [{ blob: Blob }]
    expect(parseClock(new Uint8Array(await source.blob.arrayBuffer()))?.turn).toBe(3)
    expect(clock?.textContent).toContain('On the screen')
    // Upright again: the sideways clock that was sent isn't what would go now.
    await click(container.querySelector('input[type="radio"][value="0"]'))
    expect(clock?.textContent).not.toContain('On the screen')
  })

  it('installs over USB: the firmware, then the picture at the media partition, and shows every line the screen prints', async () => {
    setFlashDriver(
      fakeDriver({
        boardOutput: () => ['I (412) esper: ESPER player 1.6.1 on a 170x320 screen', 'I (561) esper: backlight on: showing the picture', ''].join('\r\n'),
      }),
    )
    const container = await mount()
    await upload(container)
    expect(usbButton()?.getAttribute('aria-disabled')).toBeNull()
    // Wi-Fi needs the screen's own Wi-Fi joined first.
    expect(wifiButton()?.getAttribute('aria-disabled')).toBe('true')
    expect(document.querySelector('.screen-wifi')?.textContent).toContain('ESPER-')
    expect(flashText()).toContain(FLASH_COPY.connectFirst)
    expect(flashText()).toContain(FLASH_COPY.helperUsb)

    await click(usbButton())
    await settle(60)
    expect(calls.choosePort).toHaveLength(1)

    // The upload fits, so it is made for the screen with its crop (none here).
    const [source, screen] = calls.prepare![0]!
    expect(source).toMatchObject({ kind: 'convert', animated: false, crop: null })
    expect(screen).toMatchObject({ width: 170, height: 320 })

    // Bootloader, partition table, player, then the picture at the media partition (after both player slots).
    const [, parts] = calls.write![0]! as [SerialPort, Array<{ data: Uint8Array; address: number }>]
    expect(parts.map((part) => part.address)).toEqual([0x1000, 0x8000, 0x10000, 0x1d0000])
    expect(readMediaHeader(parts[3]!.data)).toMatchObject({ kind: 'jpeg', screen: { width: 170, height: 320 }, length: JPEG.length })

    expect(calls.openUsb).toHaveLength(1)
    expect(flashText()).toContain(FLASH_COPY.done)
    expect(flashText()).toContain(FLASH_COPY.doneUsbOnly)
    expect(document.querySelector('.serial__log')?.textContent).toContain('ESPER player 1.6.1')
  })

  it('sends over the screen’s own Wi-Fi once connected, with no cable or device list', async () => {
    setFlashDriver(fakeDriver())
    const container = await mount()
    await upload(container)
    const fake = await connectOverWifi()
    expect(document.querySelector('.screen-wifi')?.textContent).toContain('Connected to ESPER-AABBCC')
    expect(flashText()).toContain(FLASH_COPY.helperWifi)
    await click(wifiButton())
    await settle(60)
    expect(fake.media).toHaveLength(1)
    expect(readMediaHeader(fake.media[0]!)).toMatchObject({ kind: 'jpeg', length: JPEG.length })
    expect(calls.choosePort).toBeUndefined()
    expect(calls.write).toBeUndefined()
    expect(flashText()).toContain(FLASH_COPY.done)

    // The ✕ clears it.
    await click(document.querySelector(`.flash__status button[aria-label="${FLASH_COPY.dismiss}"]`))
    expect(flashText()).not.toContain(FLASH_COPY.done)
  })

  it('clears "Done" when another item is picked', async () => {
    setFlashDriver(fakeDriver())
    const container = await mount('/screens')
    await connectOverWifi()
    const row = (title: string) => [...container.querySelectorAll('[role="radio"]')].find((node) => node.textContent?.includes(title))
    await click(row('Digital clock'))
    await settle()
    await click(wifiButton())
    await settle()
    expect(flashText()).toContain(FLASH_COPY.done)

    await click(row('Callout'))
    await settle()
    expect(flashText()).not.toContain(FLASH_COPY.done)
  })

  it('says plainly what went wrong over USB, and goes quiet if the device list is closed', async () => {
    // The person looks at the list, then closes it.
    const closed = fakeDriver({ port: null })
    const later = Date.now() + 1000
    vi.spyOn(Date, 'now').mockImplementation(() => later)
    setFlashDriver({
      ...closed,
      choosePort: async () => {
        const port = await closed.choosePort()
        vi.mocked(Date.now).mockImplementation(() => later + 1000)
        return port
      },
    })
    const container = await mount()
    await upload(container)
    await click(usbButton())
    await settle()
    vi.mocked(Date.now).mockRestore()
    expect(calls.prepare).toBeUndefined()
    expect(document.querySelector('[role="alert"]')).toBeNull()

    setFlashDriver(
      fakeDriver({
        write: async () => {
          throw new UsbError('busy')
        },
      }),
    )
    await click(usbButton())
    await settle()
    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/Another app is using/)
  })

  it('works without USB in browsers that have none (phones): join its Wi-Fi, then send', async () => {
    setFlashDriver(fakeDriver({ usb: false }))
    const container = await mount()
    await upload(container)
    expect(usbButton()?.getAttribute('aria-disabled')).toBe('true')
    expect(wifiButton()?.getAttribute('aria-disabled')).toBe('true')
    expect(flashText()).toContain(FLASH_COPY.connectFirst)
    expect(container.querySelector('.flash__usb')).toBeNull()

    await connectOverWifi()
    expect(wifiButton()?.getAttribute('aria-disabled')).toBeNull()
    expect(usbButton()?.getAttribute('aria-disabled')).toBe('true')
  })

  it('starts on the 30-pin board, lets another be picked, and installs the firmware built for it', async () => {
    localStorage.removeItem(BOARD_STORAGE_KEY)
    setFlashDriver(fakeDriver())
    const container = await mount()
    await upload(container)
    expect(container.querySelector<HTMLInputElement>('input[name="esper-board"][value="devkit-30"]')?.checked).toBe(true)
    expect(usbButton()?.getAttribute('aria-disabled')).toBeNull()

    const thirtyEight = container.querySelector('input[name="esper-board"][value="devkit-38"]')
    await click(thirtyEight)
    expect(localStorage.getItem(BOARD_STORAGE_KEY)).toBe('devkit-38')
    await click(usbButton())
    await settle(60)
    expect(calls.loadFirmware).toEqual([['devkit-38']])
  })

  it('offers the ESP32-C3 Super Mini and installs its own firmware', async () => {
    setFlashDriver(fakeDriver())
    const container = await mount()
    await upload(container)
    const c3 = container.querySelector('input[name="esper-board"][value="c3-mini"]')
    expect(c3?.closest('label')?.textContent).toContain('ESP32-C3 Super Mini')
    await click(c3)
    expect(localStorage.getItem(BOARD_STORAGE_KEY)).toBe('c3-mini')
    await click(usbButton())
    await settle(60)
    expect(calls.loadFirmware).toEqual([['c3-mini']])
  })

  it("says so when the browser can't show the list of USB devices", async () => {
    // As in the Claude app's built-in browser: the list "closes" the moment it's asked for.
    setFlashDriver({ ...fakeDriver(), choosePort: async () => null })
    const container = await mount()
    await upload(container)
    await click(usbButton())
    await settle()
    expect(flashText()).toContain("this browser didn't show the list of USB devices")
  })

  it("shows the screen's serial output and what it says about the picture", async () => {
    setFlashDriver(
      fakeDriver({
        boardOutput: (sent) =>
          [
            'rst:0x1 (POWERON_RESET),boot:0x13 (SPI_FAST_FLASH_BOOT)',
            '\x1b[0;32mI (412) esper: ESPER player 1.1.0 on a 170x320 screen\x1b[0m',
            'I (413) esper: board devkit-30: 1.9-inch ST7789 on an ESP32 DevKit 30-pin, BLK GPIO 17, button GPIO 16',
            `I (520) media: JPEG, ${sent!.length} bytes, CRC 0x${sent!.crc32.toString(16).padStart(8, '0')} OK`,
            'I (560) media: drew JPEG 170x320 at (0,0)',
            'I (561) esper: backlight on: showing the picture',
            '',
          ].join('\r\n'),
      }),
    )
    const container = await mount()
    await upload(container)
    await click(usbButton())
    await settle(60)
    expect(calls.openUsb![0]![1]).toBe(true) // restarted, so the whole boot log is read

    const log = document.querySelector('.serial__log')?.textContent ?? ''
    expect(log).toContain('[esptool] Chip is ESP32-D0WD-V3')
    expect(log).toContain('rst:0x1 (POWERON_RESET)')
    expect(log).toContain('I (412) esper: ESPER player 1.1.0 on a 170x320 screen')
    expect(log).not.toContain('\x1b')

    const checks = [...document.querySelectorAll('.serial__check')].map((item) => [item.className, item.textContent])
    expect(checks.every(([className]) => className!.includes('--ok'))).toBe(true)
    expect(checks.map(([, text]) => text).join(' ')).toContain('Picture matches what this site sent')
  })

  it('flags firmware built for the other board', async () => {
    setFlashDriver(
      fakeDriver({
        boardOutput: () =>
          'I (413) esper: board devkit-38: 1.9-inch ST7789 on an ESP32 DevKit 38-pin, BLK GPIO 32, button GPIO 33\r\n',
      }),
    )
    const container = await mount()
    await upload(container)
    await click(usbButton())
    await settle(60)
    const bad = document.querySelector('.serial__check--bad')?.textContent
    expect(bad).toContain('Built for devkit-38, not devkit-30')
  })

  it('marks an upload "Selected" until it is flashed, then "On the screen" while the board agrees', async () => {
    let report = (sent: { crc32: number; length: number } | null) =>
      `I (520) media: JPEG, ${sent!.length} bytes, CRC 0x${sent!.crc32.toString(16).padStart(8, '0')} OK\r\n`
    setFlashDriver(fakeDriver({ boardOutput: (sent) => report(sent) }))
    const container = await mount()
    await upload(container)
    await settle(60)
    const tile = () => container.querySelector('.upload-tile')?.getAttribute('aria-label')
    expect(tile()).toBe('cat.png, picture, Selected')
    expect(container.querySelector('.upload-scrim--selected')?.textContent).toBe('Selected')

    await click(usbButton())
    await settle(60)
    expect(tile()).toBe('cat.png, picture, On the screen')
    expect(container.querySelector('.upload-scrim--selected')).toBeNull()

    // The board now reports a picture this browser didn't send: nothing is marked.
    report = () => 'I (520) media: JPEG, 99 bytes, CRC 0xdeadbeef OK\r\n'
    await click(usbButton())
    await settle(60)
    expect(tile()).toBe('cat.png, picture, Selected')
    expect(container.textContent).not.toContain('On the screen')
  })
})
