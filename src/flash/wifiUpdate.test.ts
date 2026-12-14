// @vitest-environment node
/**
 * The screen's own Wi-Fi: the website's side (screenWifi.ts, wifiUpdate.ts), and the screen's side
 * compiled from its own C (firmware/main/wifi_update_core.c), so the two agree on the details they
 * pass. The C tests are skipped where there is no C compiler.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, verify } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encode } from 'uqr'
import { beforeAll, describe, expect, it } from 'vitest'
import { networkProblem, parseOwnWifi, screenWifiAddress } from './screenWifi.ts'
import { loadPlayer, ownWifiName, takesWifiUpdates, WIFI_UPDATE_VERSION } from './wifiUpdate.ts'
import { wifiQrText } from '../link/ownWifi.ts'

const firmware = join(process.cwd(), 'firmware')
const hasCompiler = spawnSync('cc', ['--version']).status === 0
const hasSigner = spawnSync('python3', ['-c', 'import cryptography']).status === 0
const work = mkdtempSync(join(tmpdir(), 'esper-wifi-update-'))
const host = join(work, 'wifi_update_host')

beforeAll(() => {
  if (!hasCompiler) return
  execFileSync('cc', [
    '-O2',
    '-Wall',
    '-Werror',
    '-I',
    join(firmware, 'main'),
    join(firmware, 'test/wifi_update_host.c'),
    join(firmware, 'main/wifi_update_core.c'),
    '-o',
    host,
  ])
})

/** Asks the compiled core, one ask per line; answers come back one line each. */
function ask(...asks: string[]): string[] {
  return execFileSync(host, [], { input: asks.join('\n') + '\n', encoding: 'utf8' }).trimEnd().split('\n')
}

type Line = { y: number; scale: number; colour: string; text: string }

/** The card a new screen shows (the 1.9-inch screen is 170 pixels wide). */
function joinCard(name: string, password: string): Line[] {
  const out = ask(`join 170|${name}|${password}`)
  expect(out.at(-1)).toBe('end')
  return out.slice(0, -1).map((line) => {
    const [y, scale, colour, ...text] = line.split(' ')
    return { y: Number(y), scale: Number(scale), colour: colour!, text: text.join(' ') }
  })
}

describe.skipIf(!hasCompiler)('the card a new screen shows', () => {
  it('shows its own Wi-Fi and password, big enough to read', () => {
    const lines = joinCard('ESPER-A1B2C3', '482177305512')
    expect(lines.map((line) => line.text)).toEqual(['JOIN WI-FI', 'ESPER-A1B2C3', 'PASSWORD', '482177305512', 'SCAN TO JOIN'])
    expect(lines.every((line) => line.scale === 2)).toBe(true)
    // Top to bottom, without overlapping (each line is 7 dots of `scale` pixels).
    for (let i = 1; i < lines.length; i++) expect(lines[i]!.y).toBeGreaterThanOrEqual(lines[i - 1]!.y + 7 * lines[i - 1]!.scale)
  })

  it('leaves room for the QR code between the password and “scan to join”, on the 320-pixel screen', () => {
    const lines = joinCard('ESPER-A1B2C3', '482177305512')
    const top = 16
    const qrTop = top + 90 // WU_JOIN_QR_Y
    const qrBottom = qrTop + 148 // WU_QR_PIXELS: 37 modules of 4 pixels, its light border included
    expect(lines[3]!.y + 7 * lines[3]!.scale).toBeLessThanOrEqual(qrTop)
    expect(lines[4]!.y).toBeGreaterThanOrEqual(qrBottom)
    expect(lines[4]!.y + 7 * lines[4]!.scale).toBeLessThanOrEqual(320)
  })

  it('centres its words', () => {
    // "AB" at scale 2 is 22 pixels wide (two letters 10 wide, a gap of 2), so 74 on each side of 170.
    const [lit, left, right] = ask('render AB|2|170')[0]!.split(' ').map(Number)
    expect(lit).toBeGreaterThan(0)
    expect(left).toBe(74)
    expect(170 - 1 - right!).toBe(74)
  })

  it('shrinks what doesn’t fit', () => {
    expect(Number(ask('fit ESPER-A1B2C3|2|162')[0])).toBe(2)
    expect(Number(ask('fit ESPER-A1B2C3 AND MORE|2|162')[0])).toBe(1)
  })
})

