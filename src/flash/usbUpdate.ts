import { isBoardId, type BoardId } from '../boards.ts'
import { olderVersion } from './firmware.ts'
import { crc32 } from './mediaImage.ts'
import type { Player } from './wifiUpdate.ts'

/**
 * Updating a screen over its USB cable through the player already running on it
 * (firmware/main/usb_update.h), rather than through the ESP32's ROM with esptool-js. Some boards'
 * USB chips can restart the ESP32 but never hold its BOOT pin down, so esptool-js only reaches
 * install mode while someone holds the BOOT button. The running player needs no button: it takes
 * the signed player in frames, checks it just as an update over Wi-Fi, and restarts on it.
 *
 * The bootloader and partition table still only go on with esptool-js, so a blank board, or one
 * with a player older than USB_UPDATE_VERSION, still needs install mode.
 */

/** The first player that takes updates over USB itself. */
export const USB_UPDATE_VERSION = '1.29.0'

/** Keep in step with firmware/main/usb_update_core.h. */
export const FRAME_MAGIC = 0xa5
export const CHUNK_MAX = 4096
const HEAD = 5
/** The screen drops a frame cut short after 250 ms with nothing more: wait longer before sending it again. */
const RESEND_PAUSE_MS = 300

/** How long to wait for the running player to say its version before using esptool-js. */
export const ASK_MS = 2500
const ASK_EVERY_MS = 800

export type UsbUpdateTimes = {
  /** For "@ready" after the update line. */
  readyMs: number
  /** For each frame's "@ack" before sending it again. */
  ackMs: number
  /** For "@updated" once it has all arrived (the screen checks the whole image and its signature). */
  doneMs: number
  /** Sends of one frame before giving up. */
  tries: number
}

export const USB_UPDATE_TIMES: UsbUpdateTimes = { readyMs: 5000, ackMs: 2000, doneMs: 15000, tries: 5 }

/** Frame `seq` round `data`: magic, seq and length (u16 LE), the data, and CRC-32 (LE) of all but the magic. */
export function frame(seq: number, data: Uint8Array): Uint8Array {
  if (data.length === 0 || data.length > CHUNK_MAX) throw new RangeError(`A frame holds 1 to ${CHUNK_MAX} bytes.`)
  const out = new Uint8Array(HEAD + data.length + 4)
  const view = new DataView(out.buffer)
  out[0] = FRAME_MAGIC
  view.setUint16(1, seq & 0xffff, true)
  view.setUint16(3, data.length, true)
  out.set(data, HEAD)
  view.setUint32(HEAD + data.length, crc32(out.subarray(1, HEAD + data.length)), true)
  return out
}

/** What the screen says during an update over USB, from one line of its log. */
export type UsbUpdateAnswer =
  | { kind: 'version'; version: string; board: string }
  | { kind: 'ready'; chunk: number }
  | { kind: 'ack'; seq: number }
  | { kind: 'nak'; seq: number }
  | { kind: 'updated'; version: string }
  | { kind: 'failed'; why: string }
  /** Its start-up line: it just started (or restarted), running this version. */
  | { kind: 'started'; version: string }

const ANSWER = /\b(?:update|wifi): @(version|ready|ack|nak|updated|failed)(?: (.*))?$/
const STARTED = /ESPER player (\S+) on a \d+x\d+ screen/

export function readAnswer(line: string): UsbUpdateAnswer | null {
  const started = line.match(STARTED)
  if (started) return { kind: 'started', version: started[1]! }
  const match = line.trim().match(ANSWER)
  if (!match) return null
  const words = (match[2] ?? '').trim().split(/\s+/)
  const number = /^\d+$/.test(words[0] ?? '') ? Number(words[0]) : NaN
  switch (match[1]) {
    case 'version':
      return words.length >= 2 ? { kind: 'version', version: words[0]!, board: words[1]! } : null
    case 'ready':
      return Number.isInteger(number) && number > 0 ? { kind: 'ready', chunk: number } : null
    case 'ack':
    case 'nak':
      return Number.isInteger(number) && number >= 0 ? { kind: match[1], seq: number } : null
    case 'updated':
      return words[0] ? { kind: 'updated', version: words[0] } : null
    default:
      return { kind: 'failed', why: words[0] || 'unknown' }
  }
}

