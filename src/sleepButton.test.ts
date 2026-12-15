// @vitest-environment node
/**
 * The T-Display's sleep button (firmware/main/power_core.c), compiled and run on this computer:
 * held 2 seconds it puts the board to sleep, and the press that woke it doesn't send it straight
 * back. Skipped where there is no C compiler.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

const firmware = join(process.cwd(), 'firmware')
const hasCompiler = spawnSync('cc', ['--version']).status === 0
const host = join(mkdtempSync(join(tmpdir(), 'esper-power-')), 'power_host')

beforeAll(() => {
  if (!hasCompiler) return
  execFileSync('cc', ['-O2', '-Wall', '-Werror', '-I', join(firmware, 'main'), join(firmware, 'test/power_host.c'), join(firmware, 'main/power_core.c'), '-o', host])
})

const ask = (lines: string[]) => execFileSync(host, { input: lines.join('\n') + '\n', encoding: 'utf8' }).trim().split('\n')

describe.skipIf(!hasCompiler)('the sleep button', () => {
  it('sleeps once a press has been held 2 seconds, and not before', () => {
    expect(ask(['up 0', 'down 100', 'down 1000', 'down 2099', 'down 2100'])).toEqual(['-', '-', '-', '-', 'sleep'])
  })

  it('ignores short presses', () => {
    expect(ask(['up 0', 'down 100', 'down 1500', 'up 1600', 'down 1700', 'down 3000', 'up 3100'])).toEqual(['-', '-', '-', '-', '-', '-', '-'])
  })

  it('counts a press only once, until it is let go', () => {
    expect(ask(['up 0', 'down 0', 'down 2000', 'down 5000', 'down 9000', 'up 9100', 'down 9200', 'down 11200'])).toEqual([
      '-',
      '-',
      'sleep',
      '-',
      '-',
      '-',
      '-',
      'sleep',
    ])
  })

  it('does not go back to sleep on the press that woke it, however long it is held', () => {
    expect(ask(['start', 'down 0', 'down 2500', 'down 6000', 'up 6100', 'down 6200', 'down 8200'])).toEqual(['ok', '-', '-', '-', '-', '-', 'sleep'])
  })

  it('starts the count again when the button bounces', () => {
    expect(ask(['up 0', 'down 0', 'up 1900', 'down 1950', 'down 3900', 'down 3950'])).toEqual(['-', '-', '-', '-', '-', 'sleep'])
  })

  it('keeps counting when the clock wraps round', () => {
    expect(ask(['up 4294966000', 'down 4294966296', 'down 999', 'down 1000'])).toEqual(['-', '-', '-', 'sleep'])
  })
})
