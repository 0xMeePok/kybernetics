import type { BoardId } from '../boards.ts'
import { flashLayout, partition } from '../flashLayout.ts'
import { checkLayout, FIRMWARE_BASE, olderVersion, parseManifest } from './firmware.ts'
import { SCREEN_WIFI_VERSION } from './screenWifi.ts'

/**
 * Updating a screen's firmware over its own Wi-Fi, with no cable (firmware/main/wifi_update.h):
 * the update is downloaded first, while there's still internet (the screen's own Wi-Fi has none),
 * then sent through the connection in screenWifi.ts. The screen takes it only when it's signed
 * with the Kybernetics update key, and not older than what it runs.
 */

/** The first player that takes updates over Wi-Fi. */
export const WIFI_UPDATE_VERSION = SCREEN_WIFI_VERSION

/** True when a screen with this player can take updates over Wi-Fi; unknown counts as yes. */
export function takesWifiUpdates(version: string | null | undefined): boolean {
  return !version || !olderVersion(version, WIFI_UPDATE_VERSION)
}

/** A screen's own Wi-Fi's name, from its MAC ("AA:BB:CC:A1:B2:C3" -> "ESPER-A1B2C3"), as wifi_update.c names it. */
export function ownWifiName(mac: string): string | null {
  const bytes = mac.split(':')
  if (bytes.length !== 6 || bytes.some((byte) => !/^[0-9a-f]{2}$/i.test(byte))) return null
  return `ESPER-${bytes.slice(3).join('').toUpperCase()}`
}

export type Player = { board: BoardId; version: string; bytes: Uint8Array; signature: string }

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Downloads just the player for `board` (about 850 KB) and its signature, checked against its manifest. */
export async function loadPlayer(board: BoardId, fetcher: typeof fetch = fetch): Promise<Player> {
  const base = `${FIRMWARE_BASE}${board}/`
  const response = await fetcher(`${base}manifest.json`, { cache: 'no-cache' })
  if (!response.ok) throw new Error('The update could not be downloaded. Check you’re online, then try again.')
  const manifest = parseManifest(await response.json(), board)
  checkLayout(manifest)
  const app = partition(flashLayout(), 'ota_0').offset
  const part = manifest.builds[0]!.parts.find((item) => item.offset === app)
  if (!part) throw new Error('The update has no player in it.')
  if (!part.signature || !/^[0-9a-f]{128}$/.test(part.signature)) throw new Error('This update isn’t signed, so your screen would refuse it.')
  const file = await fetcher(`${base}${part.path}`, { cache: 'no-cache' })
  if (!file.ok) throw new Error('The update could not be downloaded. Check you’re online, then try again.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes.length !== part.size || (await sha256(bytes)) !== part.sha256) {
    throw new Error('The download was damaged. Try again.')
  }
  return { board, version: manifest.version, bytes, signature: part.signature }
}
