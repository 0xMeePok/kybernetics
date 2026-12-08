// @vitest-environment happy-dom
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import type { UploadRecord } from './uploadsDb.ts'
import { pageLoaded } from './pageLoaded.ts'

// The uploads you saved, as the Pictures page keeps them.
const uploads = vi.hoisted(() => ({ list: [] as UploadRecord[] }))
vi.mock('./uploadsDb.ts', async (load) => ({
  ...(await load<typeof import('./uploadsDb.ts')>()),
  listUploads: async () => uploads.list,
}))

let root: Root | null = null

beforeEach(() => {
  document.body.innerHTML = ''
  globalThis.indexedDB = new IDBFactory()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.history.replaceState(null, '', '/')
  localStorage.clear()
  uploads.list = []
  // Every card counts as on screen.
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      seen: (entries: { isIntersecting: boolean }[]) => void
      constructor(seen: (entries: { isIntersecting: boolean }[]) => void) {
        this.seen = seen
      }
      observe() {
        this.seen([{ isIntersecting: true }])
      }
      disconnect() {}
    },
  )
})

afterEach(() => {
  if (root) {
    act(() => root?.unmount())
    root = null
  }
  vi.useRealTimers()
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/pictures')
  localStorage.clear()
  delete document.documentElement.dataset.theme
})

async function settle(ms = 50) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

async function mount() {
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root?.render(<App />))
  await pageLoaded()
  await settle()
  return container
}

async function click(element: Element) {
  await act(async () => (element as HTMLElement).click())
  await settle()
}

const showing = (container: ParentNode) => container.querySelector('.home-chips [aria-pressed="true"]')?.textContent
const caption = (container: ParentNode) => [...container.querySelectorAll('.home-caption span')].map((item) => item.textContent)
const chip = (container: ParentNode, name: string) =>
  [...container.querySelectorAll('.home-chip')].find((item) => item.textContent === name)!