/** The lines a screen prints, and lines to it: the USB link to it (usb.ts), as useFlash hands it on. */
export type LineLink = {
  sendLine: (text: string) => Promise<void>
  onLine: (listener: (line: string) => void) => () => void
}
export type ByteLink = LineLink & { sendBytes: (bytes: Uint8Array) => Promise<void> }

/** The player running on the screen, as it said. `board` is null when only its start-up line was seen. */
export type RunningPlayer = { version: string; board: string | null }

/**
 * Asks the player running on the screen for its version ("version?", which players from
 * USB_UPDATE_VERSION on answer). An older player says nothing, so its start-up line, if the screen
 * happens to restart meanwhile, settles it early. Null when nothing answered.
 */
export function askPlayer(link: LineLink, waitMs = ASK_MS): Promise<RunningPlayer | null> {
  return new Promise((resolve) => {
    let started: string | null = null
    let deadline = Date.now() + waitMs
    let ask: ReturnType<typeof setTimeout> | undefined
    let stop: () => void = () => {}
    const finish = (answer: RunningPlayer | null) => {
      clearTimeout(ask)
      stop()
      resolve(answer)
    }
    stop = link.onLine((line) => {
      const answer = readAnswer(line)
      if (answer?.kind === 'version') finish({ version: answer.version, board: answer.board })
      else if (answer?.kind === 'started') {
        started = answer.version
        // An older player never answers. A newer one that just started answers once it listens.
        if (olderVersion(started, USB_UPDATE_VERSION)) finish({ version: started, board: null })
        else deadline = Math.max(deadline, Date.now() + waitMs)
      }
    })
    const tick = () => {
      if (Date.now() >= deadline) {
        finish(started ? { version: started, board: null } : null)
        return
      }
      void link.sendLine('version?').catch(() => {})
      ask = setTimeout(tick, Math.min(ASK_EVERY_MS, Math.max(0, deadline - Date.now())))
    }
    tick()
  })
}

export type UsbUpdateWay = 'player' | 'esptool'

/**
 * Through the running player when it said it takes updates over USB (and which board it is), and
 * the link can send bytes; otherwise esptool-js, which needs the ROM's install mode.
 */
export function usbUpdateWay(running: RunningPlayer | null, sendsBytes: boolean): UsbUpdateWay {
  if (!running?.board || !sendsBytes) return 'esptool'
  return olderVersion(running.version, USB_UPDATE_VERSION) ? 'esptool' : 'player'
}

const WHY: Record<string, string> = {
  'other-board': 'That update is for a different board, so your screen refused it.',
  unsigned: 'That update isn’t signed by Kybernetics, so your screen refused it.',
  older: 'Your screen has a newer version already.',
  busy: 'Something else is arriving at your screen. Try again in a moment.',
  lost: 'Your screen stopped hearing the update part way through, so nothing changed. Unplug it, plug it back in, and try again.',
  'no-answer': 'Your screen stopped answering part way through, so nothing changed. Unplug it, plug it back in, and try again.',
  damaged: 'The update arrived damaged, so nothing changed. Try again.',
}

/** An update over USB that the screen refused or that didn't all arrive. Nothing changed on the screen. */
export class UsbUpdateError extends Error {
  readonly why: string
  constructor(why: string) {
    super(WHY[why] ?? 'Your screen couldn’t take the update, so nothing changed. Try again.')
    this.why = why
  }
}

/** The screen's answers as they come, waited for one at a time. */
class Answers {
  private readonly queue: UsbUpdateAnswer[] = []
  private wake: (() => void) | null = null
  readonly stop: () => void

  constructor(link: LineLink) {
    this.stop = link.onLine((line) => {
      const answer = readAnswer(line)
      if (!answer) return
      this.queue.push(answer)
      this.wake?.()
    })
  }

