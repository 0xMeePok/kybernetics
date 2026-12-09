import type { Firmware } from './firmware.ts'
import { ImprovFilter } from './improv.ts'
import { md5Hex } from './md5.ts'

/** USB-to-serial chips found on ESP32 boards. The ESPER DevKit uses a CP2102. */
export const USB_FILTERS: SerialPortFilter[] = [
  { usbVendorId: 0x10c4 }, // Silicon Labs CP210x
  { usbVendorId: 0x1a86 }, // WCH CH340 / CH9102
  { usbVendorId: 0x0403 }, // FTDI
  { usbVendorId: 0x303a }, // Espressif's own USB
]

const FLASH_BAUD = 460800
const BAUD = 115200

export type UsbProblem = 'busy' | 'no-response' | 'needs-boot' | 'stalled' | 'wrong-chip' | 'unplugged' | 'verify-failed'

export class UsbError extends Error {
  readonly problem: UsbProblem
  constructor(problem: UsbProblem, detail?: string) {
    super(detail ?? problem)
    this.problem = problem
  }
}

export function hasWebSerial(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator
}

/**
 * The screen's serial port. Call straight from a click: the first time Chrome shows its device
 * list, and after that it reuses the port this site already has permission for. Null when the
 * person closes the list without choosing.
 */
