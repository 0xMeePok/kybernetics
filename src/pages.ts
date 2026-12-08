import { lazy, type ComponentType } from 'react'
import type { PageId } from './route.ts'

type Props = { page?: 'pictures' | 'screens' }

// Each page is its own download, fetched the first time it's opened, so opening one page doesn't
// wait for the code of all the others.
const LOADERS: Record<PageId, () => Promise<{ default: ComponentType<Props> }>> = {
  home: () => import('./components/home/HomePage.tsx'),
  pictures: () => import('./PicturesPage.tsx'),
  screens: () => import('./PicturesPage.tsx'),
  text: () => import('./components/text/TextPage.tsx'),
  shots: () => import('./components/shots/ShotsPage.tsx'),
  forehead: () => import('./components/guess/GuessPage.tsx'),
  bottle: () => import('./components/bottle/BottlePage.tsx'),
  boards: () => import('./components/boards/BoardsPage.tsx'),
  proximity: () => import('./components/near/NearPage.tsx'),
  update: () => import('./components/update/UpdatePage.tsx'),
}

const loaded = new Map<PageId, ComponentType<Props>>()
const components = new Map<PageId, ComponentType<Props>>()

/**
 * Fetches a page's code ahead of showing it. main.tsx waits on this for the page the site opens
 * on, so the first render has it in hand: a lazy page there would be held back by React's 300 ms
 * Suspense reveal throttle.
 */
export async function loadPage(id: PageId): Promise<void> {
  loaded.set(id, (await LOADERS[id]()).default)
}

/** The same component every time for a page, so it never remounts once its code arrives. */
export function pageComponent(id: PageId): ComponentType<Props> {
  let page = components.get(id)
  if (!page) {
    page = loaded.get(id) ?? lazy(LOADERS[id])
    components.set(id, page)
  }
  return page
}
