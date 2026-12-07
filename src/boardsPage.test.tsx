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
import { BAR, DOOR, FakeHub, HUB } from './link/fakeHub.ts'
import { resetLinked, setLinked, setSendTarget } from './link/linked.ts'
import { parseShots } from './shots/shotsCore.ts'
import { MEDIA_HEADER_BYTES } from './flashLayout.ts'
import { fakeScreenWifi } from './flash/fakeScreenWifi.ts'
import { setScreenWifi } from './flash/screenWifi.ts'

const PORT = { getInfo: () => ({ usbVendorId: 0x1a86 }) } as unknown as SerialPort

let root: Root | null = null
let hub: FakeHub
let opened: number
let usbWritten: boolean
let choosePorts: number
let restarts: number
/** Every time the page opened the board, in order. */
let hubs: FakeHub[]

/** The board plugged in over USB, as a hub: its lines come back as its serial output. */
function fakeDriver(): FlashDriver {
  return {
    ...browserDriver,
    hasWebSerial: () => true,
    hubWaitScale: 0.01,
    loadFirmware: async (board) => ({
      manifest: { name: 'ESPER player', version: '1.9.0', board, mediaOffset: 0x1d0000, builds: [] } as unknown as Awaited<
        ReturnType<FlashDriver['loadFirmware']>
      >['manifest'],
      chipFamily: 'ESP32',
      parts: [],
    }),
    choosePort: async () => {
      choosePorts++
      return PORT
    },
    writeOverUsb: async () => {
      usbWritten = true
    },
    openImprov: async (_port, options) => {
      opened++
      const encoder = new TextEncoder()
      hub = new FakeHub((line) => options.onText?.(encoder.encode(`${line}\n`)))
      hubs.push(hub)
      Object.assign(hub, hubSetup)
      return {
        restart: async () => {
          // A restart brings its radio up.
          restarts++
          hub.radioOff = false
        },
        waitForPlayer: async () => [],
        joinWifi: async () => [],
        close: async () => {},
        sendLine: (text: string) => hub.sendLine(text),
        sendBytes: (bytes: Uint8Array) => hub.sendBytes(bytes),
      }
    },
  }
}

/** Set before the page opens the link: how the pretend hub starts out. */
let hubSetup: Partial<FakeHub>
/** The firmware this site has, for every board. */
let siteVersion: string
/** The player in that firmware: one byte, and its SHA-256. */
const PLAYER = new Uint8Array([0])
const PLAYER_SHA256 = '6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d'
const SIGNATURE = 'ab'.repeat(64)

beforeEach(() => {
  document.body.innerHTML = ''
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  localStorage.setItem(BOARD_STORAGE_KEY, 'devkit-30')
  resetLinked()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  opened = 0
  usbWritten = false
  choosePorts = 0
  restarts = 0
  hubs = []
  hubSetup = {}
  siteVersion = '1.9.0'
  setFlashDriver(fakeDriver())
  // The site's firmware is `siteVersion` for both boards.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('.bin')) return new Response(PLAYER)
      const board = url.includes('devkit-38') ? 'devkit-38' : 'devkit-30'
      return new Response(
        JSON.stringify({ name: 'ESPER player', version: siteVersion, board, mediaOffset: 0x1d0000, builds: [{ chipFamily: 'ESP32', parts: [{ path: 'esper_player.bin', offset: 65536, size: 1, sha256: PLAYER_SHA256, signature: SIGNATURE }] }] }),
      )
    }),
  )
})

afterEach(() => {
  setScreenWifi(null)
  if (root) {
    act(() => root?.unmount())
    root = null
  }
  window.history.replaceState(null, '', '/pictures')
  setFlashDriver()
  vi.unstubAllGlobals()
})

async function settle(ms = 40) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

async function mount(path: string) {
  window.history.replaceState(null, '', path)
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
  const found = [...document.querySelectorAll<HTMLElement>('.boards-child')].find((item) => item.querySelector('h3')?.textContent === name)
  if (!found) throw new Error(`no board "${name}"`)
  return found
}

