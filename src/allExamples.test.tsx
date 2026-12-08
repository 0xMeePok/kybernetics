// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import { CALLOUT_DEFAULT, calloutText, calloutVersion, resetCalloutText } from './callout.ts'
import { usesTwelveHourClock } from './clock.ts'
import BoardScreen from './components/BoardScreen.tsx'
import ClockPreview from './components/ClockPreview.tsx'
import ExamplesSection from './components/ExamplesSection.tsx'
import type { ViewportState } from './components/viewportState.ts'
import { examples } from './examples.ts'
import { assetIdentity } from './flash/onScreen.ts'
import { showExample } from './preview.ts'
import { screenFor } from './screens.ts'
import { pageLoaded } from './pageLoaded.ts'

function asset(name: string) {
  return join(process.cwd(), 'public', 'examples', name)
}

const FORBIDDEN = /\b(chip|flash size|pinout|spi|voltage|gpio|ili9341|st7789)\b/i

let root: Root | null = null

beforeEach(() => {
  document.body.innerHTML = ''
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  resetCalloutText()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // The examples are on the Screens page.
  window.history.replaceState(null, '', '/screens')
})

afterEach(() => {
  if (root) {
    act(() => root?.unmount())
    root = null
  }
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/pictures')
})

async function mountApp() {
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(<App />)
  })
  await pageLoaded()
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  return container
}

async function click(element: Element | null | undefined) {
  if (!element) throw new Error('missing element')
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

async function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function row(container: ParentNode, title: string) {
  return [...container.querySelectorAll('[role="radio"]')].find((node) => node.textContent?.includes(title))
}

describe('example picker', () => {
  it('lists the clock and the callout, in that order, with their copy', () => {
    expect(examples.map((example) => [example.title, example.kind])).toEqual([
      ['Digital clock', 'clock'],
      ['Callout', 'callout'],
    ])
    const html = renderToStaticMarkup(<ExamplesSection selectedId={null} statusFor={() => null} onSelect={() => {}} />)
    expect(html.match(/role="radio"/g)).toHaveLength(2)
    expect(html.match(/tabindex="0"/g)).toHaveLength(1)
    expect(html).not.toMatch(FORBIDDEN)
    for (const example of examples) {
      expect(html).toContain(`src="${example.thumbnail}"`)
      const svg = readFileSync(asset(example.thumbnail.replace('/examples/', '')), 'utf8')
      expect(svg).toContain('<svg')
      expect(svg).not.toContain('<script')
    }
  })

  it('shows each example straight away, drawn to the screen', async () => {
    const runs: Array<{ id: string | null; state: ViewportState }> = []
    for (const example of examples) await showExample(example.id, null, (id, state) => runs.push({ id, state }))
    expect(runs).toEqual([
      { id: 'digital-clock', state: { status: 'layout', layout: 'clock' } },
      { id: 'callout', state: { status: 'layout', layout: 'callout' } },
    ])
  })
})

describe('Digital clock', () => {
  it('follows the locale: AM/PM on 12-hour, seconds on 24-hour', () => {
    expect(usesTwelveHourClock('en-US')).toBe(true)
    expect(usesTwelveHourClock('en-GB')).toBe(false)
  })

  it('draws at the screen size, ticks, and stops ticking when it goes', async () => {
    // happy-dom has no 2D canvas: a stand-in that takes the pixels.
    const putImageData = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ putImageData } as never)
    vi.stubGlobal(
      'ImageData',
      class {
        width: number
        height: number
        data: Uint8ClampedArray
        constructor(width: number, height: number) {
          this.width = width
          this.height = height
          this.data = new Uint8ClampedArray(width * height * 4)
        }
      },
    )
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => root?.render(<ClockPreview width={170} height={320} />))
    const canvas = container.querySelector('canvas')!
    expect([canvas.width, canvas.height]).toEqual([170, 320])
    expect(vi.getTimerCount()).toBe(1)
    expect(putImageData).toHaveBeenCalledTimes(1)
    await act(async () => vi.advanceTimersByTime(500))
    expect(putImageData).toHaveBeenCalledTimes(3)
    await act(async () => root?.unmount())
    root = null
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('Callout', () => {
  it('starts with a sample name and description, and changes version with the words', () => {
    expect(calloutText()).toEqual(CALLOUT_DEFAULT)
    const before = assetIdentity({ kind: 'example', id: 'callout' }, null)
    expect(before?.version).toBe(calloutVersion())
    expect(assetIdentity({ kind: 'example', id: 'digital-clock' }, null)?.version).toBe('')
  })
})

describe('examples on the page', () => {
  it('selects each example and previews it on the screen', async () => {
    const container = await mountApp()
    for (const example of examples) {
      await click(row(container, example.title))
      const selected = container.querySelector('[role="radio"][aria-checked="true"]')
      expect(selected?.textContent).toContain(example.title)
      // Picked, not sent: it reads "Selected" until it is flashed.
      expect(selected?.textContent).toContain('Selected')
      expect(selected?.textContent).not.toContain('On the screen')
      const screen = screenFor('1.9')
      const viewport = container.querySelector('.viewport')
      expect(viewport?.getAttribute('style')).toContain(`width: ${screen.width}px`)
      expect(viewport?.getAttribute('style')).toContain(`height: ${screen.height}px`)
      expect(viewport?.querySelector('canvas.example-canvas')).toBeTruthy()
    }
    expect(container.textContent).not.toMatch(FORBIDDEN)
  })

  it('takes a name and description for the callout, and shows them on the screen as you type', async () => {
    const container = await mountApp()
    expect(container.querySelector('.callout-fields')).toBeNull()
    await click(row(container, 'Callout'))
    const [name] = container.querySelectorAll<HTMLInputElement>('.callout-fields input')
    const description = container.querySelector<HTMLTextAreaElement>('.callout-fields textarea')!
    expect(name?.value).toBe(CALLOUT_DEFAULT.name)
    await type(name!, 'Ashley')
    await type(description, 'Bar manager. Birthdays are on me.')
    expect(calloutText()).toEqual({ name: 'Ashley', description: 'Bar manager. Birthdays are on me.' })
    expect(JSON.parse(localStorage.getItem('kybernetics:callout')!)).toEqual(calloutText())
    expect(container.querySelector('.viewport canvas')?.getAttribute('aria-label')).toBe('Callout: Ashley. Bar manager. Birthdays are on me.')
    await click(row(container, 'Digital clock'))
    expect(container.querySelector('.callout-fields')).toBeNull()
  })

  it('moves between rows with the arrow keys and selects with Enter', async () => {
    const container = await mountApp()
    const rows = [...container.querySelectorAll<HTMLElement>('[role="radio"].example-row')]
    rows[0]?.focus()
    await act(async () => {
      rows[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(document.activeElement).toBe(rows[1])
    await act(async () => {
      rows[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(rows[1]?.getAttribute('aria-checked')).toBe('true')
    expect(container.querySelector('.viewport canvas[aria-label^="Callout"]')).toBeTruthy()
  })

  it('previews each example inside the bezel at the screen size', () => {
    const screen = screenFor('1.9')
    for (const layout of ['clock', 'callout'] as const) {
      const html = renderToStaticMarkup(<BoardScreen screen={screen} state={{ status: 'layout', layout }} />)
      expect(html).toContain(`width:${screen.width}px`)
      expect(html).toContain('data-state="layout"')
      expect(html).not.toContain('Nothing on the screen yet.')
    }
  })
})