/** The screen's QR code as rows of 0 and 1, and the mask it used. */
function screenQr(text: string, mask = -1): { mask: number; rows: string[] } {
  const [used, rows] = ask(`qr ${mask}|${text}`)[0]!.split(' ')
  return { mask: Number(used), rows: rows ? rows.split('/') : [] }
}

/** The same from uqr (a port of Project Nayuki's generator, which the screen's follows). */
function referenceQr(text: string, mask = -1): { mask: number; rows: string[] } {
  const qr = encode(text, { ecc: 'L', minVersion: 3, maxVersion: 3, boostEcc: false, border: 0, maskPattern: mask })
  return { mask: qr.maskPattern, rows: qr.data.map((row) => row.map((dark) => (dark ? '1' : '0')).join('')) }
}

describe.skipIf(!hasCompiler)('the QR code a new screen shows', () => {
  const details = 'WIFI:T:WPA;S:ESPER-A1B2C3;P:482177305512;;'

  it('says how to join its Wi-Fi, as phones’ cameras read it', () => {
    expect(ask('wifiqr ESPER-A1B2C3|482177305512')[0]).toBe(details)
    expect(ask('wifiqr My;Net|pa:ss,wo\\rd"')[0]).toBe('WIFI:T:WPA;S:My\\;Net;P:pa\\:ss\\,wo\\\\rd\\";;')
  })

  it('is the same text the website’s QR codes on the Boards page hold', () => {
    for (const [name, password] of [
      ['ESPER-A1B2C3', '482177305512'],
      ['My;Net', 'pa:ss,wo\\rd"'],
    ] as const) {
      expect(wifiQrText({ name, password })).toBe(ask(`wifiqr ${name}|${password}`)[0])
    }
  })

  it('draws every module as the reference does, with each mask', () => {
    for (let mask = 0; mask < 8; mask++) {
      const screen = screenQr(details, mask)
      expect(screen.mask).toBe(mask)
      expect(screen.rows).toHaveLength(29)
      expect(screen.rows).toEqual(referenceQr(details, mask).rows)
    }
  })

  it('picks the mask the reference picks', () => {
    // Texts uqr also writes in byte mode (it writes "A" or digits alone in a shorter mode; the screen never does).
    const texts = [details, 'WIFI:T:WPA;S:ESPER-000000;P:000000000000;;', 'WIFI:T:WPA;S:ESPER-FFFFFF;P:999999999999;;', 'hello world', 'x']
    for (const text of texts) {
      expect(screenQr(text)).toEqual(referenceQr(text))
    }
  })

  it('refuses what doesn’t fit version 3', () => {
    expect(screenQr('x'.repeat(53)).rows).toHaveLength(29)
    expect(screenQr('x'.repeat(54)).mask).toBe(-1)
  })
})

