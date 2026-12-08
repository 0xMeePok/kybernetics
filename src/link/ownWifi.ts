import { useSyncExternalStore } from 'react'
import { currentScreenWifi, subscribeScreenWifi, type OwnWifi } from '../flash/screenWifi.ts'

/**
 * Each screen's own Wi-Fi, its name and password, as this browser learnt them: from the screen
 * over its own Wi-Fi or over USB, or typed from the card in the box. Kept so the Boards page can
 * show them, with a QR code, to join a screen again.
 */
const KEY = 'kybernetics:own-wifi'
const EMPTY: OwnWifi[] = []

/** A screen's own Wi-Fi name, "ESPER-A1B2C3" (as wifi_update.c makes it). */
export const OWN_NAME = /^ESPER-[0-9A-F]{6}$/

/** "esper-a1b2c3 " as typed: the name, or null when it isn't one. */
export function ownName(input: string): string | null {
  const name = input.trim().toUpperCase()
  return OWN_NAME.test(name) ? name : null
}

/** A Wi-Fi password a screen could have: 8 to 63 characters. */
export function ownPasswordOk(password: string): boolean {
  return password.length >= 8 && password.length <= 63
}

function read(): OwnWifi[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown
    if (!Array.isArray(raw)) return EMPTY
    return raw.filter(
      (item): item is OwnWifi => typeof item?.name === 'string' && OWN_NAME.test(item.name) && typeof item?.password === 'string',
    )
  } catch {
    return EMPTY
  }
}

let all: OwnWifi[] | null = null
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function ownWifisNow(): OwnWifi[] {
  all ??= read()
  return all
}

function save(next: OwnWifi[]) {
  all = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Storage off: kept until the page reloads.
  }
  listeners.forEach((listener) => listener())
}

/** Keeps a screen's own Wi-Fi, or brings its password up to date. */
export function rememberOwnWifi(wifi: OwnWifi) {
  if (!OWN_NAME.test(wifi.name) || !ownPasswordOk(wifi.password)) return
  const now = ownWifisNow()
  const old = now.find((item) => item.name === wifi.name)
  if (old?.password === wifi.password) return
  save(old ? now.map((item) => (item.name === wifi.name ? { name: wifi.name, password: wifi.password } : item)) : [...now, { ...wifi }])
}

export function forgetOwnWifi(name: string) {
  save(ownWifisNow().filter((item) => item.name !== name))
}

export function useOwnWifis(): OwnWifi[] {
  return useSyncExternalStore(subscribe, ownWifisNow, () => EMPTY)
}

/** For tests: forget them all. */
export function resetOwnWifis() {
  all = null
  try {
    localStorage.removeItem(KEY)
  } catch {
    // Nothing kept.
  }
  listeners.forEach((listener) => listener())
}

/** The text a phone's camera joins a Wi-Fi with (as wu_wifi_qr_text in wifi_update_core.c). */
export function wifiQrText({ name, password }: OwnWifi): string {
  const escape = (text: string) => text.replace(/[\\;,:"]/g, (char) => `\\${char}`)
  return `WIFI:T:WPA;S:${escape(name)};P:${escape(password)};;`
}

// A screen connected over its own Wi-Fi says its password: keep it.
subscribeScreenWifi(() => {
  const info = currentScreenWifi()?.info
  if (info?.own && info.password) rememberOwnWifi({ name: info.own, password: info.password })
})