  /** The next answer of one of `kinds`, or null after `ms`. Others are passed over. */
  async next<K extends UsbUpdateAnswer['kind']>(kinds: K[], ms: number): Promise<Extract<UsbUpdateAnswer, { kind: K }> | null> {
    const until = Date.now() + ms
    for (;;) {
      const index = this.queue.findIndex((answer) => (kinds as string[]).includes(answer.kind))
      if (index >= 0) {
        const [answer] = this.queue.splice(0, index + 1).slice(-1)
        return answer as Extract<UsbUpdateAnswer, { kind: K }>
      }
      this.queue.length = 0
      const left = until - Date.now()
      if (left <= 0) return null
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.wake = null
          resolve()
        }, left)
        this.wake = () => {
          clearTimeout(timer)
          this.wake = null
          resolve()
        }
      })
    }
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Sends the signed player to the running player over `link`, one frame at a time, each acked
 * before the next. `onProgress` gets 0–1. Resolves with the version the screen restarts on; throws
 * UsbUpdateError when the screen refused it or it didn't all arrive (nothing changed then).
 */
export async function sendUpdate(
  link: ByteLink,
  player: Pick<Player, 'board' | 'bytes' | 'signature'>,
  onProgress: (fraction: number) => void,
  times: UsbUpdateTimes = USB_UPDATE_TIMES,
): Promise<string> {
  const answers = new Answers(link)
  try {
    const total = player.bytes.length
    await link.sendLine(`update ${player.board} ${total} ${player.signature}`)
    const ready = await answers.next(['ready', 'failed'], times.readyMs)
    if (!ready) throw new UsbUpdateError('no-answer')
    if (ready.kind === 'failed') throw new UsbUpdateError(ready.why)
    const chunk = Math.min(ready.chunk, CHUNK_MAX)
    onProgress(0)
    for (let at = 0, seq = 0; at < total; at += chunk, seq = (seq + 1) & 0xffff) {
      const bytes = frame(seq, player.bytes.subarray(at, at + chunk))
      let acked = false
      for (let tries = 0; !acked; tries++) {
        if (tries >= times.tries) throw new UsbUpdateError('lost')
        if (tries > 0) await pause(RESEND_PAUSE_MS)
        await link.sendBytes(bytes)
        const until = Date.now() + times.ackMs
        for (;;) {
          const answer = await answers.next(['ack', 'nak', 'failed'], Math.max(0, until - Date.now()))
          if (!answer || answer.kind === 'nak') break // send it again
          if (answer.kind === 'failed') throw new UsbUpdateError(answer.why)
          if (answer.seq === seq) {
            acked = true
            break
          }
          // An ack for the one before, sent again: keep waiting for this one's.
        }
      }
      onProgress(Math.min(at + chunk, total) / total)
    }
    const done = await answers.next(['updated', 'failed'], times.doneMs)
    if (!done) throw new UsbUpdateError('no-answer')
    if (done.kind === 'failed') throw new UsbUpdateError(done.why)
    return done.version
  } finally {
    answers.stop()
  }
}

export type UsbUpdateSteps = {
  /** The open link to the running player; null when it couldn't be opened. */
  link: (LineLink & Partial<Pick<ByteLink, 'sendBytes'>>) | null
  /** Downloads the signed player for a board (wifiUpdate.ts). */
  loadPlayer: (board: BoardId) => Promise<Player>
  /** The whole install with esptool-js, which needs install mode. */
  esptool: () => Promise<void>
  onProgress: (fraction: number) => void
  askMs?: number
  times?: UsbUpdateTimes
}

/**
 * Just the firmware over USB, the way that needs no BOOT button when there is one: through the
 * running player if it takes updates over USB, otherwise (an older player, a blank board, or no
 * answer) with esptool-js. The player goes to the board the screen says it is, since it refuses
 * any other. Returns the way it went.
 */
export async function updateOverUsbLink(steps: UsbUpdateSteps): Promise<UsbUpdateWay> {
  const { link } = steps
  const running = link ? await askPlayer(link, steps.askMs) : null
  const way = usbUpdateWay(running, Boolean(link?.sendBytes))
  if (way === 'esptool' || !link?.sendBytes || !running?.board) {
    await steps.esptool()
    return 'esptool'
  }
  if (!isBoardId(running.board)) throw new Error(`Your screen says it’s a “${running.board}” board, which this site doesn’t know.`)
  const player = await steps.loadPlayer(running.board)
  // It would only refuse it at the end.
  if (olderVersion(player.version, running.version)) throw new UsbUpdateError('older')
  await sendUpdate({ sendLine: link.sendLine, onLine: link.onLine, sendBytes: link.sendBytes }, player, steps.onProgress, steps.times)
  return 'player'
}