describe('Home page', () => {
  it('says hello, and opens every page from its cards and the dock', async () => {
    const container = await mount()
    expect(container.querySelector('h1')?.textContent).toBe('make this keychain an accessory that')
    expect(container.querySelector('.home-hello')?.textContent).toBe('hello!')
    expect(container.querySelector('.home-benefits')?.textContent).toBe('benefits, aids and adds fun :3')
    expect(container.querySelector('.brand')?.textContent).toBe('Kybernetics')
    expect(container.querySelector('.home-section__meta')?.textContent).toBe('8 things · show / play / link')
    expect(container.querySelector('.dock [aria-current="page"]')?.textContent).toBe('index')
    expect([...container.querySelectorAll('.home-card')].map((card) => card.getAttribute('href'))).toEqual([
      '/pictures',
      '/screens',
      '/text',
      '/shots',
      '/forehead',
      '/bottle',
      '/boards',
      '/proximity',
    ])

    // Each card plays its page's screen; Boards and Proximity play wide pixel scenes instead.
    const cards = [...container.querySelectorAll('.home-card')]
    expect(cards.every((card) => card.querySelector('.home-thumb .home-thumb__screen, .home-thumb .home-thumb__scene'))).toBe(true)
    expect(container.querySelector('.home-card[href="/boards"] .home-thumb__scene')?.getAttribute('aria-label')).toBe(
      'One board sending a picture to the others by radio',
    )
    expect(container.querySelector('.home-card[href="/proximity"] .home-thumb__scene')?.getAttribute('width')).toBe('96')
    expect(container.querySelector('.home-card[href="/proximity"]')?.textContent).toContain('How near other linked Kybernetics are.')
    // The Screens card shows the callout.
    expect(container.querySelector('.home-card[href="/screens"] .home-thumb [role="img"]')?.getAttribute('aria-label')).toMatch(/^Callout/)
    expect(container.textContent).not.toMatch(/1\.9|inch|ESP32/)
    expect(container.querySelector('.home-card[href="/forehead"] .home-thumb__screen')?.getAttribute('style')).toContain('width: 218px')

    await click(container.querySelector('.home-card[href="/forehead"]')!)
    expect(window.location.pathname).toBe('/forehead')
    expect(container.querySelector('h1')?.textContent).toBe('Forehead')
  })

  it('shows each thing the screen can do in turn, turning the screen for the sideways ones', async () => {
    // Fake clocks that still move on their own, so waiting for the page to settle works.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const container = await mount()
    expect(showing(container)).toBe('clock')
    expect(caption(container)).toEqual(['Digital clock', '170 × 320'])
    expect(container.querySelector('.home-screen')?.getAttribute('href')).toBe('/screens')

    await act(async () => {
      vi.advanceTimersByTime(5000)
    })
    expect(showing(container)).toBe('pictures')
    await act(async () => {
      vi.advanceTimersByTime(5000)
    })
    expect(showing(container)).toBe('text')
    expect(caption(container)).toEqual(['Sign', 'on its side · 320 × 170'])
    vi.useRealTimers()

    await click(chip(container, 'forehead'))
    expect(caption(container)).toEqual(['Forehead', 'on its side · 320 × 170'])
    expect(container.querySelector('.home-now')?.textContent).toBe('now showing: a word for your friends to describe')
    expect(container.querySelector('.home-screen')?.getAttribute('href')).toBe('/forehead')
  })

  it('hangs the screen off a keychain, or puts it on someone: hairclip, name tag, or shot counter', async () => {
    const container = await mount()
    const frame = container.querySelector('.home-frame')!
    const wearable = () => container.querySelector<HTMLElement>('.home-wearable')!.style.transform
    expect(frame.getAttribute('data-wear')).toBe('keychain')
    expect(frame.querySelectorAll('.home-chain g').length).toBeGreaterThan(150)
    expect(frame.querySelector('svg.home-ring')).not.toBeNull()
    expect(frame.querySelector('canvas.home-person')?.getAttribute('width')).toBe('88')
    expect(wearable()).toBe('')
    expect(container.querySelector('.home-wear')).toBeNull()

    // Pictures: on its side, clipped into her hair.
    await click(chip(container, 'pictures'))
    expect(frame.getAttribute('data-wear')).toBe('hairclip')
    expect(caption(container)).toEqual(['Your picture', 'on its side · 320 × 170'])
    expect(wearable()).toMatch(/^translate\(.+\) rotate\(-8deg\) scale\(0\.25\d\)$/)
    // The sign too.
    await click(chip(container, 'text'))
    expect(frame.getAttribute('data-wear')).toBe('hairclip')
    // The callout as a name tag on the host's chest, on its side.
    await click(chip(container, 'callout'))
    expect(frame.getAttribute('data-wear')).toBe('nametag')
    expect(caption(container)).toEqual(['Callout', 'on its side · 320 × 170'])
    expect(wearable()).toMatch(/rotate\(-3deg\) scale\(0\.28\d\)$/)
    // The shot counter on the side of his head, on its side, as he knocks them back.
    await click(chip(container, 'shots'))
    expect(frame.getAttribute('data-wear')).toBe('shots')
    expect(caption(container)).toEqual(['Shot counter', 'on its side · 320 × 170'])
    expect(frame.querySelectorAll('canvas.home-person--guy')).toHaveLength(3)
    // Everything else hangs.
    for (const other of ['clock', 'forehead', 'bottle', 'proximity']) {
      await click(chip(container, other))
      expect(frame.getAttribute('data-wear')).toBe('keychain')
    }
  })

  it('stays put when paused', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const container = await mount()
    await click(chip(container, 'pause'))
    expect(chip(container, 'play').getAttribute('aria-pressed')).toBe('true')
    await act(async () => {
      vi.advanceTimersByTime(20000)
    })
    expect(showing(container)).toBe('clock')
  })

  it('shows your newest upload on the pictures slide, or a place for one', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:newest', revokeObjectURL: () => {} }))
    const container = await mount()
    await click(chip(container, 'pictures'))
    expect(container.querySelector('.home-screen__empty')?.textContent).toBe('Your pictureor GIF here')

    uploads.list = [{ id: 'a', name: 'koi.gif', type: 'image/gif', blob: new Blob(['gif'], { type: 'image/gif' }), createdAt: 1 }]
    await click(chip(container, 'clock'))
    await click(chip(container, 'pictures'))
    await settle(100)
    expect(container.querySelector<HTMLImageElement>('.home-screen img')?.getAttribute('src')).toBe('blob:newest')
  })

  it('switches to dark paper and remembers it', async () => {
    const container = await mount()
    const toggle = container.querySelector('.theme-toggle')!
    expect(document.documentElement.dataset.theme).toBe('light')
    await click(toggle)
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(localStorage.getItem('kybernetics:theme')).toBe('dark')
  })
})
