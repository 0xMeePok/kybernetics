// @vitest-environment happy-dom
/**
 * Updating a screen over USB through the player running on it (usbUpdate.ts and
 * firmware/main/usb_update_core.c): the frames, what the screen says, the choice between that and
 * esptool-js, and the whole send against a stand-in for the screen's side of the protocol. The
 * screen's own C framing is compiled and fed the website's frames where there is a C compiler.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 as zlibCrc32 } from 'node:zlib'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { BOARD_STORAGE_KEY, type BoardId } from '../boards.ts'
import UpdatePanel from '../components/update/UpdatePanel.tsx'
import {
  askPlayer,
  CHUNK_MAX,
  frame,
  readAnswer,
  sendUpdate,
  updateOverUsbLink,
  usbUpdateWay,
  UsbUpdateError,
  USB_UPDATE_VERSION,
  type ByteLink,
  type UsbUpdateTimes,
} from './usbUpdate.ts'
import { setFlashDriver, useFlash, type FlashDriver } from './useFlash.ts'
import type { Player } from './wifiUpdate.ts'

const FAST: UsbUpdateTimes = { readyMs: 300, ackMs: 80, doneMs: 300, tries: 3 }
const SIGNATURE = 'ab'.repeat(64)

function bytes(n: number, seed = 7): Uint8Array {
  const out = new Uint8Array(n)
  for (let i = 0; i < n; i++) out[i] = (i * 31 + seed) & 0xff
  return out
}

function player(board: BoardId = 'devkit-30', size = 10000, version = USB_UPDATE_VERSION): Player {
  return { board, version, bytes: bytes(size), signature: SIGNATURE }
}

type ScreenOptions = {
  version?: string
  board?: string
  /** Answers "version?" (players from USB_UPDATE_VERSION on). */
  answers?: boolean
  /** Refuses the update line with this. */
  refuse?: string
  /** Refuses it once it has all arrived, with this. */
  refuseAtEnd?: string
  /** Damages these frames (by seq) the first time each comes. */
  damage?: number[]
  /** Writes these frames but loses their ack the first time. */
  loseAck?: number[]
  /** Never answers frames at all. */
  deaf?: boolean
}

/**
 * The screen's side, as usb_update.c does it, with its own reading of the frames (not usbUpdate.ts's):
 * answers "version?", takes "update BOARD SIZE SIG", then frames one at a time.
 */
class FakeScreen {
  readonly written: number[] = []
  readonly lines: string[] = []
  frames = 0
  private readonly listeners = new Set<(line: string) => void>()
  private readonly options: ScreenOptions
  private total = 0
  private expected = 0
  private receiving = false
  private readonly damaged = new Set<number>()
  private readonly lost = new Set<number>()

  constructor(options: ScreenOptions = {}) {
    this.options = { version: USB_UPDATE_VERSION, board: 'devkit-30', answers: true, ...options }
  }

  say(line: string) {
    // As the screen's log comes through, a little later.
    setTimeout(() => this.listeners.forEach((listener) => listener(line)), 1)
  }

  link(): ByteLink {
    return {
      sendLine: async (text) => this.line(text),
      sendBytes: async (data) => this.bytes(data),
      onLine: (listener) => {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
      },
    }
  }

  private line(text: string) {
    this.lines.push(text)
    if (text === 'version?') {
      if (this.options.answers) this.say(`I (1200) update: @version ${this.options.version} ${this.options.board}`)
      return
    }
    const match = text.match(/^update (\S+) (\d+) ([0-9a-f]{128})$/)
    if (!match) return
    if (this.options.refuse) {
      this.say(`W (1300) wifi: @failed ${this.options.refuse}`)
      return
    }
    if (match[1] !== this.options.board) {
      this.say(`W (1300) wifi: @failed other-board ${match[1]}`)
      return
    }
    this.total = Number(match[2])
    this.receiving = true
    this.say(`I (1300) update: @ready ${CHUNK_MAX}`)
  }

