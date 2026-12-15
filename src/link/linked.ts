import { useSyncExternalStore } from 'react'
import { batteryPercent, currentScreenWifi, subscribeScreenWifi, type HeardScreen, type ScreenInfo } from '../flash/screenWifi.ts'

/**
 * Boards: screens that joined one Wi-Fi network together (a phone's hotspot or home Wi-Fi), and
 * where each one is on it. A phone on that network reaches every one of them straight from this
 * site, through one screen's page (screenWifi.ts). Kept so every page can offer them as places to
 * send to.
 *
 * Each screen's `mac` is its own Wi-Fi's name ("ESPER-A1B2C3"), the same on every network.
 */
export type NetworkScreen = {
  /** Its own Wi-Fi's name. */
  mac: string
  name: string
  /** Answered the last time it was asked. */
  on: boolean
  rssi: number | null
  board: string | null
  version: string | null
  /** What it shows: the media kind, CRC and size, after a send from here. */
  kind: number | null
  crc32: number | null
  length: number | null
  /** Its address on the shared network ("172.20.10.4"), as it said last. */
  address: string
  /**
   * Percent left and on USB, as it said last: only boards that read their battery (the T-Display).
   * While charging the percent is the screen's estimate, and may be missing.
   */
  battery?: number | null
  charging?: boolean | null
}

/** The screens a send can go to besides the one connected now. */
export type Linked = { children: NetworkScreen[] }

/**
 * Where sends go: the screen connected now ('self') and screens on the shared network (their own
 * Wi-Fi's names). Never empty.
 */
export type SendTarget = readonly string[]

export const SELF = 'self'
const ONLY_SELF: SendTarget = [SELF]

const SCREENS_KEY = 'kybernetics:network-screens'
const TARGET_KEY = 'kybernetics:send-to'
const EMPTY: Linked = { children: [] }

function readScreens(): NetworkScreen[] {
  try {
    const raw = JSON.parse(localStorage.getItem(SCREENS_KEY) ?? '[]') as unknown
    if (!Array.isArray(raw)) return []
    return raw.filter(
      (item): item is NetworkScreen =>
        typeof item?.mac === 'string' && typeof item?.address === 'string' && typeof item?.name === 'string',
    )
  } catch {
    return []
  }
}

function readTarget(): SendTarget {
  try {
    const raw = localStorage.getItem(TARGET_KEY)
    if (!raw?.startsWith('[')) return ONLY_SELF
    const list = (JSON.parse(raw) as unknown[]).filter((item): item is string => typeof item === 'string')
    return list.length ? list : ONLY_SELF
  } catch {
    return ONLY_SELF
  }
}

let screens: NetworkScreen[] | null = null
let target: SendTarget | null = null
let snapshot: Linked | null = null
let snapshotOf: { screens: NetworkScreen[]; own: string | null } | null = null
const listeners = new Set<() => void>()

