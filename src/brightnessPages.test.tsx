// @vitest-environment happy-dom
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import App from './App.tsx'
import { pageLoaded } from './pageLoaded.ts'

let root: Root | null = null

beforeEach(() => {
  document.body.innerHTML = ''
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  if (root) {
    act(() => root?.unmount())
    root = null
  }
  window.history.replaceState(null, '', '/pictures')
})

async function mountAt(path: string) {
  window.history.replaceState(null, '', path)
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root?.render(<App />))
  await pageLoaded()
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
}

describe('Brightness', () => {
  it.each(['/pictures', '/screens', '/shots', '/forehead', '/bottle', '/proximity'])('%s has a brightness slider, kept per page', async (path) => {
    localStorage.setItem(`kybernetics:brightness:${path.slice(1)}`, '35')
    await mountAt(path)
    const panel = document.querySelector('section[aria-label="Brightness"]')
    expect(panel).not.toBeNull()
    expect(panel!.querySelector<HTMLInputElement>('input[type="range"]')!.value).toBe('35')
  })

  it('leaves the Text page to its designs’ own brightness', async () => {
    await mountAt('/text')
    expect(document.querySelector('section[aria-label="Brightness"]')).toBeNull()
    expect(document.body.textContent).toContain('Brightness')
  })
})
