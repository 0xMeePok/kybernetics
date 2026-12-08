/**
 * Players before 1.26.0 spoke Improv Serial (https://www.improv-wifi.com/serial/) on USB, and old
 * ones still put its packets in their log. ImprovFilter takes them out, keeping everything else
 * (the boot messages and logs that share the same line) as it came.
 */
const HEADER = [...'IMPROV'].map((char) => char.charCodeAt(0))

export class ImprovFilter {
  private buffer: number[] = []

  /** The bytes so far that aren't part of a packet: the board's own log output. */
  push(bytes: Uint8Array): Uint8Array {
    this.buffer.push(...bytes)
    const text: number[] = []
    for (;;) {
      const start = this.findHeader()
      if (start < 0) {
        // Hold back only an ending that could be the start of a header.
        const keep = this.partialHeaderLength()
        text.push(...this.buffer.slice(0, this.buffer.length - keep))
        this.buffer = this.buffer.slice(this.buffer.length - keep)
        return Uint8Array.from(text)
      }
      text.push(...this.buffer.slice(0, start))
      this.buffer = this.buffer.slice(start)
      if (this.buffer.length < 9) return Uint8Array.from(text)
      const total = 9 + this.buffer[8]! + 1
      if (this.buffer.length < total) return Uint8Array.from(text)
      const packet = this.buffer.slice(0, total)
      const sum = packet.slice(0, -1).reduce((all, byte) => (all + byte) & 0xff, 0)
      if (sum !== packet.at(-1) || packet[6] !== 1) {
        // Log text written at the same moment can land inside a packet. Step past this "IMPROV"
        // only, so a real header inside the garbled bytes is still found.
        text.push(this.buffer[0]!)
        this.buffer = this.buffer.slice(1)
        continue
      }
      this.buffer = this.buffer.slice(total)
    }
  }

  private partialHeaderLength(): number {
    for (let keep = Math.min(HEADER.length - 1, this.buffer.length); keep > 0; keep--) {
      const tail = this.buffer.slice(this.buffer.length - keep)
      if (tail.every((byte, i) => byte === HEADER[i])) return keep
    }
    return 0
  }

  private findHeader(): number {
    outer: for (let i = 0; i + HEADER.length <= this.buffer.length; i++) {
      for (let k = 0; k < HEADER.length; k++) if (this.buffer[i + k] !== HEADER[k]) continue outer
      return i
    }
    return -1
  }
}
