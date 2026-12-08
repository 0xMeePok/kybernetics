import type { BoardId } from '../boards.ts'
import { setScreenWifi, type HeardScreen, type ScreenInfo, type ScreenWifi } from './screenWifi.ts'

/** What a stand-in screen on Wi-Fi was sent, for tests. */
export type FakeScreenWifi = {
  screen: ScreenWifi
  media: Uint8Array[]
  updates: { board: BoardId; signature: string; bytes: Uint8Array }[]
  lines: string[]
  /** A line the screen logs, to whoever listens. */
  say: (line: string) => void
  /** The networks it was told to join, in order ('' to leave). */
  networks: string[]
  /** What the other screens on its network were sent, by address. */
  peers: Map<string, FakePeer>
}

/** Another screen on the shared network, reached through the fake one. */
export type FakePeer = { media: Uint8Array[]; lines: string[]; networks: string[] }

type Options = {
  /** Where the page reaches it: its own Wi-Fi unless given ("http://172.20.10.3/"). */
  address?: string
  /** The other screens on its network that answer, by address, and what they say about themselves. */
  others?: Record<string, Partial<ScreenInfo>>
  /** Where it ends up when told to join a network. */
  joinsAt?: string
  /** The screens it hears on the network, itself included (GET /screens); none: older firmware. */
  heard?: HeardScreen[]
}

/** Connects the site to a stand-in screen over its own Wi-Fi (no popup), for tests. */
export function fakeScreenWifi(info: Partial<ScreenInfo> = {}, options: Options = {}): FakeScreenWifi {
  const listeners = new Set<(line: string) => void>()
  const fake: Omit<FakeScreenWifi, 'screen'> = {
    media: [],
    updates: [],
    lines: [],
    say: (line) => listeners.forEach((listener) => listener(line)),
    networks: [],
    peers: new Map(),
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
  const others = options.others ?? {}
  const peer = (ip: string) => {
    let sent = fake.peers.get(ip)
    if (!sent) {
      sent = { media: [], lines: [], networks: [] }
      fake.peers.set(ip, sent)
    }
    const record = sent
    const answers = () => ip in others
    const unreachable = () => Object.assign(new Error('unreachable'), { problem: 'unreachable' })
    return {
      address: `http://${ip}/`,
      target: `http://${ip}`,
      info: { ...screen.info, own: '', hostname: '', version: '', board: '', network: 'joined', address: ip, ...others[ip] },
      reachable: true,
      closed: false,
      check: async () => answers(),
      sendMedia: async (image: Uint8Array, onProgress: (fraction: number) => void) => {
        if (!answers()) throw unreachable()
        record.media.push(image)
        onProgress(1)
      },
      sendLine: async (text: string) => {
        if (!answers()) throw unreachable()
        record.lines.push(text)
      },
      saveNetwork: async (name: string) => {
        if (!answers()) throw unreachable()
        record.networks.push(name)
      },
      close: () => {},
    }
  }
  const screen = {
    address: options.address ?? 'http://192.168.4.1/',
    target: null,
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
    saveNetwork: async (name: string) => {
      fake.networks.push(name)
      screen.info = name
        ? { ...screen.info, network: 'joined', networkName: name, address: options.joinsAt ?? '172.20.10.3' }
        : { ...screen.info, network: 'none', networkName: '', address: '' }
    },
    refresh: async () => screen.info,
    screens: async () => options.heard ?? null,
    check: async () => true,
    peer: (ip: string) => peer(ip.replace(/^http:\/\/|\/$/g, '')),
    close: () => {
      screen.closed = true
    },
  }
  setScreenWifi(screen as unknown as ScreenWifi)
  return { ...fake, screen: screen as unknown as ScreenWifi }
}
