// For tests: the real radio link (firmware/main/link.c and near.c), built for this computer with
// stand-ins for the ESP32 (firmware/test/link_sim), as boards in separate processes that pass
// ESP-NOW frames to each other over localhost.
import { execFileSync, spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HubPort } from './hub.ts'

const firmware = join(process.cwd(), 'firmware')
export const hasCompiler = spawnSync('cc', ['--version']).status === 0
export const work = mkdtempSync(join(tmpdir(), 'esper-link-sim-'))
const sim = join(work, 'link_sim')
const simC3 = join(work, 'link_sim_c3')

type BoardOptions = { rssi?: number; c3?: boolean }

/** Builds the simulator once, as a DevKit and as a C3 Super Mini: call from beforeAll. */
export function buildSim() {
  if (!hasCompiler) return
  compile(sim, [])
  compile(simC3, ['-DCONFIG_ESPER_BOARD_C3_MINI=1'])
}

function compile(out: string, defines: string[]) {
  execFileSync('cc', [
    ...defines,
    '-std=gnu11',
    '-O1',
    '-Wall',
    '-Werror',
    '-Wno-unused-parameter',
    '-I',
    join(firmware, 'test/link_sim/include'),
    '-I',
    join(firmware, 'main'),
    join(firmware, 'test/link_sim/link_sim.c'),
    join(firmware, 'main/link.c'),
    join(firmware, 'main/link_core.c'),
    join(firmware, 'main/near.c'),
    join(firmware, 'main/near_core.c'),
    join(firmware, 'main/media_format.c'),
    '-lpthread',
    '-o',
    out,
  ])
}

export const mac = (n: number) => `24:6f:28:00:00:${n.toString(16).padStart(2, '0')}`

/** One simulated board: its "serial port" is the process's stdin and stdout. */
export class Board implements HubPort {
  readonly mac: string
  lines: string[] = []
  private process: ChildProcessWithoutNullStreams
  private listeners = new Set<(line: string) => void>()
  private pending = ''
  readonly tap: string
  readonly index: number
  readonly base: number
  readonly options: BoardOptions

  constructor(index: number, base: number, options: BoardOptions = {}) {
    this.index = index
    this.base = base
    this.options = options
    this.mac = mac(index)
    const nvs = join(work, `nvs-${base}-${index}`)
    mkdirSync(nvs, { recursive: true })
    this.tap = join(work, `tap-${base}-${index}.txt`)
    this.process = this.start(nvs)
  }

  private start(nvs: string) {
    const args = ['--mac', this.mac, '--base', String(this.base), '--rssi', String(this.options.rssi ?? -30), '--nvs', nvs, '--tap', this.tap]
    const child = spawn(this.options.c3 ? simC3 : sim, args)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      this.pending += chunk
      const parts = this.pending.split('\n')
      this.pending = parts.pop() ?? ''
      for (const line of parts) {
        this.lines.push(line)
        this.listeners.forEach((listener) => listener(line))
      }
    })
    return child
  }

  /** Starts it again, as after a power cut: what it saved in NVS stays. */
  restart() {
    this.process.kill()
    this.process = this.start(join(work, `nvs-${this.base}-${this.index}`))
  }

  async sendLine(text: string) {
    this.process.stdin.write(`${text}\n`)
  }

  async sendBytes(bytes: Uint8Array) {
    this.process.stdin.write(bytes)
  }

  onLine(listener: (line: string) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Resolves with the first line (from now, or already printed if `seen`) matching `pattern`. */
  waitFor(pattern: RegExp, timeoutMs = 5000, seen = false): Promise<string> {
    const earlier = seen ? this.lines.find((line) => pattern.test(line)) : undefined
    if (earlier) return Promise.resolve(earlier)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        stop()
        reject(new Error(`${this.mac}: no line like ${pattern} in:\n${this.lines.slice(-30).join('\n')}`))
      }, timeoutMs)
      const stop = this.onLine((line) => {
        if (pattern.test(line)) {
          clearTimeout(timer)
          stop()
          resolve(line)
        }
      })
    })
  }

  /** Waits for its process to end (it restarts itself after new firmware). */
  exited(): Promise<void> {
    return new Promise((resolve) => {
      if (this.process.exitCode !== null) resolve()
      else this.process.once('exit', () => resolve())
    })
  }

  /** The frames it sent: [to, frame] as hex. */
  sent(): Array<[string, string]> {
    try {
      return readFileSync(this.tap, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split(' ') as [string, string])
    } catch {
      return []
    }
  }

  stop() {
    this.process.kill()
  }
}

let boards: Board[] = []
let nextBase = 40000 + Math.floor(Math.random() * 1200) * 16

/** A hub and boards on their own set of ports. */
export async function air(...specs: BoardOptions[]): Promise<Board[]> {
  const base = (nextBase += 16)
  const made = specs.map((spec, i) => new Board(i + 1, base, spec))
  boards.push(...made)
  await Promise.all(made.map((board) => board.waitFor(/SIM ready/, 5000, true)))
  return made
}


/** Another board on the same ports as `like`, started now (stopped with the rest). */
export async function another(index: number, like: Board, options: BoardOptions = {}): Promise<Board> {
  const board = new Board(index, like.base, options)
  boards.push(board)
  await board.waitFor(/SIM ready/, 5000, true)
  return board
}

/** Stops every board started: call from afterEach. */
export function stopBoards() {
  boards.forEach((board) => board.stop())
  boards = []
}
