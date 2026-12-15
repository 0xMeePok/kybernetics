import { useEffect, useState } from 'react'
import type { BoardId } from '../boards.ts'
import type { HubPort } from '../link/hub.ts'
import { olderVersion } from './firmware.ts'

/**
 * Talking to a screen over its own Wi-Fi (firmware/main/wifi_update.h), with no cable.
 *
 * The phone (or computer) joins the screen's Wi-Fi, ESPER-XXXXXX, with the password on the card in
 * the box. This page can't call the screen's plain-http address itself, so it opens the screen's
 * own page (firmware/main/update.html) in a new window or tab, and asks that page to make each
 * call for it, with postMessage. The page stays open while the phone uses the screen.
 *
 * For Boards, screens can also be on one Wi-Fi network together; then the page opens at a screen's
 * address on that network instead, and the same page reaches every other screen there too (`peer`):
 * screens answer each other's pages on a private network (firmware/main/update.html).
 */

/** The screen's address on its own Wi-Fi. */
export const OWN_WIFI_ADDRESS = 'http://192.168.4.1/'

/** The first player with its own Wi-Fi always on. */
export const SCREEN_WIFI_VERSION = '1.24.0'

/** The first player whose screens find each other on a shared network (GET /screens). */
export const FIND_SCREENS_VERSION = '1.27.0'

/** The first player that says how its battery is, on boards that can read it (the T-Display). */
export const BATTERY_VERSION = '1.31.0'

/**
 * A screen on the shared network, as another one heard it (GET /screens). `battery` (percent left)
 * and `charging` (on USB) only from a screen that can read its battery.
 */
export type HeardScreen = { own: string; address: string; board: string; version: string; battery?: number; charging?: boolean }

/** A battery percent as a screen said it, or undefined if it didn't (or it's not a percent). */
export function batteryPercent(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100 ? value : undefined
}

/** What a screen says about itself (GET /info). */
export type ScreenInfo = {
  firmware: string
  version: string
  board: string
  hostname: string
  /** Its own Wi-Fi's name, "ESPER-A1B2C3". */
  own: string
  /** Its own Wi-Fi's password: only to a phone on that Wi-Fi (player 1.25.0 and newer). */
  password?: string
  /** The network it was told to join, for Boards. */
  network: 'none' | 'joining' | 'joined' | 'failed' | 'paused'
  networkName: string
  /** Its address on that network, once joined. */
  address: string
  capacity: number
  /**
   * Percent left, on a board that reads its battery (player 1.31.0 and newer). While charging it's
   * worked out, and missing until the screen has been unplugged once (1.33.0 and newer).
   */
  battery?: number
  /** On USB, charging or charged. */
  charging?: boolean
}

export type ScreenWifiProblem = 'blocked' | 'unreachable' | 'closed' | 'failed' | 'old-firmware' | 'other-board'

export class ScreenWifiError extends Error {
  readonly problem: ScreenWifiProblem
  constructor(problem: ScreenWifiProblem, message?: string) {
    super(message ?? WIFI_MESSAGES[problem])
    this.problem = problem
  }
}

export const WIFI_MESSAGES: Record<ScreenWifiProblem, string> = {
  blocked: 'Your browser blocked the new tab this needs. Allow pop-ups for this site, then try again.',
  unreachable:
    'Your screen didn’t answer. Check your phone is on your screen’s Wi-Fi (ESPER-…), then try again. Your phone may ask whether to stay on a network with no internet: say yes.',
  closed: 'The screen’s tab was closed. Connect again to carry on.',
  failed: 'Your screen didn’t take it. Try again.',
  'old-firmware': `Your screen’s firmware is too old to use over Wi-Fi. Update it once over USB (version ${SCREEN_WIFI_VERSION} or newer).`,
  'other-board': 'That update is for a different board.',
}