  private bytes(data: Uint8Array) {
    if (!this.receiving || this.options.deaf) return
    this.frames++
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const seq = view.getUint16(1, true)
    const len = view.getUint16(3, true)
    let crcOk = data[0] === 0xa5 && data.length === 5 + len + 4 && view.getUint32(5 + len, true) === zlibCrc32(data.subarray(1, 5 + len))
    if (this.options.damage?.includes(seq) && !this.damaged.has(seq)) {
      this.damaged.add(seq)
      crcOk = false
    }
    if (!crcOk) {
      this.say(`W (2000) update: @nak ${this.expected}`)
      return
    }
    if (seq === this.expected) {
      this.written.push(...data.subarray(5, 5 + len))
      this.expected++
      if (this.options.loseAck?.includes(seq) && !this.lost.has(seq)) this.lost.add(seq)
      else this.say(`I (2000) update: @ack ${seq}`)
    } else if (seq === this.expected - 1) {
      this.say(`I (2000) update: @ack ${seq}`)
    } else {
      this.say(`W (2000) update: @nak ${this.expected}`)
    }
    if (this.written.length >= this.total) {
      this.receiving = false
      if (this.options.refuseAtEnd) this.say(`W (9000) wifi: @failed ${this.options.refuseAtEnd}`)
      else this.say(`I (9000) wifi: @updated ${this.options.version === '1.28.0' ? '1.29.0' : this.options.version}`)
    }
  }
}

describe('frames', () => {
  it('lays a frame out as the screen reads it: magic, seq, length, data, CRC-32', () => {
    const data = new Uint8Array([1, 2, 3])
    const out = frame(0x0102, data)
    expect([...out.subarray(0, 8)]).toEqual([0xa5, 0x02, 0x01, 0x03, 0x00, 1, 2, 3])
    const crc = new DataView(out.buffer).getUint32(8, true)
    expect(crc).toBe(zlibCrc32(out.subarray(1, 8)))
    expect(out.length).toBe(12)
  })

  it('numbers frames past 65535 round again, and holds 1 to 4096 bytes', () => {
    expect([...frame(65536 + 3, new Uint8Array([9])).subarray(1, 3)]).toEqual([3, 0])
    expect(frame(0, bytes(CHUNK_MAX)).length).toBe(CHUNK_MAX + 9)
    expect(() => frame(0, new Uint8Array(0))).toThrow(RangeError)
    expect(() => frame(0, bytes(CHUNK_MAX + 1))).toThrow(RangeError)
  })
})

describe('what the screen says', () => {
  it('reads its answers from its log lines', () => {
    expect(readAnswer('I (1200) update: @version 1.29.0 devkit-30')).toEqual({ kind: 'version', version: '1.29.0', board: 'devkit-30' })
    expect(readAnswer('I (1300) update: @ready 4096')).toEqual({ kind: 'ready', chunk: 4096 })
    expect(readAnswer('I (2000) update: @ack 12')).toEqual({ kind: 'ack', seq: 12 })
    expect(readAnswer('W (2000) update: @nak 3')).toEqual({ kind: 'nak', seq: 3 })
    expect(readAnswer('I (9000) wifi: @updated 1.29.0')).toEqual({ kind: 'updated', version: '1.29.0' })
    expect(readAnswer('W (9000) wifi: @failed other-board devkit-38')).toEqual({ kind: 'failed', why: 'other-board' })
    expect(readAnswer('I (310) esper: ESPER player 1.28.0 on a 170x320 screen')).toEqual({ kind: 'started', version: '1.28.0' })
  })

  it('passes over everything else', () => {
    expect(readAnswer('I (9000) wifi: @progress 40')).toBeNull()
    expect(readAnswer('I (9000) wifi: @network joined 172.20.10.4')).toBeNull()
    expect(readAnswer('I (300) media: JPEG, 23456 bytes, CRC 0x1a2b3c4d OK')).toBeNull()
    expect(readAnswer('I (2000) update: @ack')).toBeNull()
    expect(readAnswer('I (1200) update: @version 1.29.0')).toBeNull()
  })
})