export async function choosePort(): Promise<SerialPort | null> {
  const granted = (await navigator.serial.getPorts()).filter((port) => {
    const vendor = port.getInfo().usbVendorId
    return USB_FILTERS.some((filter) => filter.usbVendorId === vendor)
  })
  if (granted.length === 1) return granted[0]!
  try {
    return await navigator.serial.requestPort({ filters: USB_FILTERS })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return null
    throw error
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

function chipName(name: string): string {
  return name.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/**
 * Writes the parts with esptool-js (Espressif's flasher, loaded on demand). Each part is checked
 * against the MD5 the ESP32 works out from its flash afterwards. esptool-js's own messages go to
 * `onLog`. The screen stays in the flasher until `UsbLink.open` restarts it, so its whole boot
 * log can be read. `onProgress` gets 0–1 across all parts.
 */
/** A send that neither moves on nor says anything for this long has stalled. */
export const STALL_MS = 25000

export async function writeOverUsb(
  port: SerialPort,
  firmware: Pick<Firmware, 'chipFamily' | 'parts'>,
  onProgress: (fraction: number) => void,
  onLog: (text: string) => void = () => {},
  stallMs = STALL_MS,
): Promise<void> {
  const { ESPLoader, Transport } = await import('esptool-js')
  // A page may still hold the port open for its own commands: let go of it first.
  await releasePort(port)
  const transport = new Transport(port, false)
  // The flasher can wait forever on a screen that stopped answering (it showed as "0%" for good):
  // give up after a long silence, let go of the port, and say so.
  let stallTimer: ReturnType<typeof setTimeout> | undefined
  let rejectStall: (error: Error) => void = () => {}
  const stalled = new Promise<never>((_, reject) => {
    rejectStall = reject
  })
  const alive = () => {
    clearTimeout(stallTimer)
    stallTimer = setTimeout(() => rejectStall(new UsbError('stalled', `Nothing from the screen for ${Math.round(stallMs / 1000)} s.`)), stallMs)
  }
  alive()
  const progress = (fraction: number) => {
    alive()
    onProgress(fraction)
  }
  const log = (text: string) => {
    alive()
    onLog(text)
  }
  try {
    await Promise.race([stalled, flash(ESPLoader, transport, firmware, progress, log)])
  } finally {
    clearTimeout(stallTimer)
    // A stuck flasher can't always let go by itself: don't wait on it for long.
    await Promise.race([transport.disconnect().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 2000))])
    await port.close().catch(() => {})
  }
}

async function flash(
  ESPLoader: typeof import('esptool-js').ESPLoader,
  transport: InstanceType<typeof import('esptool-js').Transport>,
  firmware: Pick<Firmware, 'chipFamily' | 'parts'>,
  onProgress: (fraction: number) => void,
  onLog: (text: string) => void,
): Promise<void> {
  const parts = firmware.parts
  {
    const loader = new ESPLoader({
      transport,
      baudrate: FLASH_BAUD,
      romBaudrate: BAUD,
      terminal: { clean: () => {}, write: onLog, writeLine: (line) => onLog(`${line}\n`) },
    })
    try {
      await loader.main()
    } catch (error) {
      const text = describe(error)
      if (/open|NetworkError|InvalidState|busy/i.test(text)) throw new UsbError('busy', text)
      if (/disconnect|lost|NotFoundError/i.test(text)) throw new UsbError('unplugged', text)
      // It restarted and printed its boot line, but not in install (download) mode: the board's
      // auto-reset circuit didn't hold BOOT (GPIO 0) low. Some boards' never does; then only the
      // BOOT button gets it there.
      if (/Wrong boot mode/i.test(text)) throw new UsbError('needs-boot', text)
      throw new UsbError('no-response', text)
    }
    if (chipName(loader.chip.CHIP_NAME) !== chipName(firmware.chipFamily)) {
      throw new UsbError('wrong-chip', loader.chip.CHIP_NAME)
    }
    const total = parts.reduce((sum, part) => sum + part.data.length, 0)
    const before = parts.map((_, index) =>
      parts.slice(0, index).reduce((sum, part) => sum + part.data.length, 0),
    )
    try {
      await loader.writeFlash({
        fileArray: parts,
        flashMode: 'keep',
        flashFreq: 'keep',
        flashSize: 'keep',
        eraseAll: false,
        compress: true,
        calculateMD5Hash: md5Hex,
        reportProgress: (index, written, size) => {
          const part = parts[index]?.data.length ?? size
          onProgress((before[index]! + (written / size) * part) / total)
        },
      })
    } catch (error) {
      const text = describe(error)
      if (/MD5/i.test(text)) throw new UsbError('verify-failed', text)
      throw error
    }
    onProgress(1)
  }
}

export type LinkOptions = {
  /** Everything the screen prints: its boot messages and logs. */
  onText?: (bytes: Uint8Array) => void
  /** Called once when the port goes away or is closed. */
  onClose?: () => void
  /** Restart the screen once listening, so its whole boot log is read. */
  restart?: boolean
}

/**
 * Which connection holds each port open. Every page keeps its own, and leaving a page doesn't
 * close it, so the next open (from another page, or a USB install) closes it first.
 */
const openLinks = new Map<SerialPort, UsbLink>()

/** Closes whatever connection this site still holds on the port, if any. */
export async function releasePort(port: SerialPort): Promise<void> {
  await openLinks.get(port)?.close()
}

const alreadyOpen = (error: unknown) => error instanceof Error && /already open/i.test(error.message)

/**
 * The screen's USB serial port at 115200 baud, once the player is running: the screen's own log
 * output, and lines for its commands. Older players' Improv Serial packets are taken out of the log.
 */
export class UsbLink {
  private readonly port: SerialPort
  private readonly options: LinkOptions
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  private readonly filter = new ImprovFilter()
  private closed = false

  private constructor(port: SerialPort, options: LinkOptions) {
    this.port = port
    this.options = options
  }

  static async open(port: SerialPort, options: LinkOptions = {}): Promise<UsbLink> {
    await releasePort(port)
    try {
      await port.open({ baudRate: BAUD })
    } catch (error) {
      // Still open from something this site lost track of: close it and try once more.
      if (!alreadyOpen(error)) throw error
      await port.close().catch(() => {})
      await port.open({ baudRate: BAUD })
    }
    // Leave EN and BOOT alone, so the screen keeps running.
    await port.setSignals({ dataTerminalReady: false, requestToSend: false })
    const link = new UsbLink(port, options)
    openLinks.set(port, link)
    void link.readLoop()
    if (options.restart) await link.restart()
    return link
  }

  /** Pulses EN through the board's auto-reset circuit, with BOOT left high: a normal start. */
  async restart() {
    await this.port.setSignals({ dataTerminalReady: false, requestToSend: true })
    await new Promise((resolve) => setTimeout(resolve, 100))
    await this.port.setSignals({ dataTerminalReady: false, requestToSend: false })
  }

  private async readLoop() {
    while (!this.closed && this.port.readable) {
      this.reader = this.port.readable.getReader()
      try {
        for (;;) {
          const { value, done } = await this.reader.read()
          if (done) break
          const text = this.filter.push(value)
          if (text.length) this.options.onText?.(text)
        }
      } catch {
        // The port went away or was closed; stop reading.
        break
      } finally {
        this.reader.releaseLock()
      }
    }
    this.options.onClose?.()
  }

  /** A line of text for the player's own commands (firmware/main/serial_cmd.h), like "shots 12". */
  async sendLine(text: string) {
    await this.send(new TextEncoder().encode(`${text}\n`))
  }

  /** Bytes as they are: a "link data" line and the piece after it (firmware/main/link.h). */
  async sendBytes(bytes: Uint8Array) {
    await this.send(bytes)
  }

  private async send(bytes: Uint8Array) {
    const writer = this.port.writable!.getWriter()
    try {
      await writer.write(bytes)
    } finally {
      writer.releaseLock()
    }
  }

  async close() {
    this.closed = true
    if (openLinks.get(this.port) === this) openLinks.delete(this.port)
    await this.reader?.cancel().catch(() => {})
    await this.port.close().catch(() => {})
  }
}
