import { act } from 'react'

/**
 * For tests that render the whole app: waits until the page's own code has loaded (App.tsx loads
 * each page the first time it's opened) and it has replaced the empty placeholder.
 */
export async function pageLoaded(timeoutMs = 5000) {
  const until = Date.now() + timeoutMs
  while (document.querySelector('.page[aria-busy="true"]') && Date.now() < until) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  }
}