const EMPTY_INFO: ScreenInfo = {
  firmware: '',
  version: '',
  board: '',
  hostname: '',
  own: '',
  network: 'none',
  networkName: '',
  address: '',
  capacity: 0,
}

type Reply = { status: number; text: string; logStart: string | null; logNext: string | null }

type FromScreen =
  | ({ source: 'esper'; type: 'ready' } & Partial<ScreenInfo>)
  | ({ source: 'esper'; type: 'reply'; id: number } & Reply)
  | { source: 'esper'; type: 'progress'; id: number; sent: number; total: number }

const WINDOW_NAME = 'esper-screen'
/** Call ids, shared by every connection through one page so their replies never mix. */
let nextId = 1
const BODY_MAX = 4096
const LOG_EVERY_MS = 150
const LOG_MISSES = 6

/**
 * A screen reached over Wi-Fi through its own page, in a window this page opened, or (`target`)
 * another screen on the same network, reached through that page.
 */
export class ScreenWifi {
  readonly address: string
  info: ScreenInfo
  /** "http://172.20.10.4" for another screen through this page; null for the page's own screen. */
  readonly target: string | null
  private readonly popup: Window
  private readonly origin: string
  private readonly peers = new Map<string, ScreenWifi>()
  private readonly waiting = new Map<number, { resolve: (reply: Reply) => void; progress?: (fraction: number) => void }>()
  private readonly lineListeners = new Set<(line: string) => void>()
  private serialChain: Promise<unknown> = Promise.resolve()
  private polling = false
  private partial = ''
  private since = -1
  private misses = 0
  private readonly onMessage = (event: MessageEvent) => {
    if (event.source !== this.popup) return
    const message = event.data as FromScreen | null
    if (!message || message.source !== 'esper') return
    if (message.type === 'reply') {
      const waiter = this.waiting.get(message.id)
      this.waiting.delete(message.id)
      waiter?.resolve(message)
    } else if (message.type === 'progress' && message.total) {
      this.waiting.get(message.id)?.progress?.(message.sent / message.total)
    }
  }

  constructor(popup: Window, origin: string, info: ScreenInfo, address: string, target: string | null = null) {
    this.popup = popup
    this.origin = origin
    this.info = info
    this.address = address
    this.target = target
    window.addEventListener('message', this.onMessage)
  }

  /** Another screen on the same network, at `ip` ("172.20.10.4"), through this one's page (Boards). */
  peer(ip: string): ScreenWifi {
    const target = `http://${ip}`
    let other = this.peers.get(target)
    if (!other) {
      const info: ScreenInfo = { ...EMPTY_INFO, network: 'joined', address: ip }
      other = new ScreenWifi(this.popup, this.origin, info, `${target}/`, target)
      this.peers.set(target, other)
    }
    return other
  }

  /** Asks the screen about itself; false if it didn't answer. */
  async check(): Promise<boolean> {
    const reply = await this.call('GET', '/info').catch(() => null)
    if (!reply || reply.status !== 200) return false
    try {
      this.info = { ...this.info, ...(JSON.parse(reply.text) as Partial<ScreenInfo>) }
    } catch {
      return false
    }
    if (!this.target) changed()
    return true
  }

  get closed(): boolean {
    return this.popup.closed
  }

  /** One call to the screen, made by its page. Status 0: it didn't reach the screen. */
  call(method: 'GET' | 'POST', path: string, body?: Uint8Array | string, type?: string, onProgress?: (fraction: number) => void) {
    if (this.popup.closed) return Promise.reject(new ScreenWifiError('closed'))
    const id = nextId++
    return new Promise<Reply>((resolve) => {
      this.waiting.set(id, { resolve, progress: onProgress })
      let data: ArrayBuffer | string | undefined
      if (body instanceof Uint8Array) data = body.slice().buffer
      else data = body
      this.popup.postMessage(
        { source: 'esper-site', type: 'call', id, method, path, body: data, contentType: type, target: this.target ?? undefined },
        this.origin,
        data instanceof ArrayBuffer ? [data] : [],
      )
    })
  }

