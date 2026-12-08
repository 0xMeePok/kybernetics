// @vitest-environment happy-dom
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import App from './App.tsx'
import { fakeScreenWifi } from './flash/fakeScreenWifi.ts'
import { setScreenWifi } from './flash/screenWifi.ts'
import { resetLinked } from './link/linked.ts'
import { ownWifisNow, rememberOwnWifi, resetOwnWifis } from './link/ownWifi.ts'

let root: Root | null = null

beforeEach(() => {
  document.body.innerHTML = ''
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  resetLinked()
  resetOwnWifis()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  setScreenWifi(null)
  if (root) {
    act(() => root?.unmount())
    root = null
  }
  window.history.replaceState(null, '', '/pictures')
})

async function mount() {
  window.history.replaceState(null, '', '/wifi')
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root?.render(<App />))
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
}

function button(name: string, within: ParentNode = document): HTMLButtonElement {
  const found = [...within.querySelectorAll('button')].find((item) => item.textContent?.trim() === name)
  if (!found) throw new Error(`no button "${name}"`)
  return found
}

async function click(element: HTMLElement) {
  await act(async () => element.click())
}

async function type(label: string, value: string) {
  const field = [...document.querySelectorAll('label')].find((item) => item.textContent?.startsWith(label))?.querySelector('input')
  if (!field) throw new Error(`no field "${label}"`)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function cards(): string[] {
  return [...document.querySelectorAll('.wifi-card h3')].map((item) => item.textContent ?? '')
}

describe('Wi-Fi page', () => {
  it('is in the navbar, next to Boards', async () => {
    await mount()
    const links = [...document.querySelectorAll<HTMLAnchorElement>('.subtabs a')].map((item) => item.textContent)
    expect(links).toEqual(['boards', 'wi-fi', 'proximity', 'update'])
    expect(document.body.textContent).toContain('None yet.')
  })

  it('keeps the Wi-Fi of a screen it connects to over that Wi-Fi, with a QR code to join it again', async () => {
    fakeScreenWifi({ own: 'ESPER-118AC0', password: '729421011973' })
    await mount()
    expect(cards()).toEqual(['ESPER-118AC0'])
    const card = document.querySelector('.wifi-card')!
    expect(card.textContent).toContain('729421011973')
    expect(card.querySelector('svg[aria-label="QR code to join ESPER-118AC0"] path')?.getAttribute('d')).toMatch(/^M4 4h7v1h-7z/)
  })

  it('keeps one typed from its card, and refuses what isn’t one', async () => {
    await mount()
    await type('Wi-Fi name', 'Home')
    await type('Password', '729421011973')
    await click(button('Keep it'))
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('ESPER-A1B2C3')
    await type('Wi-Fi name', ' esper-49f5c0 ')
    await click(button('Keep it'))
    expect(cards()).toEqual(['ESPER-49F5C0'])
    expect(ownWifisNow()).toEqual([{ name: 'ESPER-49F5C0', password: '729421011973' }])
  })

  it('forgets one after asking', async () => {
    rememberOwnWifi({ name: 'ESPER-49F5C0', password: '729421011973' })
    await mount()
    await click(button('Forget'))
    await click(button('Forget it'))
    expect(cards()).toEqual([])
    expect(ownWifisNow()).toEqual([])
  })
})