describe('which way an update over USB goes', () => {
  it('goes through the player when it said it takes updates and which board it is', () => {
    expect(usbUpdateWay({ version: '1.29.0', board: 'devkit-30' }, true)).toBe('player')
    expect(usbUpdateWay({ version: '1.31.2', board: 'c3-mini' }, true)).toBe('player')
  })

  it('uses esptool-js for an older player, a silent or blank board, or a link that sends text only', () => {
    expect(usbUpdateWay(null, true)).toBe('esptool')
    expect(usbUpdateWay({ version: '1.28.0', board: null }, true)).toBe('esptool')
    expect(usbUpdateWay({ version: '1.28.0', board: 'devkit-30' }, true)).toBe('esptool')
    expect(usbUpdateWay({ version: '1.29.0', board: null }, true)).toBe('esptool')
    expect(usbUpdateWay({ version: '1.29.0', board: 'devkit-30' }, false)).toBe('esptool')
  })

  it('asks the running player for its version', async () => {
    const screen = new FakeScreen()
    expect(await askPlayer(screen.link(), 500)).toEqual({ version: USB_UPDATE_VERSION, board: 'devkit-30' })
    expect(screen.lines).toEqual(['version?'])
  })

  it('gives up on a player that says nothing, asking again meanwhile', async () => {
    const screen = new FakeScreen({ answers: false })
    const asked = Date.now()
    expect(await askPlayer(screen.link(), 300)).toBeNull()
    expect(Date.now() - asked).toBeGreaterThanOrEqual(290)
    expect(screen.lines.length).toBeGreaterThanOrEqual(1)
    expect(screen.lines.every((line) => line === 'version?')).toBe(true)
  })

  it('settles on an older player straight away when it starts meanwhile', async () => {
    const screen = new FakeScreen({ answers: false })
    const asked = Date.now()
    const answer = askPlayer(screen.link(), 5000)
    screen.say('I (310) esper: ESPER player 1.28.0 on a 170x320 screen')
    expect(await answer).toEqual({ version: '1.28.0', board: null })
    expect(Date.now() - asked).toBeLessThan(1000)
  })
})

describe('sending the player through the running player', () => {
  it('sends it all, frame by frame, and the screen restarts on it', async () => {
    const screen = new FakeScreen()
    const sent = player('devkit-30', 3 * CHUNK_MAX + 123)
    const progress: number[] = []
    expect(await sendUpdate(screen.link(), sent, (fraction) => progress.push(fraction), FAST)).toBe(USB_UPDATE_VERSION)
    expect(screen.lines).toEqual([`update devkit-30 ${sent.bytes.length} ${SIGNATURE}`])
    expect(new Uint8Array(screen.written)).toEqual(sent.bytes)
    expect(screen.frames).toBe(4)
    expect(progress[0]).toBe(0)
    expect(progress.at(-1)).toBe(1)
  })

  it('sends a damaged frame again', async () => {
    const screen = new FakeScreen({ damage: [1] })
    const sent = player('devkit-30', 3 * CHUNK_MAX)
    await sendUpdate(screen.link(), sent, () => {}, FAST)
    expect(new Uint8Array(screen.written)).toEqual(sent.bytes)
    expect(screen.frames).toBe(4)
  })

  it('sends a frame again when its ack is lost, and the screen writes it once', async () => {
    const screen = new FakeScreen({ loseAck: [0] })
    const sent = player('devkit-30', 2 * CHUNK_MAX)
    await sendUpdate(screen.link(), sent, () => {}, FAST)
    expect(new Uint8Array(screen.written)).toEqual(sent.bytes)
    expect(screen.frames).toBe(3)
  })

  it('says why when the screen refuses it, before or after it arrives', async () => {
    await expect(sendUpdate(new FakeScreen({ refuse: 'busy' }).link(), player(), () => {}, FAST)).rejects.toMatchObject({ why: 'busy' })
    await expect(sendUpdate(new FakeScreen({ board: 'devkit-38' }).link(), player('devkit-30'), () => {}, FAST)).rejects.toMatchObject({
      why: 'other-board',
    })
    const late = new FakeScreen({ refuseAtEnd: 'unsigned' })
    const error = await sendUpdate(late.link(), player(), () => {}, FAST).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(UsbUpdateError)
    expect((error as UsbUpdateError).why).toBe('unsigned')
    expect((error as Error).message).toMatch(/isn’t signed by Kybernetics/)
  })

  it('gives up on a screen that stops answering', async () => {
    const quiet = { ...new FakeScreen().link(), sendLine: async () => {} }
    await expect(sendUpdate(quiet, player(), () => {}, FAST)).rejects.toMatchObject({ why: 'no-answer' })
    const deaf = new FakeScreen({ deaf: true })
    await expect(sendUpdate(deaf.link(), player(), () => {}, FAST)).rejects.toMatchObject({ why: 'lost' })
  }, 10000)
})