describe.skipIf(!hasCompiler)('what the screen accepts', () => {
  it('only lets this site, its previews and localhost use its page (as update.html checks)', () => {
    const origins: [string, boolean][] = [
      ['https://kybernetics.vercel.app', true],
      ['https://kybernetics-git-wifi-update-meepok.vercel.app', true],
      ['http://localhost:5173', true],
      ['http://127.0.0.1', true],
      ['http://kybernetics.vercel.app', false],
      ['https://kybernetics.vercel.app.evil.com', false],
      ['https://evil-kybernetics-x.vercel.app', false],
      ['https://kybernetics-x.vercel.app.evil.com', false],
      ['http://localhost.evil.com', false],
      ['null', false],
    ]
    expect(ask(...origins.map(([origin]) => `origin ${origin}`))).toEqual(origins.map(([, ok]) => (ok ? '1' : '0')))

    // The screen's page checks the same, in JavaScript.
    const page = readFileSync(join(firmware, 'main/update.html'), 'utf8')
    const body = page.match(/function allowed\(origin\) \{([\s\S]*?)\n {2}\}/)![1]!
    const allowed = new Function('origin', body) as (origin: string) => boolean
    expect(origins.map(([origin]) => allowed(origin))).toEqual(origins.map(([, ok]) => ok))
  })

  it('answers other screens’ pages on a private network only (as update.html’s peer() checks), for Boards', () => {
    const origins: [string, boolean][] = [
      ['http://172.20.10.3', true],
      ['http://192.168.1.20', true],
      ['http://10.0.0.7:8080', true],
      ['http://172.31.255.254', true],
      ['http://192.168.4.1', true],
      ['http://172.32.0.1', false],
      ['http://172.15.0.1', false],
      ['http://8.8.8.8', false],
      ['https://192.168.1.20', false],
      ['http://192.168.1.256', false],
      ['http://192.168.01.2', false],
      ['http://192.168.1', false],
      ['http://192.168.1.2.evil.com', false],
      ['http://192.168.1.2:', false],
      ['https://kybernetics.vercel.app', false],
      ['null', false],
    ]
    expect(ask(...origins.map(([origin]) => `peer ${origin}`))).toEqual(origins.map(([, ok]) => (ok ? '1' : '0')))

    const page = readFileSync(join(firmware, 'main/update.html'), 'utf8')
    const body = page.match(/function peer\(target\) \{([\s\S]*?)\n {2}\}/)![1]!
    const peer = new Function('target', body) as (target: string) => boolean
    expect(origins.map(([origin]) => peer(origin))).toEqual(origins.map(([, ok]) => ok))
  })

  it('reads the network the site sends back to the same name and password', () => {
    const name = 'Sam’s iPhone & co'
    const password = 'p@ss word+=%&1'
    const form = `ssid=${encodeURIComponent(name)}&password=${encodeURIComponent(password)}`
    expect(ask(`form ${form}|ssid`, `form ${form}|password`, `form ${form}|other`)).toEqual([name, password, '-'])
    // A form's "+" is a space.
    expect(ask('form ssid=My+phone&password=x|ssid')).toEqual(['My phone'])
  })

  it('takes the networks Wi-Fi allows, as the site checks them', () => {
    const cases: [string, string][] = [
      ['Phone', 'password1'],
      ['Phone', ''],
      ['Phone', 'short'],
      ['', 'password1'],
      ['A'.repeat(32), 'x'.repeat(63)],
      ['A'.repeat(33), 'password1'],
      ['Phone', 'x'.repeat(64)],
    ]
    const screen = ask(...cases.map(([name, password]) => `network ${name}|${password}`))
    expect(screen).toEqual(['1', '1', '0', '0', '1', '0', '0'])
    expect(cases.map(([name, password]) => (networkProblem(name, password) ? '0' : '1'))).toEqual(screen)
  })

  it('makes a twelve-digit password, easy to type on a phone', () => {
    expect(ask('password 00010203040506070809fffe', 'password ffffffffffffffffffffffff')).toEqual(['012345678954', '555555555555'])
    expect(ask('password 0102')).toEqual(['-'])
  })

  it('never goes back to an older version', () => {
    const cases: [string, string, string][] = [
      ['1.23.0', '1.24.0', '1'],
      ['1.24.0', '1.24.0', '0'],
      ['1.24.1', '1.24.0', '0'],
      ['1.30.0', '1.24.0', '0'],
      ['1.9.0', '1.24.0', '1'],
      ['2.0.0', '10.0.0', '1'],
      ['1.24', '1.24.1', '1'],
    ]
    expect(ask(...cases.map(([a, b]) => `older ${a}|${b}`))).toEqual(cases.map(([, , older]) => older))
  })

  it('reads a signature only when it’s all there', () => {
    const sig = 'ab'.repeat(64)
    expect(ask(`hex ${sig}|64`)).toEqual([sig])
    expect(ask(`hex ${sig.toUpperCase()}|64`)).toEqual([sig])
    expect(ask(`hex ${sig.slice(2)}|64`, `hex ${sig}00|64`, `hex ${'zz'.repeat(64)}|64`)).toEqual(['-', '-', '-'])
  })
})