  private async post(path: string, body: Uint8Array | string, type: string, onProgress?: (fraction: number) => void) {
    const reply = await this.call('POST', path, body, type, onProgress)
    if (reply.status === 0) throw new ScreenWifiError(this.popup.closed ? 'closed' : 'unreachable')
    let answer: { ok?: boolean; message?: string } = {}
    try {
      answer = JSON.parse(reply.text) as typeof answer
    } catch {
      // Not JSON: the status says enough.
    }
    if (reply.status >= 300 || answer.ok === false) {
      throw new ScreenWifiError(reply.status === 409 && /different board/.test(answer.message ?? '') ? 'other-board' : 'failed', answer.message || undefined)
    }
    return answer
  }

  /** Raw bytes into the screen's command reader, in order, as USB would carry them. */
  private serial(bytes: Uint8Array): Promise<void> {
    const next = this.serialChain.then(async () => {
      for (let at = 0; at < bytes.length; at += BODY_MAX) {
        await this.post('/serial', bytes.subarray(at, at + BODY_MAX), 'application/octet-stream')
      }
    })
    this.serialChain = next.catch(() => {})
    return next
  }

  sendLine(text: string): Promise<void> {
    return this.serial(new TextEncoder().encode(`${text}\n`))
  }

  sendBytes(bytes: Uint8Array): Promise<void> {
    return this.serial(bytes)
  }

  /** Each whole line the screen logs from now on. Returns a function that stops listening. */
  onLine(listener: (line: string) => void): () => void {
    this.lineListeners.add(listener)
    if (!this.polling) void this.poll()
    return () => {
      this.lineListeners.delete(listener)
    }
  }

  private async poll() {
    this.polling = true
    while (this.lineListeners.size && !this.popup.closed) {
      const reply = await this.call('GET', `/log?since=${Math.max(0, this.since)}`).catch(() => null)
      if (!reply || reply.status !== 200) {
        if (++this.misses >= LOG_MISSES) changed()
      } else {
        if (this.misses >= LOG_MISSES) changed() // answering again
        this.misses = 0
        const start = Number(reply.logStart ?? 0)
        const next = Number(reply.logNext ?? 0)
        // The first read is what the screen said before: only what comes after counts.
        if (this.since >= 0) {
          if (start > this.since) this.partial = '' // lines were missed: start clean
          const lines = (this.partial + reply.text).split(/\r?\n/)
          this.partial = lines.pop() ?? ''
          for (const line of lines) if (line) this.lineListeners.forEach((listener) => listener(line))
        }
        this.since = next
      }
      await new Promise((resolve) => setTimeout(resolve, LOG_EVERY_MS))
    }
    this.polling = false
  }

  /** True while the screen answers. */
  get reachable(): boolean {
    return !this.popup.closed && this.misses < LOG_MISSES
  }

  /** Sends a picture, as packMediaImage makes it. */
  async sendMedia(image: Uint8Array, onProgress: (fraction: number) => void): Promise<void> {
    await this.post('/media', image, 'application/octet-stream', onProgress)
    onProgress(1)
  }

  /** Sends signed firmware; the screen checks it and restarts on it. */
  async sendUpdate(player: { board: BoardId; bytes: Uint8Array; signature: string }, onProgress: (fraction: number) => void) {
    if (this.info.board && this.info.board !== player.board) throw new ScreenWifiError('other-board')
    const path = `/update?board=${encodeURIComponent(player.board)}&sig=${player.signature}`
    await this.post(path, player.bytes, 'application/octet-stream', onProgress)
    onProgress(1)
  }

  /** For Boards: the Wi-Fi network the screen joins from now on (an empty name forgets it). */
  async saveNetwork(name: string, password: string): Promise<void> {
    const body = `ssid=${encodeURIComponent(name)}&password=${encodeURIComponent(password)}`
    await this.post('/network', body, 'application/x-www-form-urlencoded')
  }

