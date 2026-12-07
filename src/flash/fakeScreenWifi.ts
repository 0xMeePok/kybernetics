import type { BoardId } from '../boards.ts'
import { setScreenWifi, type ScreenInfo, type ScreenWifi } from './screenWifi.ts'

/** What a stand-in screen on Wi-Fi was sent, for tests. */
export type FakeScreenWifi = {
  screen: ScreenWifi
  media: Uint8Array[]
  updates: { board: BoardId; signature: string; bytes: Uint8Array }[]
  lines: string[]
  /** A line the screen logs, to whoever listens. */
  say: (line: string) => void
}

/** Connects the site to a stand-in screen over its own Wi-Fi (no popup), for tests. */
export function fakeScreenWifi(info: Partial<ScreenInfo> = {}): FakeScreenWifi {
  const listeners = new Set<(line: string) => void>()
  const fake: Omit<FakeScreenWifi, 'screen'> = {
    media: [],
    updates: [],
    lines: [],
    say: (line) => listeners.forEach((listener) => listener(line)),
  }
  const onLine = (listener: (line: string) => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
  const sendLine = async (text: string) => {
    fake.lines.push(text)
  }
  const screen = {
    address: 'http://192.168.4.1/',
    info: {
      firmware: 'ESPER player',
      version: '1.24.0',
      board: 'devkit-30',
      hostname: 'esper-aabbcc',
      own: 'ESPER-AABBCC',
      network: 'none',
      networkName: '',
      address: '',
      capacity: 2_000_000,
      ...info,
    },
    closed: false,
    reachable: true,
    onLine,
    sendLine,
    sendBytes: async () => {},
    port: () => ({ sendLine, sendBytes: async () => {}, onLine }),
    sendMedia: async (image: Uint8Array, onProgress: (fraction: number) => void) => {
      fake.media.push(image)
      onProgress(1)
    },
    sendUpdate: async (player: { board: BoardId; bytes: Uint8Array; signature: string }, onProgress: (fraction: number) => void) => {
      fake.updates.push(player)
      onProgress(1)
    },
    saveNetwork: async () => {},
    refresh: async () => screen.info,
    close: () => {
      screen.closed = true
    },
  }
  setScreenWifi(screen as unknown as ScreenWifi)
  return { ...fake, screen: screen as unknown as ScreenWifi }
}
