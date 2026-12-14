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
  it('turns a LiPo’s voltage into what it has left', () => {
    const at = [4300, 4200, 4100, 4000, 3925, 3850, 3750, 3650, 3575, 3500, 3450, 3400, 3200]
    expect(ask(at.map((mv) => `percent ${mv}`)).map(Number)).toEqual([100, 100, 90, 80, 70, 60, 40, 20, 13, 5, 3, 0, 0])
  })

  it('says nothing when no battery is wired to the pin', () => {
    const out = readings(0, 120, 6000, 0, 0, 0, 0, 0)
    expect(out.every((r) => r.event === 'nothing' && r.mv === 0)).toBe(true)
  })

  it('smooths the readings, and leaves out moves of one percent', () => {
    const out = readings(3900, 3940, 3910, 3895, 3880, 3860)
    expect(out.map((r) => r.mv)).toEqual([3900, 3910, 3910, 3906, 3900, 3890])
    expect(out.map((r) => r.percent)).toEqual([67, 67, 67, 67, 67, 65])
    expect(out.map((r) => r.event)).toEqual(['changed', 'nothing', 'nothing', 'nothing', 'nothing', 'changed'])
  })

  it('says "Battery low" once at 20 %, until it is charging', () => {
    const out = readings(3680, 3660, 3645, 3640, 3635, 3630, 3720)
    expect(out.map((r) => r.percent)).toEqual([26, 26, 24, 22, 22, 20, 34])
    expect(out.map((r) => r.event)).toEqual(['changed', 'nothing', 'changed', 'changed', 'nothing', 'low', 'changed'])
    expect(out.map((r) => r.low)).toEqual([false, false, false, false, false, true, false])
    expect(out.at(-1)?.charging).toBe(true) // jumped up: plugged in
  })

  it('sleeps after 30 s below 3.35 V, not before, and starts the count again if it comes back up', () => {
    expect(readings(3360, 3340, 3330, 3330, 3330, 3330).map((r) => r.event)).toEqual(['low', 'nothing', 'nothing', 'nothing', 'nothing', 'empty'])
    const back = readings(3340, 3340, 3370, 3390, 3390, 3330, 3330, 3330)
    expect(back.map((r) => r.mv)).toEqual([3340, 3340, 3348, 3358, 3366, 3357, 3350, 3345])
    expect(back.some((r) => r.event === 'empty')).toBe(false)
  })

  it('never sleeps or says low while on USB', () => {
    const out = readings(3340, 3420, 3420, 3420, 3420, 3420, 3420)
    expect(out.map((r) => r.charging)).toEqual([false, true, true, true, true, true, true])
    expect(out.some((r) => r.event === 'empty')).toBe(false)
    expect(out.at(-1)?.low).toBe(false)
  })

  it('knows USB is in when the reading jumps or stays above 4.25 V, and out when it drops', () => {
    expect(readings(4300)[0].charging).toBe(true)
    // A T-Display on USB reads up to about 4.75 V (its first reading after a reset, 4734 mV).
    expect(readings(4734)[0]).toMatchObject({ event: 'changed', percent: 100, charging: true })
    // Then it settles at about 4.57 V: still on USB.
    expect(readings(4742, 4570, 4564).map((r) => r.charging)).toEqual([true, true, true])
    expect(readings(3900, 3980, 3990, 3900).map((r) => r.charging)).toEqual([false, true, true, false])
  })

  it('knows it is charging when the voltage climbs steadily for 3 minutes', () => {
    const climbing = Array.from({ length: 20 }, (_, i) => 3800 + i)
    const out = readings(...climbing)
    expect(out.slice(0, 17).some((r) => r.charging)).toBe(false)
    expect(out.at(-1)?.charging).toBe(true)
    // Running down, it never does.
    expect(readings(...Array.from({ length: 30 }, (_, i) => 3800 - i)).some((r) => r.charging)).toBe(false)
  })

  it('keeps counting when the clock wraps round', () => {
    const out = ask(['read 3330 4294960000', 'read 3330 4294970000', 'read 3330 12704', 'read 3330 22704', 'read 3330 32704'])
    expect(out.map((line) => line.split(' ')[0])).toEqual(['low', 'nothing', 'nothing', 'empty', 'empty'])
  })
})