describe.skipIf(!hasCompiler)('screens finding each other on the network', () => {
  const hello = (own: string, board = 'c3-mini', version = '1.27.0') => `ESPER1 ${own} ${board} ${version}`

  it('says hello with its own Wi-Fi’s name, its board and its version', () => {
    expect(ask('hello ESPER-A1B2C3|c3-mini|1.27.0')).toEqual([hello('ESPER-A1B2C3')])
  })

  it('keeps the screens it hears, at the address each hello came from, itself first', () => {
    const out = ask(
      `heard 1000|172.20.10.4|${hello('ESPER-A1B2C3')}`,
      `heard 3000|172.20.10.4|${hello('ESPER-A1B2C3')}`,
      `heard 4000|172.20.10.6|${hello('ESPER-0000AA', 'devkit-30', '1.26.0')}`,
      // Its own hello, back from the network.
      `heard 4000|172.20.10.2|${hello('ESPER-5E1F00')}`,
      'screens 6000',
    )
    expect(out.slice(0, 4)).toEqual(['1', '0', '1', '-1'])
    expect(JSON.parse(out[4]!)).toEqual({
      screens: [
        { own: 'ESPER-5E1F00', address: '172.20.10.2', board: 'c3-mini', version: '1.27.0', heard: 0 },
        { own: 'ESPER-A1B2C3', address: '172.20.10.4', board: 'c3-mini', version: '1.27.0', heard: 3 },
        { own: 'ESPER-0000AA', address: '172.20.10.6', board: 'devkit-30', version: '1.26.0', heard: 2 },
      ],
    })
  })

  it('ignores anything that isn’t a hello, so nothing odd reaches the website', () => {
    const odd = [
      'hello',
      'ESPER1 ESPER-A1B2C3 c3-mini',
      'ESPER1 ESPER-A1B2C3 c3-mini 1.27.0 extra',
      'ESPER1 ESPER-A1B2C3  c3-mini 1.27.0',
      'ESPER2 ESPER-A1B2C3 c3-mini 1.27.0',
      'ESPER1 esper-a1b2c3 c3-mini 1.27.0',
      'ESPER1 ESPER-A1B2CG c3-mini 1.27.0',
      'ESPER1 ESPER-A1B2C3 c3"mini 1.27.0',
      'ESPER1 ESPER-A1B2C3 c3-mini <b>',
      `ESPER1 ESPER-A1B2C3 ${'x'.repeat(16)} 1.27.0`,
    ]
    expect(ask(...odd.map((text) => `heard 1000|172.20.10.4|${text}`))).toEqual(odd.map(() => '-1'))
    expect(ask(`heard 1000|172.20.10.4"|${hello('ESPER-A1B2C3')}`)).toEqual(['-1'])
  })

  it('hears how a screen’s battery is, from its own battery hello, and lists it', () => {
    expect(ask('battery ESPER-A1B2C3|87|0', 'battery ESPER-A1B2C3|100|1', 'battery ESPER-A1B2C3|-1|0', 'battery ESPER-A1B2C3|101|0')).toEqual([
      'ESPER1-BATTERY ESPER-A1B2C3 87 battery',
      'ESPER1-BATTERY ESPER-A1B2C3 100 charging',
      '-',
      '-',
    ])
    const out = ask(
      // Before its first hello it isn't on the list: left out.
      `heard 900|172.20.10.4|ESPER1-BATTERY ESPER-A1B2C3 90 battery`,
      `heard 1000|172.20.10.4|${hello('ESPER-A1B2C3', 't-display', '1.31.0')}`,
      `heard 1000|172.20.10.4|ESPER1-BATTERY ESPER-A1B2C3 87 battery`,
      // From somewhere else: not believed.
      `heard 1000|172.20.10.9|ESPER1-BATTERY ESPER-A1B2C3 5 battery`,
      `heard 1000|172.20.10.6|${hello('ESPER-0000AA', 'devkit-30', '1.26.0')}`,
      // A hello again keeps what it said about its battery.
      `heard 6000|172.20.10.4|${hello('ESPER-A1B2C3', 't-display', '1.31.0')}`,
      'screens 6000',
      `heard 7000|172.20.10.4|ESPER1-BATTERY ESPER-A1B2C3 100 charging`,
      'screens 7000',
    )
    expect(out.slice(0, 6)).toEqual(['-1', '1', '0', '-1', '1', '0'])
    expect(JSON.parse(out[6]!).screens.slice(1)).toEqual([
      { own: 'ESPER-A1B2C3', address: '172.20.10.4', board: 't-display', version: '1.31.0', heard: 0, battery: 87, charging: false },
      { own: 'ESPER-0000AA', address: '172.20.10.6', board: 'devkit-30', version: '1.26.0', heard: 5 },
    ])
    expect(out[7]).toBe('0')
    expect(JSON.parse(out[8]!).screens[1]).toMatchObject({ own: 'ESPER-A1B2C3', battery: 100, charging: true })
  })

  it('ignores a battery hello that isn’t right', () => {
    const odd = ['87 charged', '087 battery', '101 battery', '-1 battery', '8a battery', '87 battery extra', '87']
    const out = ask(
      `heard 1000|172.20.10.4|${hello('ESPER-A1B2C3', 't-display', '1.31.0')}`,
      ...odd.map((tail) => `heard 1000|172.20.10.4|ESPER1-BATTERY ESPER-A1B2C3 ${tail}`),
      'screens 1000',
    )
    expect(out.slice(1, -1)).toEqual(odd.map(() => '-1'))
    expect(JSON.parse(out.at(-1)!).screens[1]).not.toHaveProperty('battery')
  })

  it('forgets a screen not heard for 30 s, and makes room for a new one when full', () => {
    const many = Array.from({ length: 17 }, (_, i) => `heard ${1000 + i}|172.20.10.${10 + i}|${hello(`ESPER-0000${(i + 16).toString(16).toUpperCase()}`)}`)
    const out = ask(...many, 'screens 2000', 'forget 31005', 'forget 40000')
    const listed = (JSON.parse(out[17]!) as { screens: { own: string }[] }).screens.map((item) => item.own)
    expect(listed).toHaveLength(17) // itself and 16 others
    expect(listed).not.toContain('ESPER-000010') // heard first: made room
    expect(listed).toContain('ESPER-000020')
    expect(out.slice(18)).toEqual(['11', '0'])
  })
})

