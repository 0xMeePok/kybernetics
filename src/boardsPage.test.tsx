// @vitest-environment happy-dom
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import { BOARD_STORAGE_KEY } from './boards.ts'
import { FLASH_COPY } from './flash/copy.ts'
import { fakeScreenWifi, type FakeScreenWifi } from './flash/fakeScreenWifi.ts'
import { readMediaHeader } from './flash/mediaImage.ts'
import { setScreenWifi } from './flash/screenWifi.ts'
import { MEDIA_HEADER_BYTES } from './flashLayout.ts'
import { forgetScreen, resetLinked, sendTargetNow, setSendTarget, type NetworkScreen } from './link/linked.ts'
import { parseShots } from './shots/shotsCore.ts'

let root: Root | null = null
/** The firmware this site has, for every board. */
let siteVersion: string
/** The SHA-256 of the one-byte player the site serves. */
const PLAYER_SHA256 = '6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d'

/** Three screens on a phone's hotspot: the page connects through the first. */
const HOTSPOT = 'Phone'
const MAIN = 'ESPER-AAAAAA'
const BAR = 'ESPER-BBBBBB'
const DOOR = 'ESPER-CCCCCC'
const MAIN_IP = '172.20.10.3'
const BAR_IP = '172.20.10.4'
const DOOR_IP = '172.20.10.5'

function entry(mac: string, name: string, address: string, version = '1.24.0'): NetworkScreen {
  return { mac, name, address, on: true, rssi: null, board: 'devkit-30', version, kind: null, crc32: null, length: null }
}

/** Screens this browser already knows, as if added on an earlier visit. */
function knownScreens(version = '1.24.0') {
  localStorage.setItem(
    'kybernetics:network-screens',
    JSON.stringify([entry(MAIN, MAIN, MAIN_IP, version), entry(BAR, 'Bar left', BAR_IP, version), entry(DOOR, 'Door', DOOR_IP, version)]),
  )
}

/** The page connected through MAIN on the hotspot; Bar left answers there, Door doesn't. */
function onHotspot(): FakeScreenWifi {
  return fakeScreenWifi(
    { own: MAIN, network: 'joined', networkName: HOTSPOT, address: MAIN_IP },
    { address: `http://${MAIN_IP}/`, others: { [BAR_IP]: { own: BAR, version: '1.24.0', board: 'devkit-30' } } },
  )
}

