// @vitest-environment happy-dom
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import { CALLOUT_DEFAULT, PICTURE_ERRORS, QR_ERRORS, calloutPictureNow, calloutQr, resetCalloutText } from './callout.ts'
import { readCalloutPicture } from './calloutPictureDb.ts'
import { pageLoaded } from './pageLoaded.ts'

let root: Root | null = null

beforeEach(() => {
  document.body.innerHTML = ''
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  resetCalloutText()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // happy-dom can't decode pictures: a stand-in.
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => ({ width: 300, height: 200, close() {}, size: blob.size }))
  // The callout is on the Screens page.
  window.history.replaceState(null, '', '/screens')
})

afterEach(() => {
  if (root) {
    act(() => root?.unmount())
    root = null
  }
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/pictures')
})

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0))
const chunk = (type: string, length = 0) => [0, 0, 0, length, ...ascii(type), ...Array<number>(length).fill(0), 0, 0, 0, 0]
const STILL_PNG = new Uint8Array([...PNG_SIGNATURE, ...chunk('IHDR', 13), ...chunk('IDAT', 4), ...chunk('IEND')])
const GIF = new Uint8Array([...ascii('GIF89a'), 1, 0, 1, 0])

describe('the callout fields on the page', () => {
  async function mountCallout() {
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => root?.render(<App />))
    await pageLoaded()
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)))
    const row = [...container.querySelectorAll('[role="radio"]')].find((node) => node.textContent?.includes('Callout'))!
    await act(async () => {
      row.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    return container
  }

  async function type(field: HTMLInputElement, value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  async function pick(input: HTMLInputElement, file: File) {
    await act(async () => {
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      input.dispatchEvent(new Event('change', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
  }

  const label = (container: HTMLElement) => container.querySelector('.viewport canvas')?.getAttribute('aria-label')

  it('turns the QR code on, checks the link as you type, and draws the code only for a good link', async () => {
    const container = await mountCallout()
    const toggle = container.querySelector<HTMLInputElement>('.callout-fields input[type="checkbox"]')!
    expect(toggle.checked).toBe(false)
    expect(container.querySelector('.callout-fields input[type="url"]')).toBeNull()
    await act(async () => toggle.click())
    expect(calloutQr().on).toBe(true)
    const link = container.querySelector<HTMLInputElement>('.callout-fields input[type="url"]')!
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(QR_ERRORS.empty)
    await type(link, 'not a link')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(QR_ERRORS.invalid)
    expect(link.getAttribute('aria-invalid')).toBe('true')
    expect(label(container)).not.toContain('QR code')
    await type(link, 'kybernetics.vercel.app')
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.textContent).toContain('Phones that scan it open https://kybernetics.vercel.app')
    expect(label(container)).toContain('QR code for https://kybernetics.vercel.app.')
    expect(JSON.parse(localStorage.getItem('kybernetics:callout-qr')!)).toEqual({ on: true, link: 'kybernetics.vercel.app' })
    await act(async () => toggle.click())
    expect(label(container)).toBe(`Callout: ${CALLOUT_DEFAULT.name}. ${CALLOUT_DEFAULT.description}`)
  })

  it('takes a still picture, says no to a GIF, and can take the picture off again', async () => {
    const container = await mountCallout()
    const input = container.querySelector<HTMLInputElement>('[data-testid="callout-picture-input"]')!
    expect(input.accept).toBe('image/jpeg,image/png,image/webp')
    await pick(input, new File([GIF], 'party.gif', { type: 'image/gif' }))
    expect(container.querySelector('.callout-fields [role="alert"]')?.textContent).toBe(PICTURE_ERRORS.gif)
    expect(label(container)).not.toContain('With a picture')
    await pick(input, new File([STILL_PNG], 'me.png', { type: 'image/png' }))
    expect(container.querySelector('.callout-fields [role="alert"]')).toBeNull()
    expect(container.textContent).toContain('Showing me.png')
    expect(label(container)).toContain('With a picture.')
    const remove = [...container.querySelectorAll('.callout-fields button')].find((button) => button.textContent === 'Remove')!
    await act(async () => {
      remove.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(calloutPictureNow()).toBeNull()
    expect(await readCalloutPicture()).toBeNull()
    expect(container.textContent).toContain('Choose picture')
  })
})
