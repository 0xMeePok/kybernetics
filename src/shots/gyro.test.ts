// @vitest-environment node
/**
 * The gyro maths the player runs for the shot counter (firmware/main/imu_core.c), compiled and
 * run on this computer: how far a reading is tipped from upright, and which side of the picture
 * it says is lower for each way the screen can stand. Skipped where there is no C compiler.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

const firmware = join(process.cwd(), 'firmware')
const hasCompiler = spawnSync('cc', ['--version']).status === 0
const host = join(mkdtempSync(join(tmpdir(), 'esper-imu-')), 'imu_host')

beforeAll(() => {
  if (!hasCompiler) return
  execFileSync('cc', ['-O2', '-Wall', '-Werror', '-I', join(firmware, 'main'), join(firmware, 'test/imu_host.c'), join(firmware, 'main/imu_core.c'), '-lm', '-o', host])
})

const ask = (lines: string[]) => execFileSync(host, { input: lines.join('\n') + '\n', encoding: 'utf8' }).trim().split('\n')

const G = 16384 // 1 g
const FLAT = `0 0 ${G}` // lying chip up, as on the breadboard
const sin = (deg: number) => Math.round(G * Math.sin((deg * Math.PI) / 180))
const cos = (deg: number) => Math.round(G * Math.cos((deg * Math.PI) / 180))

describe.skipIf(!hasCompiler)('the gyro, for the shot counter', () => {
  // `tilt` answers: degrees from upright, the slopes (tan x 256) the picture's right side and its top
  // have dipped, then the same two in degrees. A direction dips when the accelerometer, which reads
  // straight up, points away from it. Lying flat chip up the picture's right is the chip's -Y, and its top
  // (away from the pins) is +X; Z is the way the screen faces.
  it('measures how far it is tipped from lying flat, and which way it went down', () => {
    expect(
      ask([
        `tilt 0 0 ${G} ${FLAT} 0`, // flat
        `tilt 0 ${sin(30)} ${cos(30)} ${FLAT} 0`, // the screen's right side 30° down: tan 30° is 148/256
        `tilt 0 ${-sin(30)} ${cos(30)} ${FLAT} 0`, // its left side
        `tilt ${-sin(30)} 0 ${cos(30)} ${FLAT} 0`, // its top (the edge away from the pins)
        `tilt ${sin(60)} 0 ${cos(60)} ${FLAT} 0`, // its bottom, 60°
        `tilt 0 ${sin(50)} ${cos(50)} ${FLAT} 0`, // past a tip, to the right
      ]),
    ).toEqual(['0 0 0 0 0', '30 148 0 30 0', '30 -148 0 -30 0', '30 0 148 0 30', '60 0 -443 0 -60', '50 305 0 50 0'])
  })

  it('knows which side of the picture is which, however the screen is turned', () => {
    // The same tip, the screen's bottom edge (its pins) going down, for each turn.
    const tip = `${sin(30)} 0 ${cos(30)} ${FLAT}`
    expect(ask([`tilt ${tip} 0`, `tilt ${tip} 1`, `tilt ${tip} 2`, `tilt ${tip} 3`])).toEqual([
      '30 0 -148 0 -30',
      '30 148 0 30 0',
      '30 0 148 0 30',
      '30 -148 0 -30 0',
    ])
    // The right side down, upside down: the picture's left.
    expect(ask([`tilt 0 ${sin(30)} ${cos(30)} ${FLAT} 2`])).toEqual(['30 -148 0 -30 0'])
  })

  it('measures from whatever upright it is given', () => {
    expect(
      ask([
        `tilt ${G} 0 0 ${G} 0 0 0`, // standing up on the screen's pin edge
        `tilt ${cos(20)} ${sin(20)} 0 ${G} 0 0 0`, // turned 20° so the right side dips: the surface stays level
        `tilt 0 2000 16262 0 2000 16262 0`, // upright leaning a little: that's level
      ]),
    ).toEqual(['0 0 0 0 0', '20 93 0 20 0', '0 0 0 0 0'])
  })

  it('ignores readings that are no use: falling, nothing read, or shaken past what it can measure', () => {
    expect(ask([`tilt 0 0 100 ${FLAT} 0`, `tilt 0 0 ${G} 0 0 0 0`, `tilt 32767 32767 0 ${FLAT} 0`, `tilt 0 ${G} ${G} ${FLAT} 0`])).toEqual([
      'none',
      'none',
      'none',
      '45 256 0 45 0', // 1.4 g: still fine
    ])
  })

  // `place PLACE TURN AX AY AZ` answers how far it's tipped the way that counts there, then the slopes.
  // On your head (forehead, left side, right side), upright is the screen standing with its picture's top
  // up (+X), facing out.
  it('lying flat, counts a tip any way', () => {
    expect(ask([`place 0 0 0 ${sin(30)} ${cos(30)}`, `place 0 0 ${sin(50)} 0 ${cos(50)}`])).toEqual(['30 148 0', '50 0 -305'])
  })

  it('on your forehead, counts only your head going back, not nods, turns or leaning sideways', () => {
    expect(
      ask([
        `place 1 0 ${cos(50)} 0 ${sin(50)}`, // head back 50°: the screen faces up
        `place 1 0 ${cos(50)} 0 ${-sin(50)}`, // a nod forward
        `place 1 0 ${cos(50)} ${sin(50)} 0`, // leaning sideways
        `place 1 0 ${G} 0 0`, // looking ahead (a turn of the head changes nothing it can feel)
      ]),
    ).toEqual(['50 0 305', '0 0 -305', '0 305 0', '0 0 0'])
  })

  it('on the left side of your head, counts your head going back: the picture turns, its right side going down', () => {
    expect(
      ask([
        `place 2 0 ${cos(50)} ${sin(50)} 0`, // head back 50°: your face, on the picture's left, rises
        `place 2 0 ${cos(50)} ${-sin(50)} 0`, // a nod forward
        `place 2 0 ${cos(50)} 0 ${sin(50)}`, // leaning your head to that side: the screen faces up
        `place 2 0 ${G} 0 0`, // looking ahead
        `place 2 1 ${sin(50)} ${-cos(50)} 0`, // head back, the screen worn sideways, pins on the right
      ]),
    ).toEqual(['50 305 0', '0 -305 0', '0 0 305', '0 0 0', '50 305 0'])
  })

  it('on the right side of your head, counts your head going back: the picture’s left side going down', () => {
    expect(
      ask([
        `place 3 0 ${cos(50)} ${-sin(50)} 0`, // head back 50°: your face, on the picture's right, rises
        `place 3 0 ${cos(50)} ${sin(50)} 0`, // a nod forward
        `place 3 0 ${cos(50)} 0 ${-sin(50)}`, // leaning your head the other way
      ]),
    ).toEqual(['50 -305 0', '0 305 0', '0 0 -305'])
  })

  it('tips at 45°, and comes back below 30°, wherever it goes', () => {
    for (const place of [0, 1, 2, 3]) {
      expect(ask([`tipped 44 0 ${place}`, `tipped 45 0 ${place}`, `tipped 31 1 ${place}`, `tipped 30 1 ${place}`])).toEqual(['0', '1', '1', '0'])
    }
  })

  it('says how far the screen faces up or down, for the guessing game', () => {
    expect(ask([`facing ${G} 0 0`, `facing 0 0 ${G}`, `facing 0 0 ${-G}`, `facing ${cos(30)} 0 ${sin(30)}`, `facing ${cos(50)} 0 ${-sin(50)}`, 'facing 0 0 100'])).toEqual([
      '0', // upright on a forehead
      '90', // lying on the table, face up
      '-90',
      '30', // tipped back: towards a pass
      '-50', // tipped forward: a got-it
      'none',
    ])
  })

  it('reads the chip’s registers and names it', () => {
    expect(ask(['unpack 40 00 FF 38 00 05 0C 80 FF FF 00 41 80 00'])).toEqual(['16384 -200 5 3200 -1 65 -32768'])
    expect(ask(['name 71', 'name 70', 'name 73', 'name 68', 'name 12'])).toEqual(['MPU-9250', 'MPU-6500', 'MPU-9255', 'MPU-6050', 'MPU (unknown kind)'])
  })

  it('turns a gyro board laid a quarter turn round from the screen, as on the T-Display', () => {
    // Its Y points to the picture's bottom, so a screen standing upright reads -1 g on Y and comes
    // out +1 g on X, the picture's top.
    expect(ask(['turn 0 -16384 0 0 0 0'])).toEqual(['16384 0 0 0 0 0'])
    // Its X points to the picture's left.
    expect(ask(['turn 16384 0 0 0 0 0'])).toEqual(['0 16384 0 0 0 0'])
    expect(ask(['turn 1 2 3 4 5 6'])).toEqual(['-2 1 3 -5 4 6'])
    expect(ask(['turn 0 -32768 0 0 -32768 0'])).toEqual(['32767 0 0 32767 0 0'])
  })
})