describe('the site’s side', () => {
  it('reads the screen’s own Wi-Fi from its answer over USB, for the card in the box', () => {
    expect(parseOwnWifi('I (11956) wifi: @own ESPER-118AC0 729421011973')).toEqual({ name: 'ESPER-118AC0', password: '729421011973' })
    expect(parseOwnWifi('wifi: @own ESPER-118AC0')).toBeNull()
    expect(parseOwnWifi('wifi: @network none')).toBeNull()
  })

  it('turns what was typed into the screen’s address', () => {
    expect(screenWifiAddress('172.20.10.3')).toBe('http://172.20.10.3/')
    expect(screenWifiAddress(' http://172.20.10.3/ ')).toBe('http://172.20.10.3/')
    expect(screenWifiAddress('https://172.20.10.3')).toBeNull()
    expect(screenWifiAddress('')).toBeNull()
  })

  it('names a linked board’s own Wi-Fi from its MAC, as the screen does', () => {
    expect(ownWifiName('24:6f:28:a1:b2:c3')).toBe('ESPER-A1B2C3')
    expect(ownWifiName('nonsense')).toBeNull()
  })

  it('knows which screens take Wi-Fi updates', () => {
    expect(takesWifiUpdates('1.23.0')).toBe(false)
    expect(takesWifiUpdates(WIFI_UPDATE_VERSION)).toBe(true)
    expect(takesWifiUpdates('1.30.2')).toBe(true)
    // Not known: let the person try; the guide says what to do if nothing happens.
    expect(takesWifiUpdates(null)).toBe(true)
  })

  it('downloads only the player and its signature, and refuses a damaged or unsigned one', async () => {
    const player = new Uint8Array([1, 2, 3, 4])
    const sha256 = createHash('sha256').update(player).digest('hex')
    const signature = 'cd'.repeat(64)
    const asked: string[] = []
    const fetcher = (damaged: boolean, signed = true) =>
      (async (url: string) => {
        asked.push(url)
        if (url.endsWith('.bin')) return new Response(damaged ? new Uint8Array([9, 9, 9, 9]) : player)
        return new Response(
          JSON.stringify({
            name: 'ESPER player',
            version: '1.24.0',
            board: 'devkit-38',
            mediaOffset: 0x1d0000,
            builds: [
              {
                chipFamily: 'ESP32',
                parts: [
                  { path: 'bootloader.bin', offset: 0x1000, size: 1, sha256: '' },
                  { path: 'esper_player.bin', offset: 0x10000, size: player.length, sha256, ...(signed ? { signature } : {}) },
                ],
              },
            ],
          }),
        )
      }) as unknown as typeof fetch

    const got = await loadPlayer('devkit-38', fetcher(false))
    expect(got.version).toBe('1.24.0')
    expect([...got.bytes]).toEqual([...player])
    expect(got.signature).toBe(signature)
    expect(asked.map((url) => url.split('/').pop())).toEqual(['manifest.json', 'esper_player.bin'])
    await expect(loadPlayer('devkit-38', fetcher(true))).rejects.toThrow('damaged')
    await expect(loadPlayer('devkit-38', fetcher(false, false))).rejects.toThrow('signed')
  })
})

