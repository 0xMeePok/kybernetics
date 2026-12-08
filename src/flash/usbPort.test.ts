// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { UsbLink, releasePort } from './usb.ts'

/** A port that refuses to open twice, like the browser's. */
function fakePort() {
  let open = false
  let pending: ((value: ReadableStreamReadResult<Uint8Array>) => void) | null = null
  const port = {
    opens: 0,
    get readable() {
      if (!open) return null
      return {
        getReader: () => ({
          read: () => new Promise<ReadableStreamReadResult<Uint8Array>>((resolve) => (pending = resolve)),
          cancel: async () => pending?.({ value: undefined, done: true }),
          releaseLock: () => {},
        }),
      }
    },
    async open() {
      if (open) throw new DOMException("Failed to execute 'open' on 'SerialPort': The port is already open.", 'InvalidStateError')
      open = true
      port.opens++
    },
    async close() {
      open = false
      pending?.({ value: undefined, done: true })
    },
    async setSignals() {},
    isOpen: () => open,
  }
  return port
}

describe('opening a screen that is already open', () => {
  it('closes the connection another page left open, then opens it again', async () => {
    const port = fakePort()
    const serial = port as unknown as SerialPort
    let firstClosed = false
    await UsbLink.open(serial, { onClose: () => (firstClosed = true) })
    const second = await UsbLink.open(serial)
    expect(port.opens).toBe(2)
    expect(port.isOpen()).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(firstClosed).toBe(true)
    await second.close()
    expect(port.isOpen()).toBe(false)
  })

  it('closes and tries once more when the port is open but nothing here knows of it', async () => {
    const port = fakePort()
    await port.open()
    const link = await UsbLink.open(port as unknown as SerialPort)
    expect(port.opens).toBe(2)
    await link.close()
  })

  it('lets go of the port before a USB install', async () => {
    const port = fakePort()
    await UsbLink.open(port as unknown as SerialPort)
    await releasePort(port as unknown as SerialPort)
    expect(port.isOpen()).toBe(false)
  })
})
