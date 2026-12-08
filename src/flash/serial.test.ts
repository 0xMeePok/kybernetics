import { describe, expect, it } from 'vitest'
import { parseManifest } from './firmware.ts'
import { ImprovFilter } from './improv.ts'
import { md5Hex } from './md5.ts'
import { checkBoardLog, LineBuffer } from './serialLog.ts'

const text = (value: string) => new TextEncoder().encode(value)
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

describe('md5Hex', () => {
  it('matches the RFC 1321 test values', () => {
    expect(md5Hex(text(''))).toBe('d41d8cd98f00b204e9800998ecf8427e')
    expect(md5Hex(text('abc'))).toBe('900150983cd24fb0d6963f7d28e17f72')
    expect(md5Hex(text('12345678901234567890123456789012345678901234567890123456789012345678901234567890'))).toBe(
      '57edf4a22be3c955ac49da2e2107b67a',
    )
  })
})

/** An Improv Serial packet, as players before 1.26.0 put them in their log. */
function improvPacket(type: number, data: number[]): number[] {
  const packet = [...text('IMPROV'), 1, type, data.length, ...data]
  return [...packet, packet.reduce((sum, byte) => (sum + byte) & 0xff, 0), 0x0a]
}

describe('ImprovFilter', () => {
  it('keeps the log around an older player’s Improv packets, and holds back only a possible header', () => {
    const filter = new ImprovFilter()
    const out = filter.push(Uint8Array.from([...text('I (1) boot: hi\r\n'), ...improvPacket(0x01, [0x02]), ...text('next\r\nIMP')]))
    // The newline after a packet's checksum comes through, and LineBuffer drops the empty line.
    expect(decode(out)).toBe('I (1) boot: hi\r\n\nnext\r\n')
    expect(decode(filter.push(text('ORTANT\r\n')))).toBe('IMPORTANT\r\n')
  })

  it('finds a real packet after a garbled one, split across reads', () => {
    const filter = new ImprovFilter()
    // A header whose length byte was overwritten by log text, then the real packet.
    const noisy = [...text('IMPROV'), 1, 0x01, 9, ...text('W (1) x'), ...improvPacket(0x01, [0x04]), ...text('\nW (400) wifi\n')]
    let out = ''
    for (let at = 0; at < noisy.length; at += 7) out += decode(filter.push(Uint8Array.from(noisy.slice(at, at + 7))))
    expect(out).toBe(`IMPROV${String.fromCharCode(1, 1, 9)}W (1) x\n\nW (400) wifi\n`)
  })
})

describe('LineBuffer', () => {
  it('joins chunks into lines and drops colour codes', () => {
    const lines = new LineBuffer()
    expect(lines.push(text('\x1b[0;32mI (5) es'))).toEqual([])
    expect(lines.push(text('per: ok\x1b[0m\r\nnext'))).toEqual(['I (5) esper: ok'])
  })
})

describe('checkBoardLog', () => {
  const board = (line: string) => ({ source: 'board' as const, text: line })

  it('waits until the screen says something', () => {
    expect(checkBoardLog([], null).every((check) => check.status === 'waiting')).toBe(true)
  })

  it('reports a damaged picture and a brownout', () => {
    const checks = checkBoardLog(
      [
        board('W (500) media: picture is damaged (CRC 0x00000001, expected 0x00000002)'),
        board('Brownout detector was triggered'),
      ],
      null,
    )
    expect(checks.find((check) => check.id === 'picture')?.status).toBe('bad')
    expect(checks.find((check) => check.id === 'crash')?.status).toBe('bad')
  })

  it("doesn't keep old ticks once a Wi-Fi send fails and the test card shows", () => {
    const lines = [
      board('I (412) esper: ESPER player 1.1.1 on a 170x320 screen'),
      board('I (413) esper: board devkit-30: 1.9-inch ST7789 on an ESP32 DevKit 30-pin, BLK GPIO 17, button GPIO 16'),
      board('I (520) media: JPEG, 100 bytes, CRC 0x0000abcd OK'),
      board('I (560) media: drew JPEG 170x320 at (0,0)'),
      board('I (561) esper: backlight on: showing the picture'),
      board('I (33111) wifi:state: run -> init (0x22c0)'),
      board('W (33121) httpd_txrx: httpd_sock_err: error in recv : 113'),
      board('W (33121) web: picture not saved: ESP_FAIL'),
      board('I (33121) esper: no picture yet: showing the test card'),
    ]
    const checks = Object.fromEntries(checkBoardLog(lines, null).map((check) => [check.id, check]))
    expect(checks.picture?.status).toBe('bad')
    expect(checks.drawn?.status).toBe('bad')
    expect(checks.showing).toMatchObject({ label: 'Should be showing the test card', status: 'bad' })
    // The pin was set high at start-up and stays high; that's all the ESP32 can say about it.
    expect(checks.backlight).toMatchObject({ label: 'Backlight pin set high (GPIO 17)', status: 'ok' })
  })

  it('reads which board it was built for, from players with and without a button', () => {
    const built = (line: string) => checkBoardLog([board(line)], { board: 'devkit-30' } as Parameters<typeof checkBoardLog>[1]).find((check) => check.id === 'board')
    expect(built('I (413) esper: board devkit-30: 1.9-inch ST7789 on an ESP32 DevKit 30-pin, BLK GPIO 17')).toMatchObject({
      status: 'ok',
      detail: 'devkit-30: backlight on GPIO 17',
    })
    expect(built('I (413) esper: board devkit-30: 1.9-inch ST7789 on an ESP32 DevKit 30-pin, BLK GPIO 17, button GPIO 16')).toMatchObject({
      status: 'ok',
      detail: 'devkit-30: backlight on GPIO 17',
    })
  })

  it('reads a C3 Super Mini build, and flags it on a DevKit', () => {
    const line = board('I (290) esper: board c3-mini: 1.9-inch ST7789 on an ESP32-C3 Super Mini, BLK GPIO 5')
    const built = (expected: 'c3-mini' | 'devkit-30') =>
      checkBoardLog([line], { board: expected } as Parameters<typeof checkBoardLog>[1]).find((check) => check.id === 'board')
    expect(built('c3-mini')).toMatchObject({ status: 'ok', detail: 'c3-mini: backlight on GPIO 5' })
    expect(built('devkit-30')).toMatchObject({ status: 'bad', label: 'Built for c3-mini, not devkit-30' })
  })

  it('compares the CRC with what was sent', () => {
    const lines = [board('I (520) media: GIF, 100 bytes, CRC 0x0000abcd OK')]
    expect(checkBoardLog(lines, { board: null, crc32: 0xabcd, length: 100 })[2]?.status).toBe('ok')
    expect(checkBoardLog(lines, { board: null, crc32: 0xabce, length: 100 })[2]?.status).toBe('bad')
  })
})

describe('parseManifest', () => {
  const manifest = {
    name: 'ESPER player',
    version: '1.1.0',
    board: 'devkit-38',
    mediaOffset: 0xf0000,
    builds: [{ chipFamily: 'ESP32', parts: [{ path: 'a.bin', offset: 0x1000, size: 1, sha256: '' }] }],
  }

  it('refuses firmware built for the other board', () => {
    expect(() => parseManifest(manifest, 'devkit-30')).toThrow(/wrong one/)
    expect(parseManifest(manifest, 'devkit-38').board).toBe('devkit-38')
  })
})