describe.skipIf(!hasSigner)('signing an update', () => {
  it('signs as the screen checks: ECDSA P-256 over SHA-256, r then s', () => {
    // The build's signing (firmware/tools/web_firmware.py), with a throwaway key.
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const keyFile = join(work, 'key.pem')
    const playerFile = join(work, 'player.bin')
    writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }))
    const player = new Uint8Array(5000).map((_, i) => (i * 7) & 0xff)
    writeFileSync(playerFile, player)
    const signature = execFileSync(
      'python3',
      [
        '-c',
        [
          'import sys',
          "sys.path.insert(0, 'firmware/tools')",
          'import web_firmware',
          'from cryptography.hazmat.primitives import serialization',
          'key = serialization.load_pem_private_key(open(sys.argv[1], "rb").read(), None)',
          'print(web_firmware.sign(key, open(sys.argv[2], "rb").read()))',
        ].join('\n'),
        keyFile,
        playerFile,
      ],
      { encoding: 'utf8' },
    ).trim()
    expect(signature).toMatch(/^[0-9a-f]{128}$/)
    const ok = (bytes: Uint8Array) => verify('sha256', bytes, { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'hex'))
    expect(ok(player)).toBe(true)
    const changed = player.slice()
    changed[100] ^= 1
    expect(ok(changed)).toBe(false)
  })

  it('builds in a public key the screen can read', () => {
    const header = readFileSync(join(firmware, 'main/update_key.h'), 'utf8')
    const bytes = [...header.matchAll(/0x([0-9a-f]{2})/g)].map((match) => match[1])
    // Uncompressed: 0x04, then X and Y.
    expect(bytes).toHaveLength(65)
    expect(bytes[0]).toBe('04')
  })
})