beforeEach(() => {
  document.body.innerHTML = ''
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  localStorage.setItem(BOARD_STORAGE_KEY, 'devkit-30')
  resetLinked()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  siteVersion = '1.24.0'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('.bin')) return new Response(new Uint8Array([0]))
      const board = url.includes('devkit-38') ? 'devkit-38' : 'devkit-30'
      const part = { path: 'esper_player.bin', offset: 65536, size: 1, sha256: PLAYER_SHA256, signature: 'ab'.repeat(64) }
      return new Response(
        JSON.stringify({ name: 'ESPER player', version: siteVersion, board, mediaOffset: 0x1d0000, builds: [{ chipFamily: 'ESP32', parts: [part] }] }),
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

/** Types into a field as a person would, so React sees it. */
async function type(label: string, value: string) {
  const found = [...document.querySelectorAll('label')].find((item) => item.textContent?.startsWith(label))
  const field = found?.htmlFor ? document.querySelector<HTMLInputElement>(`[id="${found.htmlFor}"]`) : found?.querySelector('input')
  if (!field) throw new Error(`no field "${label}"`)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function rows(): string[] {
  return [...document.querySelectorAll('.boards-child h3')].map((item) => item.textContent ?? '')
}

function row(name: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('.boards-child')].find((item) => item.querySelector('h3')?.textContent === name)
  if (!found) throw new Error(`no screen "${name}"`)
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

  it('has no main screen, radio or update panel: every screen joins one network', async () => {
    await mount('/boards')
    const text = document.body.textContent ?? ''
    expect(text).toContain('Your screens on one network')
    expect(text).not.toContain('main screen')
    expect(text).not.toContain('by radio')
    expect(text).not.toContain('Update your')
    expect(rows()).toEqual([])
  })

  it("adds a screen: joined over its own Wi-Fi, it's told the network and listed at its address there", async () => {
    const screen = fakeScreenWifi({ own: MAIN })
    await mount('/boards')
    await type('Wi-Fi network name', HOTSPOT)
    await type('Wi-Fi password', 'secret123')
    await click(button(`Add ${MAIN}`), 100)
    expect(screen.networks).toEqual([HOTSPOT])
    expect(document.body.textContent).toContain(`${MAIN} joined ${HOTSPOT} at ${MAIN_IP}`)
    expect(rows()).toEqual([MAIN])
    expect(row(MAIN).textContent).toContain(MAIN_IP)
    // The network's name is kept for the next screen; its password isn't.
    expect(localStorage.getItem('kybernetics:shared-network')).toBe(HOTSPOT)
    expect(JSON.stringify(localStorage)).not.toContain('secret123')
  })

  it('refuses a password Wi-Fi wouldn’t take, without telling the screen', async () => {
    const screen = fakeScreenWifi({ own: MAIN })
    await mount('/boards')
    await type('Wi-Fi network name', HOTSPOT)
    await type('Wi-Fi password', 'short')
    await click(button(`Add ${MAIN}`))
    expect(screen.networks).toEqual([])
    expect(document.querySelector('.boards-add [role="alert"]')).toBeTruthy()
  })

  it('asks every screen how it is, through the one this page reaches', async () => {
    knownScreens()
    onHotspot()
    await mount('/boards')
    expect(document.body.textContent).toContain(`Connected through ${MAIN}`)
    await click(button('Check your screens'), 100)
    expect(document.body.textContent).toContain('2 of 3 screens answered.')
    expect(row('Bar left').textContent).toContain('Answering')
    expect(row('Door').textContent).toContain('Not answering last time')
  })

  it('offers to connect to the screens it knows when this page reaches none', async () => {
    knownScreens()
    await mount('/boards')
    expect(button('Connect to your screens')).toBeTruthy()
    expect(rows()).toEqual([MAIN, 'Bar left', 'Door'])
  })

  it('points an out-of-date screen to the Update page, with no update here', async () => {
    siteVersion = '1.25.0'
    knownScreens()
    await mount('/boards')
    expect(row('Bar left').textContent).toContain('1.25.0 is out.')
    await click(button('Update it on the Update page', row('Bar left')))
    expect(window.location.pathname).toBe('/update')
  })

  it('sends to one screen from its row', async () => {
    knownScreens()
    await mount('/boards')
    await click(button('Send to it', row('Door')))
    expect(sendTargetNow()).toEqual([DOOR])
    expect(window.location.pathname).toBe('/pictures')
  })

  it('renames a screen, and removes one after asking: it leaves the network too', async () => {
    knownScreens()
    const screen = onHotspot()
    await mount('/boards')
    await click(button('Rename', row('Bar left')))
    await type('Name for Bar left', 'Bar right')
    await click(button('Save', document.querySelector('.boards-child__rename')!))
    expect(rows()).toEqual([MAIN, 'Bar right', 'Door'])
    await click(button('Remove', row('Bar right')))
    await click(button('Remove it', row('Bar right')))
    expect(screen.peers.get(BAR_IP)?.networks).toEqual([''])
    expect(rows()).toEqual([MAIN, 'Door'])
  })
})

describe('sending to screens on the shared network', () => {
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

  /** Both others answer. */
  function bothAnswer(): FakeScreenWifi {
    return fakeScreenWifi(
      { own: MAIN, network: 'joined', networkName: HOTSPOT, address: MAIN_IP },
      { address: `http://${MAIN_IP}/`, others: { [BAR_IP]: { own: BAR }, [DOOR_IP]: { own: DOOR } } },
    )
  }

  it('offers the other screens, and sends straight to the one picked', async () => {
    knownScreens()
    const screen = bothAnswer()
    await mount('/shots')
    expect(sendTo()).toEqual({ [FLASH_COPY.sendToThis]: true, 'Bar left': false, Door: false })
    await tick('Bar left')
    await tick(FLASH_COPY.sendToThis)
    expect(sendTo()).toEqual({ [FLASH_COPY.sendToThis]: false, 'Bar left': true, Door: false })
    await click(button('Send to Bar left'), 200)
    expect(screen.media).toHaveLength(0)
    const image = screen.peers.get(BAR_IP)!.media[0]!
    expect(readMediaHeader(image)?.length).toBe(image.length - MEDIA_HEADER_BYTES)
    expect(parseShots(image.subarray(MEDIA_HEADER_BYTES))).toBeTruthy()
    expect(document.body.textContent).toContain(FLASH_COPY.doneLinked)
  })

  it('keeps one ticked: the last one can’t be unticked', async () => {
    knownScreens()
    bothAnswer()
    await mount('/shots')
    const self = document.querySelector<HTMLInputElement>('.flash__send-to-item input')!
    expect(self.disabled).toBe(true)
    await tick('Door')
    expect(self.disabled).toBe(false)
  })

  it('sends to several screens in one go', async () => {
    knownScreens()
    setSendTarget([BAR, DOOR])
    const screen = bothAnswer()
    await mount('/shots')
    await click(button('Send to Bar left and Door'), 300)
    expect(screen.peers.get(BAR_IP)?.media).toHaveLength(1)
    expect(screen.peers.get(DOOR_IP)?.media).toHaveLength(1)
    expect(document.body.textContent).toContain(FLASH_COPY.doneLinked)
  })

  it('sends to the others, then to this screen', async () => {
    knownScreens()
    setSendTarget(['self', BAR])
    const screen = bothAnswer()
    await mount('/shots')
    expect(document.body.textContent).toContain(FLASH_COPY.linkedSelfHelper)
    await click(button('Send to this screen and Bar left'), 300)
    expect(screen.peers.get(BAR_IP)?.media).toHaveLength(1)
    expect(screen.media).toHaveLength(1)
    expect(document.body.textContent).toContain(FLASH_COPY.doneBoth)
  })

  it("says which screen didn't answer, and marks it", async () => {
    knownScreens()
    setSendTarget([DOOR])
    onHotspot()
    await mount('/shots')
    await click(button('Send to Door'), 200)
    expect(document.querySelector('[role="alert"]')).toBeTruthy()
    expect(document.body.textContent).not.toContain(FLASH_COPY.doneLinked)
  })

  it('offers no other screens over a screen’s own Wi-Fi', async () => {
    knownScreens()
    fakeScreenWifi({ own: MAIN })
    await mount('/shots')
    expect(document.querySelectorAll('.flash__send-to-item')).toHaveLength(0)
  })

  it("forgets a screen that's gone from the list as a place to send to", async () => {
    knownScreens()
    setSendTarget([DOOR])
    forgetScreen(DOOR)
    bothAnswer()
    await mount('/shots')
    expect(sendTo()).toEqual({ [FLASH_COPY.sendToThis]: true, 'Bar left': false })
  })

  it("on the Shots page, sets another screen's count over the network", async () => {
    knownScreens()
    setSendTarget([BAR])
    const screen = bothAnswer()
    await mount('/shots')
    await click(button('+1'), 80)
    expect(screen.peers.get(BAR_IP)?.lines.some((line) => line.startsWith('shots 1'))).toBe(true)
  })
})
