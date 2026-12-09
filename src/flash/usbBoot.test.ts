// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { problemFor, problemMessage } from './copy.ts'
import { UsbError, writeOverUsb } from './usb.ts'

// A board whose auto-reset restarts it but never holds BOOT low: esptool-js sees the ROM's boot
// line in normal mode (boot:0x17) and gives up, as a 30-pin USB-C DevKit did on 9 Dec 2026.
const main = vi.hoisted(() => ({ error: new Error('Failed to connect with the device') }))

vi.mock('esptool-js', () => ({
  Transport: class {
    disconnect = vi.fn(async () => {})
  },
  ESPLoader: class {
    async main() {
      throw main.error
    }
  },
}))

const port = () => ({ close: vi.fn(async () => {}) }) as unknown as SerialPort

describe('a board that does not go into install mode by itself', () => {
  it('says to hold BOOT, not that the screen did not answer', async () => {
    main.error = new Error('Wrong boot mode detected (0x17).\n        This chip needs to be in download mode.')
    const error = await writeOverUsb(port(), { chipFamily: 'ESP32', parts: [] }, () => {}).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(UsbError)
    expect(problemFor(error).problem).toBe('needs-boot')
    expect(problemMessage('needs-boot')).toContain('hold the BOOT button')
  })

  it('still says it did not answer when nothing came back at all', async () => {
    main.error = new Error('Failed to connect with the device')
    const error = await writeOverUsb(port(), { chipFamily: 'ESP32', parts: [] }, () => {}).catch((caught: unknown) => caught)
    expect(problemFor(error).problem).toBe('no-response')
  })
})