describe('Boards page', () => {
  it('is in the navbar', async () => {
    await mount('/boards')
    const link = [...document.querySelectorAll<HTMLAnchorElement>('.subtabs a')].find((item) => item.textContent === 'boards')
    expect(document.querySelector('.dock [aria-current="page"]')?.textContent).toBe('link')
    expect(link?.getAttribute('href')).toBe('/boards')
    expect(link?.getAttribute('aria-current')).toBe('page')
  })

  it('connects to the board plugged in and lists the boards it runs', async () => {
    await mount('/boards')
    expect(document.querySelectorAll('.boards-child')).toHaveLength(0)
    await click(button('connect over USB'))
    expect(opened).toBe(1)
    // Once to see it's up, once to list what it knows, then it asks each board how it is.
    expect(hub.lines.slice(0, 3)).toEqual(['link ?', 'link ?', 'link ping'])
    const bar = row('Bar left')
    expect(bar.textContent).toContain('Strong signal (-41 dBm)')
    expect(bar.textContent).toContain('A picture')
    expect(bar.textContent).toContain('30-pin USB-C DevKit')
    const door = row('Door')
    expect(door.textContent).toContain('Not answering')
    expect(document.querySelector('.boards-hub')?.textContent).toContain('Connected over USB')
  })

  it('says when the board plugged in has firmware from before linking', async () => {
    hubSetup = { oldFirmware: true }
    await mount('/boards')
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    await act(async () => {
      button('connect over USB').click()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    vi.useRealTimers()
    await settle()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('firmware from before linking')
  })

  it('renames a board and removes one after asking', async () => {
    await mount('/boards')
    await click(button('connect over USB'))
    await click(button('Rename', row('Bar left')))
    const field = document.querySelector<HTMLInputElement>('.boards-child__rename input')!
    expect(field.value).toBe('Bar left')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Bar right')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(button('Save'))
    expect(hub.lines).toContain(`link name ${BAR} Bar right`)
    expect(row('Bar right')).toBeTruthy()

    await click(button('Remove', row('Door')))
    expect(hub.lines.some((line) => line.startsWith('link forget'))).toBe(false)
    await click(button('Remove it', row('Door')))
    expect(hub.lines).toContain(`link forget ${DOOR}`)
    expect(document.querySelectorAll('.boards-child')).toHaveLength(1)
  })

  it('looks for boards and lists each one that joins', async () => {
    await mount('/boards')
    await click(button('connect over USB'))
    await click(button('Look for boards'))
    expect(hub.lines).toContain('link add')
    expect(document.querySelector('.boards-add__looking')?.textContent).toMatch(/Looking for boards… \d+ s left/)
    await act(async () => hub.addBoard('24:6f:28:99:88:77', 'ESPER-8877'))
    await settle(80)
    expect(document.querySelector('.boards-add__looking')?.textContent).toContain('Added: ESPER-8877')
    expect(row('ESPER-8877')).toBeTruthy()
    await click(button('Stop looking'))
    expect(hub.lines).toContain('link add stop')
    expect(document.querySelector('.boards-add__looking')).toBeNull()
  })

  it('updates a board from before Wi-Fi updates by radio, from the fallback at the end: the hub copies its own firmware', async () => {
    hubSetup = { children: [{ mac: BAR, name: 'Bar left', board: 'devkit-30', on: true, version: '1.8.1' }] }
    await mount('/boards')
    await click(button('connect over USB'))
    const bar = row('Bar left')
    expect(bar.textContent).toContain('1.8.1 (1.9.0 available)')
    // Too old for Wi-Fi: the row says how, and offers no Wi-Fi button.
    expect(bar.textContent).toContain('from before Wi-Fi updates')
    expect([...bar.querySelectorAll('button')].some((item) => item.textContent?.includes('Wi-Fi'))).toBe(false)
    // The radio link is only in the fallback, last on the page.
    const fallback = document.querySelector<HTMLDetailsElement>('details.update-fallback')!
    expect(fallback.querySelector('summary')!.textContent).toContain('Fallback method: update by radio link')
    expect(document.querySelector('main')!.lastElementChild).toBe(fallback)
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      await act(async () => {
        button('Update by radio', fallback).click()
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7000)
      })
    } finally {
      vi.useRealTimers()
    }
    await settle()
    expect(hub.lines).toContain(`link update ${BAR}`)
    expect(row('Bar left').textContent).not.toContain('available')
  })

  it('updates a board over its own Wi-Fi: download, join it, send, with its Wi-Fi name in the guide', async () => {
    siteVersion = '1.25.0'
    hubSetup = { version: '1.25.0', children: [{ mac: BAR, name: 'Bar left', board: 'devkit-30', on: true, version: '1.24.0' }] }
    await mount('/boards')
    await click(button('connect over USB'))
    expect(row('Bar left').textContent).toContain('1.24.0 (1.25.0 available)')
    await click(button('Update to 1.25.0 over Wi-Fi', row('Bar left')))
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.querySelector('h2')!.textContent).toBe('Get the update')
    // The board isn't asked: it said which it is. No update mode, no buttons on the screen.
    expect(dialog.querySelector('select')).toBeNull()
    await click(button('Download the update', dialog))
    expect(dialog.textContent).toContain('Update 1.25.0 is ready on this device.')
    await click(button('Next', dialog))
    expect(dialog.querySelector('h2')!.textContent).toBe('Join Bar left’s Wi-Fi')
    expect(dialog.textContent).toContain('ESPER-AABBCC')
    expect(dialog.textContent).not.toMatch(/BOOT|update mode/i)
    expect(button('Next', dialog).disabled).toBe(true)
    // The phone joins it and connects (the popup, stood in for here).
    let fake: ReturnType<typeof fakeScreenWifi> | undefined
    await act(async () => {
      fake = fakeScreenWifi({ own: 'ESPER-AABBCC', version: '1.24.0' })
    })
    expect(dialog.textContent).toContain('Connected to ESPER-AABBCC')
    await click(button('Next', dialog))
    await click(button('Send update', dialog))
    expect(fake!.updates).toHaveLength(1)
    expect(fake!.updates[0]!.signature).toBe(SIGNATURE)
    expect(fake!.updates[0]!.board).toBe('devkit-30')
    expect(dialog.textContent).toContain('Updated to 1.25.0')
    // No radio here: it's all in the fallback.
    expect(dialog.textContent).not.toContain('radio')
  })

  it('runs the boards over the main screen’s own Wi-Fi, with no cable', async () => {
    await mount('/boards')
    const fake = await act(async () => fakeScreenWifi({ own: 'ESPER-AABBCC' }))
    // The hub's lines go over Wi-Fi instead of USB.
    fake.screen.port = () => hub
    await click(button('Show its boards'))
    expect(row('Bar left').textContent).toContain('Strong signal (-41 dBm)')
    expect(document.querySelector('.boards-hub')?.textContent).toContain('Connected over its Wi-Fi (ESPER-AABBCC)')
    expect(opened).toBe(0)
  })

  it('makes a board that belongs to another hub leave it', async () => {
    hubSetup = { role: 'child' }
    await mount('/boards')
    await click(button('connect over USB'))
    expect(document.body.textContent).toContain('This board takes what Bar hub sends it')
    await click(button('Leave Bar hub'))
    expect(hub.lines).toContain('link leave')
    expect(document.body.textContent).toContain('Boards it runs')
  })
})