  /**
   * The screens on the network this one hears, itself first (player 1.27.0 and newer). Null when
   * it can't say: older firmware, or no answer.
   */
  async screens(): Promise<HeardScreen[] | null> {
    const reply = await this.call('GET', '/screens').catch(() => null)
    if (!reply || reply.status !== 200) return null
    try {
      const list = (JSON.parse(reply.text) as { screens?: unknown }).screens
      if (!Array.isArray(list)) return null
      return list
        .filter(
          (item): item is HeardScreen =>
            typeof item?.own === 'string' && typeof item?.address === 'string' && typeof item?.board === 'string' && typeof item?.version === 'string',
        )
        .map(({ own, address, board, version, battery, charging }) => {
          const percent = batteryPercent(battery)
          return percent === undefined ? { own, address, board, version } : { own, address, board, version, battery: percent, charging: charging === true }
        })
    } catch {
      return null
    }
  }

  /** Reads what the screen says about itself again (keeping what it said before if it doesn't answer). */
  async refresh(): Promise<ScreenInfo> {
    await this.check()
    return this.info
  }

  /** The lines and commands, for the Proximity page. */
  port(): HubPort {
    return {
      sendLine: (text) => this.sendLine(text),
      sendBytes: (bytes) => this.sendBytes(bytes),
      onLine: (listener) => this.onLine(listener),
    }
  }

  close() {
    window.removeEventListener('message', this.onMessage)
    this.lineListeners.clear()
    for (const waiter of this.waiting.values()) waiter.resolve({ status: 0, text: '', logStart: null, logNext: null })
    this.waiting.clear()
    for (const other of this.peers.values()) other.close()
    this.peers.clear()
    if (this.target) return // the page belongs to another screen's connection
    try {
      this.popup.postMessage({ source: 'esper-site', type: 'done' }, this.origin)
    } catch {
      // Gone already.
    }
    if (!this.popup.closed) this.popup.close()
  }
}