describe('an update over USB', () => {
  function steps(screen: FakeScreen | null, link: ByteLink | null = screen?.link() ?? null) {
    const calls: string[] = []
    return {
      calls,
      run: () =>
        updateOverUsbLink({
          link,
          loadPlayer: async (board) => {
            calls.push(`player ${board}`)
            return player(board, 5000)
          },
          esptool: async () => {
            calls.push('esptool')
          },
          onProgress: () => {},
          askMs: 200,
          times: FAST,
        }),
    }
  }

  it('goes through a new enough player, for the board it says it is', async () => {
    const screen = new FakeScreen({ board: 'devkit-38' })
    const run = steps(screen)
    expect(await run.run()).toBe('player')
    expect(run.calls).toEqual(['player devkit-38'])
    expect(screen.written).toHaveLength(5000)
  })

  it('falls back to esptool-js for an older player, a blank board, or no link', async () => {
    for (const screen of [new FakeScreen({ answers: false }), new FakeScreen({ version: '1.28.0', answers: false })]) {
      const run = steps(screen)
      expect(await run.run()).toBe('esptool')
      expect(run.calls).toEqual(['esptool'])
      expect(screen.lines.every((line) => line === 'version?')).toBe(true)
    }
    const none = steps(null, null)
    expect(await none.run()).toBe('esptool')
    expect(none.calls).toEqual(['esptool'])
  })

  it('falls back to esptool-js when the link sends text only', async () => {
    const screen = new FakeScreen()
    const { sendLine, onLine } = screen.link()
    const run = steps(screen, { sendLine, onLine } as ByteLink)
    expect(await run.run()).toBe('esptool')
    expect(run.calls).toEqual(['esptool'])
  })

  it("doesn't send a player older than the one running", async () => {
    const screen = new FakeScreen({ version: '9.0.0' })
    const run = steps(screen)
    await expect(run.run()).rejects.toMatchObject({ why: 'older' })
    expect(screen.frames).toBe(0)
    expect(run.calls).not.toContain('esptool')
  })
})

describe('the Update panel, with a board plugged in', () => {
  let root: Root | null = null

  beforeEach(() => {
    document.body.innerHTML = ''
    localStorage.clear()
    localStorage.setItem(BOARD_STORAGE_KEY, 'devkit-30')
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  })

  afterEach(() => {
    if (root) act(() => root?.unmount())
    root = null
    setFlashDriver()
  })

  function Harness() {
    const flash = useFlash({
      screen: { width: 170, height: 320 },
      budget: 100000,
      source: async () => {
        throw new Error('nothing to send')
      },
      identity: () => null,
    })
    return <UpdatePanel flash={flash} />
  }

  function driver(screen: FakeScreen, calls: string[]): FlashDriver {
    const port = {} as SerialPort
    return {
      hasWebSerial: () => true,
      choosePort: async () => port,
      prepareDeviceAsset: async () => {
        throw new Error('not used')
      },
      loadFirmware: async (board) => {
        calls.push(`firmware ${board}`)
        return { manifest: { name: 'ESPER player', version: '1.29.0', board, mediaOffset: 0, builds: [] }, chipFamily: 'ESP32', parts: [] }
      },
      loadPlayer: async (board) => {
        calls.push(`player ${board}`)
        return player(board, 6000)
      },
      writeOverUsb: async (_port, _firmware, onProgress) => {
        calls.push('esptool')
        onProgress(1)
      },
      openUsb: async (_port, options) => {
        calls.push(`open${options.restart ? ' restart' : ''}`)
        const link = screen.link()
        link.onLine((line) => options.onText?.(new TextEncoder().encode(`${line}\n`)))
        return {
          restart: async () => {},
          close: async () => {},
          sendLine: link.sendLine,
          sendBytes: link.sendBytes,
        }
      },
      usbAskMs: 200,
    }
  }

  async function clickUpdate(screen: FakeScreen) {
    const calls: string[] = []
    setFlashDriver(driver(screen, calls))
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root!.render(<Harness />))
    const button = [...document.querySelectorAll('button')].find((item) => item.textContent === 'Update over USB')!
    await act(async () => {
      button.click()
      for (let i = 0; i < 100 && !document.querySelector('.update-ok, .board-error'); i++) await new Promise((resolve) => setTimeout(resolve, 20))
    })
    return calls
  }

  it('updates a running screen through its player, with no BOOT button and no esptool-js', async () => {
    const screen = new FakeScreen()
    const calls = await clickUpdate(screen)
    expect(document.querySelector('.update-ok')?.textContent).toMatch(/Updated/)
    expect(calls).toEqual(['open', 'player devkit-30'])
    expect(screen.written).toHaveLength(6000)
  })

  it('falls back to esptool-js for an older player', async () => {
    const screen = new FakeScreen({ version: '1.28.0', answers: false })
    const calls = await clickUpdate(screen)
    expect(document.querySelector('.update-ok')?.textContent).toMatch(/Updated/)
    expect(calls).toEqual(['open', 'firmware devkit-30', 'esptool', 'open restart'])
    expect(screen.frames).toBe(0)
  })
})