describe('sending to a linked board', () => {
  const linked = {
    me: { mac: HUB, role: 'hub' as const, board: 'devkit-30', version: '1.9.0', hubMac: null, hubName: null },
    children: [
      { mac: BAR, name: 'Bar left', on: true, rssi: -41, board: 'devkit-30', version: '1.9.0', kind: 1, crc32: 1, length: 1 },
      { mac: DOOR, name: 'Door', on: true, rssi: -60, board: 'devkit-38', version: '1.9.0', kind: 1, crc32: 1, length: 1 },
    ],
  }

  /** The Send to checkboxes, by name: whether each is ticked. */
  function sendTo(): Record<string, boolean> {
    return Object.fromEntries(
      [...document.querySelectorAll<HTMLLabelElement>('.flash__send-to-item')].map((item) => [
        item.querySelector('span')!.textContent,
        item.querySelector('input')!.checked,
      ]),
    )
  }

  async function tick(name: string) {
    const item = [...document.querySelectorAll<HTMLLabelElement>('.flash__send-to-item')].find(
      (label) => label.querySelector('span')?.textContent === name,
    )!
    await click(item.querySelector('input')!)
  }

  it('offers the linked boards, and sends the picture through the board plugged in', async () => {
    setLinked(linked)
    hubSetup = { children: [{ mac: BAR, name: 'Bar left', board: 'devkit-30', on: true, version: '1.9.0' }] }
    await mount('/shots')
    expect(sendTo()).toEqual({ [FLASH_COPY.sendToThis]: true, 'Bar left': false, Door: false })
    await tick('Bar left')
    await tick(FLASH_COPY.sendToThis)
    expect(sendTo()).toEqual({ [FLASH_COPY.sendToThis]: false, 'Bar left': true, Door: false })
    await click(button('Send to Bar left'), 200)
    expect(usbWritten).toBe(false)
    const image = hub.received.get(BAR)!
    expect(readMediaHeader(image)?.length).toBe(image.length - MEDIA_HEADER_BYTES)
    expect(parseShots(image.subarray(MEDIA_HEADER_BYTES))).toBeTruthy()
    expect(document.body.textContent).toContain(FLASH_COPY.doneLinked)
  })

  it('keeps one ticked: the last one can’t be unticked', async () => {
    setLinked(linked)
    await mount('/shots')
    const self = document.querySelector<HTMLInputElement>('.flash__send-to-item input')!
    expect(self.disabled).toBe(true)
    await tick('Door')
    expect(self.disabled).toBe(false)
  })

  it('sends to several linked boards in one go', async () => {
    setLinked(linked)
    setSendTarget([BAR, DOOR])
    hubSetup = {
      children: [
        { mac: BAR, name: 'Bar left', board: 'devkit-30', on: true, version: '1.9.0' },
        { mac: DOOR, name: 'Door', board: 'devkit-38', on: true, version: '1.9.0' },
      ],
    }
    await mount('/shots')
    await click(button('Send to Bar left and Door'), 300)
    expect([...hub.received.keys()].sort()).toEqual([BAR, DOOR].sort())
    expect(usbWritten).toBe(false)
    expect(document.body.textContent).toContain(FLASH_COPY.doneLinked)
  })

  it('sends to linked boards by radio, then to this board over USB, picking the port once', async () => {
    setLinked(linked)
    setSendTarget(['self', BAR])
    hubSetup = { children: [{ mac: BAR, name: 'Bar left', board: 'devkit-30', on: true, version: '1.9.0' }] }
    await mount('/shots')
    expect(document.body.textContent).toContain(FLASH_COPY.linkedSelfHelper)
    await click(button('Send to this board and Bar left'), 300)
    // By radio while the player ran, then installed over USB and restarted into the player again.
    expect(hubs[0]!.received.has(BAR)).toBe(true)
    expect(usbWritten).toBe(true)
    expect(hubs).toHaveLength(2)
    expect(choosePorts).toBe(1)
    expect(document.body.textContent).toContain(FLASH_COPY.doneBoth)
  })

  it('waits for the board plugged in to start, and restarts it when its radio is off', async () => {
    setLinked(linked)
    setSendTarget([BAR])
    hubSetup = { radioOff: true, children: [{ mac: BAR, name: 'Bar left', board: 'devkit-30', on: true, version: '1.9.0' }] }
    await mount('/shots')
    await click(button('Send to Bar left'), 400)
    expect(restarts).toBe(1)
    expect(hub.received.has(BAR)).toBe(true)
    expect(document.body.textContent).toContain(FLASH_COPY.doneLinked)
  })

  it('sends this board over USB as before when only "This board" is ticked', async () => {
    setLinked(linked)
    await mount('/shots')
    expect(button(FLASH_COPY.sendUsb)).toBeTruthy()
    expect(document.body.textContent).not.toContain('Send to Bar left')
  })

  it("forgets a board that's gone from the list as a place to send to", async () => {
    setLinked(linked)
    setSendTarget([DOOR])
    setLinked({ ...linked, children: linked.children.slice(0, 1) })
    await mount('/shots')
    expect(sendTo()).toEqual({ [FLASH_COPY.sendToThis]: true, 'Bar left': false })
  })

  it("on the Shots page, sets a linked board's count by radio and follows its tips", async () => {
    setLinked(linked)
    setSendTarget([BAR])
    hubSetup = { children: [{ mac: BAR, name: 'Bar left', board: 'devkit-30', on: true, version: '1.9.0' }] }
    await mount('/shots')
    // Open the USB link to the hub (as watching its serial output does).
    await click(button(FLASH_COPY.serialWatch))
    await click(button('+1'), 80)
    expect(hub.lines).toContain(`link cmd ${BAR} shots 1`)
    // The board plugged in counts for itself: that isn't this board's count.
    await act(async () => hub.print('I (1) shots: count 9 (tilt)'))
    await settle()
    expect(document.querySelector('.shots-count__number')?.textContent).toBe('1')
    await act(async () => hub.say(`@note ${BAR} shots: count 7 (tilt)`))
    await settle()
    expect(document.querySelector('.shots-count__number')?.textContent).toBe('7')
  })
})
