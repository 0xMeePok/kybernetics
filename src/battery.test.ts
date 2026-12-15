// @vitest-environment node
/**
 * The T-Display's battery (firmware/main/battery_core.c), compiled and run on this computer: the
 * percent a reading means, smoothed and steady, when it's on USB, when it says "Battery low", and
 * when it sleeps to protect the cell. Skipped where there is no C compiler.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

const firmware = join(process.cwd(), 'firmware')
const hasCompiler = spawnSync('cc', ['--version']).status === 0
const host = join(mkdtempSync(join(tmpdir(), 'esper-battery-')), 'battery_host')

beforeAll(() => {
  if (!hasCompiler) return
  execFileSync('cc', ['-O2', '-Wall', '-Werror', '-I', join(firmware, 'main'), join(firmware, 'test/battery_host.c'), join(firmware, 'main/battery_core.c'), '-o', host])
})

const ask = (lines: string[]) => execFileSync(host, { input: lines.join('\n') + '\n', encoding: 'utf8' }).trim().split('\n')

type Reading = { event: string; percent: number; mv: number; charging: boolean; low: boolean }

/** Readings of these mV, one every 10 s from a fresh start. */
function readings(...mv: number[]): Reading[] {
  return ask(mv.map((value, i) => `read ${value} ${i * 10000}`)).map((line) => {
    const [event, percent, smooth, charging, low] = line.split(' ')
    return { event, percent: Number(percent), mv: Number(smooth), charging: charging === '1', low: low === '1' }
  })
}

describe.skipIf(!hasCompiler)('the battery', () => {
  it('turns the voltage the running board reads into what the battery has left', () => {
    // 4.12 V is a full battery running the board (measured: 4.14 V on its own); the rest of a LiPo's
    // curve is 20 mV lower than at rest, for the board's draw.
    const at = [4200, 4120, 4050, 3980, 3905, 3830, 3730, 3630, 3555, 3480, 3430, 3380, 3200]
    expect(ask(at.map((mv) => `percent ${mv}`)).map(Number)).toEqual([100, 100, 90, 80, 70, 60, 40, 20, 13, 5, 3, 0, 0])
  })

  it('says nothing when no battery is wired to the pin', () => {
    const out = readings(0, 120, 6000, 0, 0, 0, 0, 0)
    expect(out.every((r) => r.event === 'nothing' && r.mv === 0)).toBe(true)
  })

  it('smooths the readings, and leaves out moves of one percent', () => {
    const out = readings(3900, 3940, 3910, 3895, 3880, 3860)
    expect(out.map((r) => r.mv)).toEqual([3900, 3910, 3910, 3906, 3900, 3890])
    expect(out.map((r) => r.percent)).toEqual([69, 71, 71, 71, 69, 69])
    expect(out.map((r) => r.event)).toEqual(['changed', 'changed', 'nothing', 'nothing', 'changed', 'nothing'])
  })

  it('says "Battery low" once at 20 %, until it is on USB', () => {
    const out = readings(3660, 3640, 3625, 3615, 3610, 3600, 4520)
    expect(out.map((r) => r.percent)).toEqual([26, 26, 24, 22, 20, 20, 100])
    expect(out.map((r) => r.event)).toEqual(['changed', 'nothing', 'changed', 'changed', 'low', 'nothing', 'changed'])
    expect(out.map((r) => r.low)).toEqual([false, false, false, false, true, true, false])
    expect(out.at(-1)?.charging).toBe(true)
  })

  it('sleeps after 30 s below 3.35 V, not before, and starts the count again if it comes back up', () => {
    expect(readings(3360, 3340, 3330, 3330, 3330, 3330).map((r) => r.event)).toEqual(['low', 'nothing', 'nothing', 'nothing', 'nothing', 'empty'])
    const back = readings(3340, 3340, 3370, 3390, 3390, 3330, 3330, 3330)
    expect(back.map((r) => r.mv)).toEqual([3340, 3340, 3348, 3358, 3366, 3357, 3350, 3345])
    expect(back.some((r) => r.event === 'empty')).toBe(false)
  })

  it('never sleeps or says low while on USB', () => {
    const out = readings(3340, 4520, 4520, 4520, 4520, 4520, 4520)
    expect(out.map((r) => r.charging)).toEqual([false, true, true, true, true, true, true])
    expect(out.some((r) => r.event === 'empty')).toBe(false)
    expect(out.at(-1)?.low).toBe(false)
  })

  it('is on USB above 4.35 V, where a LiPo never is, until it reads under 4.30 V', () => {
    expect(readings(4400)[0].charging).toBe(true)
    expect(readings(4200)[0].charging).toBe(false)
    // A T-Display on USB reads up to about 4.75 V just after a reset, then about 4.57 V.
    expect(readings(4742, 4570, 4564).map((r) => r.charging)).toEqual([true, true, true])
    expect(readings(4520, 4320, 4290).map((r) => r.charging)).toEqual([true, true, false])
    // Unplugged with a full battery: straight to 4.12 V, 100 %.
    expect(readings(4570, 4120, 4118).map((r) => [r.charging, r.mv, r.percent])).toEqual([
      [true, 4570, 100],
      [false, 4120, 100],
      [false, 4120, 100],
    ])
  })

  it('never takes the wobble of a nearly flat battery for USB (it ended a timed run early)', () => {
    const out = readings(3420, 3360, 3440, 3380, 3450, 3390)
    expect(out.some((r) => r.charging)).toBe(false)
    // Jumps up and down of 60 to 90 mV between readings, as under the stress load.
    expect(readings(3900, 3980, 3990, 3900, 3960).some((r) => r.charging)).toBe(false)
  })

  it('keeps counting when the clock wraps round', () => {
    const out = ask(['read 3330 4294960000', 'read 3330 4294970000', 'read 3330 12704', 'read 3330 22704', 'read 3330 32704'])
    expect(out.map((line) => line.split(' ')[0])).toEqual(['low', 'nothing', 'nothing', 'empty', 'empty'])
  })
})