/** The screen's address from what was typed: "172.20.10.3" or a full http address. */
export function screenWifiAddress(input: string): string | null {
  const text = input.trim()
  if (!text) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`
  try {
    const url = new URL(withScheme)
    if (url.protocol !== 'http:' || !url.hostname) return null
    return `${url.origin}/`
  } catch {
    return null
  }
}

function reach(popup: Window, address: string, timeoutMs: number): Promise<{ origin: string; info: Partial<ScreenInfo> } | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(null), timeoutMs)
    const listen = (event: MessageEvent) => {
      if (event.source !== popup) return
      const data = event.data as FromScreen | null
      if (data?.source === 'esper' && data.type === 'ready') finish({ origin: event.origin, info: data })
    }
    function finish(result: { origin: string; info: Partial<ScreenInfo> } | null) {
      clearTimeout(timer)
      window.removeEventListener('message', listen)
      resolve(result)
    }
    window.addEventListener('message', listen)
    popup.location.href = address
  })
}

/**
 * Opens the screen's page at `address` and waits for it to say hello. Opens a window, so call it
 * straight from a click.
 */
export async function openScreenWifi(address = OWN_WIFI_ADDRESS, timeoutMs = 12000): Promise<ScreenWifi> {
  const popup = window.open('about:blank', WINDOW_NAME)
  if (!popup) throw new ScreenWifiError('blocked')
  try {
    popup.document.title = 'Kybernetics'
    popup.document.body.style.font = '16px system-ui, sans-serif'
    popup.document.body.textContent = 'Finding your screen…'
  } catch {
    // Already showing the screen's page; it gets loaded again next.
  }
  const reached = await reach(popup, address, timeoutMs)
  if (!reached) {
    if (!popup.closed) popup.close()
    throw new ScreenWifiError(popup.closed ? 'closed' : 'unreachable')
  }
  const info = reached.info
  if (typeof info.own !== 'string' || !info.version || olderVersion(info.version, SCREEN_WIFI_VERSION)) {
    popup.close()
    throw new ScreenWifiError('old-firmware')
  }
  window.focus()
  return new ScreenWifi(popup, reached.origin, info as ScreenInfo, address)
}

// ---- The one screen this page is connected to, shared by every page of the site ----

let current: ScreenWifi | null = null
let connecting = false
let lastError: string | null = null
const listeners = new Set<() => void>()
let watch: ReturnType<typeof setInterval> | null = null

function changed() {
  listeners.forEach((listener) => listener())
}

export function currentScreenWifi(): ScreenWifi | null {
  if (current?.closed) {
    current = null
    lastError = WIFI_MESSAGES.closed
  }
  return current
}

/** Connects to the screen at `address` (its own Wi-Fi by default). Call straight from a click. */
export async function connectScreenWifi(address = OWN_WIFI_ADDRESS, timeoutMs?: number): Promise<ScreenWifi | null> {
  if (connecting) return null
  connecting = true
  lastError = null
  current?.close()
  current = null
  changed()
  try {
    current = await openScreenWifi(address, timeoutMs)
    if (!watch) {
      watch = setInterval(() => {
        if (current?.closed) {
          current = null
          lastError = WIFI_MESSAGES.closed
          changed()
        }
      }, 1000)
    }
    return current
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error)
    return null
  } finally {
    connecting = false
    changed()
  }
}

export function disconnectScreenWifi() {
  current?.close()
  current = null
  lastError = null
  changed()
}

/** For tests: puts a connection in place (or none). */
export function setScreenWifi(next: ScreenWifi | null) {
  current = next
  changed()
}

export type ScreenWifiState = { screen: ScreenWifi | null; connecting: boolean; error: string | null }

/** The shared connection, kept up to date. */
export function useScreenWifi(): ScreenWifiState {
  const read = (): ScreenWifiState => ({ screen: currentScreenWifi(), connecting, error: lastError })
  const [state, setState] = useState(read)
  useEffect(() => {
    const update = () => setState(read())
    listeners.add(update)
    update()
    return () => {
      listeners.delete(update)
    }
  }, [])
  return state
}

// ---- Screens on a shared network (Boards) ----

/** True when this page reaches the screen at an address on a shared network, so it reaches the others there too. */
export function onSharedNetwork(screen: ScreenWifi | null): screen is ScreenWifi {
  return Boolean(screen && !screen.target && screen.address !== OWN_WIFI_ADDRESS)
}

/** Connects through the first of these screens ("172.20.10.3") that answers. Call straight from a click. */
export async function connectSharedNetwork(ips: string[]): Promise<ScreenWifi | null> {
  for (const ip of ips) {
    const screen = await connectScreenWifi(`http://${ip}/`, 6000)
    if (screen) return screen
  }
  return null
}

/** Every change to the connection, for stores that follow it. */
export function subscribeScreenWifi(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** A network's name and password as Wi-Fi allows them (as wu_network_ok in wifi_update_core.c). */
export function networkProblem(name: string, password: string): string | null {
  const bytes = new TextEncoder().encode(name).length
  if (!name.trim() || bytes > 32) return 'Type the Wi-Fi network’s name exactly as your phone shows it (up to 32 letters).'
  if (password.length > 0 && (password.length < 8 || password.length > 63)) {
    return 'A Wi-Fi password is 8 to 63 characters. Check it on your phone.'
  }
  return null
}

// ---- A screen's own Wi-Fi, as it says over USB (for the card in the box) ----

export type OwnWifi = { name: string; password: string }

/** Reads "wifi: @own ESPER-A1B2C3 482177305512", which a screen only says over USB. */
export function parseOwnWifi(line: string): OwnWifi | null {
  const match = line.match(/\bwifi: @own (ESPER-[0-9A-F]{6}) (\d{8,63})\s*$/)
  return match ? { name: match[1]!, password: match[2]! } : null
}