describe("the screen's own reading of the frames (firmware/main/usb_update_core.c)", () => {
  const firmware = join(process.cwd(), 'firmware')
  const hasCompiler = spawnSync('cc', ['--version']).status === 0
  const host = join(mkdtempSync(join(tmpdir(), 'esper-usb-update-')), 'usb_update_host')

  beforeAll(() => {
    if (!hasCompiler) return
    execFileSync('cc', [
      '-O2',
      '-Wall',
      '-Werror',
      '-I',
      join(firmware, 'main'),
      join(firmware, 'test/usb_update_host.c'),
      join(firmware, 'main/usb_update_core.c'),
      join(firmware, 'main/media_format.c'),
      '-o',
      host,
    ])
  })

  const ask = (...asks: string[]) => execFileSync(host, [], { input: asks.join('\n') + '\n', encoding: 'utf8' }).trimEnd().split('\n')
  const hex = (data: Uint8Array) => [...data].map((byte) => byte.toString(16).padStart(2, '0')).join('')

  it.skipIf(!hasCompiler)("reads the website's frames, in pieces of any size, with junk between", () => {
    const one = frame(0, bytes(CHUNK_MAX))
    const two = frame(1, bytes(17, 3))
    const damaged = frame(2, bytes(40, 5))
    damaged[20] = damaged[20]! ^ 0xff
    const stream = hex(new Uint8Array([0x00, 0x13, ...one, ...two, ...damaged, 0xa5, 0x00, 0x00, 0x00, 0x00]))
    for (const piece of [1, 7, 256, 100000]) {
      expect(ask(`feed ${piece}|${stream}`)).toEqual([
        `frame 0 ${CHUNK_MAX} ${zlibCrc32(bytes(CHUNK_MAX)).toString(16)}`,
        `frame 1 17 ${zlibCrc32(bytes(17, 3)).toString(16)}`,
        'bad',
        'bad',
        'partial 0',
      ])
    }
  })

  it.skipIf(!hasCompiler)('makes the same frames as the website', () => {
    const data = bytes(300, 9)
    expect(ask(`frame 513|${hex(data)}`)).toEqual([hex(frame(513, data))])
  })

  it.skipIf(!hasCompiler)('reads the update line and steps through the frames', () => {
    expect(ask(`command update devkit-30 851968 ${SIGNATURE}`)).toEqual(['devkit-30 851968'])
    expect(
      ask(
        'command update devkit-30 0 ' + SIGNATURE,
        'command update devkit-30 12 ' + SIGNATURE.slice(2),
        'command update DevKit 12 ' + SIGNATURE,
        'command update devkit-30 12 ' + SIGNATURE + ' more',
        'command updates devkit-30 12 ' + SIGNATURE,
        'step 0|0',
        'step 5|4',
        'step 5|7',
        'step 0|65535',
      ),
    ).toEqual(['-', '-', '-', '-', '-', 'write', 'repeat', 'wrong', 'wrong'])
  })
})