function notify() {
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Every screen on the shared network, the one connected now included, in the order they were added. */
export function networkScreensNow(): NetworkScreen[] {
  screens ??= readScreens()
  return screens
}

/** The screens a send can go to besides the one connected now. */
export function linkedNow(): Linked {
  const all = networkScreensNow()
  const own = currentScreenWifi()?.info.own || null
  if (!snapshot || snapshotOf?.screens !== all || snapshotOf.own !== own) {
    snapshot = { children: all.filter((screen) => screen.mac !== own) }
    snapshotOf = { screens: all, own }
  }
  return snapshot
}

function save(next: NetworkScreen[]) {
  screens = next
  try {
    localStorage.setItem(SCREENS_KEY, JSON.stringify(next))
  } catch {
    // Storage off: the list lasts until the page reloads.
  }
  // A screen that was forgotten can't be sent to.
  const current = sendTargetNow()
  const kept = current.filter((item) => item === SELF || next.some((screen) => screen.mac === item))
  if (kept.length !== current.length) setSendTarget(kept)
  else notify()
}

/** A screen that said it's on the shared network: added, or its details brought up to date. */
export function rememberScreen(info: ScreenInfo, on = true) {
  if (info.network !== 'joined' || !info.address || !info.own) return
  const all = networkScreensNow()
  const old = all.find((screen) => screen.mac === info.own)
  const battery = batteryPercent(info.battery) ?? null
  const entry: NetworkScreen = {
    mac: info.own,
    name: old?.name ?? info.own,
    address: info.address,
    on,
    rssi: null,
    board: info.board || old?.board || null,
    version: info.version || old?.version || null,
    kind: old?.kind ?? null,
    crc32: old?.crc32 ?? null,
    length: old?.length ?? null,
    battery,
    // Charging, a screen may not know its percent yet (player 1.33.0 and newer): then charging alone.
    charging: typeof info.charging === 'boolean' ? info.charging : battery === null ? null : false,
  }
  if (old && (Object.keys(entry) as (keyof NetworkScreen)[]).every((key) => entry[key] === old[key])) return
  save(old ? all.map((screen) => (screen.mac === entry.mac ? entry : screen)) : [...all, entry])
}

/**
 * Screens another screen heard on the network (GET /screens): each one added, or its address
 * brought up to date. Those not on the network yet (no address) are left out.
 */
export function rememberHeardScreens(heard: HeardScreen[]) {
  for (const item of heard) {
    if (!/^ESPER-[0-9A-F]{6}$/.test(item.own) || !item.address) continue
    const { own, address, board, version, battery, charging } = item
    rememberScreen({ own, address, board, version, battery, charging, network: 'joined' } as ScreenInfo, true)
  }
}

/** After a send or a check: what the site now knows about one screen. */
export function updateLinkedBoard(mac: string, patch: Partial<NetworkScreen>) {
  const all = networkScreensNow()
  if (!all.some((screen) => screen.mac === mac)) return
  save(all.map((screen) => (screen.mac === mac ? { ...screen, ...patch } : screen)))
}

/** Takes a screen off the list (it may still be on the network). */
export function forgetScreen(mac: string) {
  save(networkScreensNow().filter((screen) => screen.mac !== mac))
}

// The screen this page connects to says where it is: remember it, and follow which one that is.
subscribeScreenWifi(() => {
  const screen = currentScreenWifi()
  if (screen) rememberScreen(screen.info)
  notify()
})

export function useLinked(): Linked {
  return useSyncExternalStore(subscribe, linkedNow, () => EMPTY)
}

export function useNetworkScreens(): NetworkScreen[] {
  return useSyncExternalStore(subscribe, networkScreensNow, () => [])
}

export function sendTargetNow(): SendTarget {
  target ??= readTarget()
  return target
}

export function setSendTarget(next: SendTarget) {
  target = next.length ? [...new Set(next)] : ONLY_SELF
  try {
    localStorage.setItem(TARGET_KEY, JSON.stringify(target))
  } catch {
    // Storage off: the choice lasts until the page reloads.
  }
  notify()
}

/** Ticks or unticks one place to send to (SELF or a screen). The last one stays ticked. */
export function toggleSendTarget(item: string) {
  const current = sendTargetNow()
  if (!current.includes(item)) setSendTarget([...current, item])
  else if (current.length > 1) setSendTarget(current.filter((other) => other !== item))
}

export function useSendTarget(): SendTarget {
  return useSyncExternalStore(subscribe, sendTargetNow, () => ONLY_SELF)
}

/** For tests: forget everything. */
export function resetLinked() {
  screens = null
  target = null
  snapshot = null
  try {
    localStorage.removeItem(SCREENS_KEY)
    localStorage.removeItem(TARGET_KEY)
  } catch {
    // Nothing kept.
  }
  notify()
}

/** The other screens a send to `to` goes to (in the order they were added), or null for none. */
export function targetBoards(to: SendTarget, state: Linked): NetworkScreen[] | null {
  const boards = state.children.filter((child) => to.includes(child.mac))
  return boards.length ? boards : null
}

/** Whether a send to `to` goes to the screen connected now too. */
export function targetsSelf(to: SendTarget, state: Linked): boolean {
  return to.includes(SELF) || targetBoards(to, state) === null
}

/** How the site names a send's destination: "this screen", "Bar left and Door", "4 screens". */
export function targetName(to: SendTarget, state: Linked): string {
  const names = [...(targetsSelf(to, state) ? ['this screen'] : []), ...(targetBoards(to, state) ?? []).map((child) => child.name)]
  if (names.length > 2) return `${names.length} screens`
  return names.join(' and ')
}
