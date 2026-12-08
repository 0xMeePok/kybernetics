import { startTransition, useCallback, useEffect, useState } from 'react'

/** The site's pages, each at its own address. */
export const PAGES = [
  { id: 'home', path: '/', label: 'Home' },
  { id: 'pictures', path: '/pictures', label: 'Pictures' },
  { id: 'screens', path: '/screens', label: 'Screens' },
  { id: 'text', path: '/text', label: 'Text' },
  { id: 'shots', path: '/shots', label: 'Shots' },
  { id: 'forehead', path: '/forehead', label: 'Forehead' },
  { id: 'bottle', path: '/bottle', label: 'Bottle' },
  { id: 'boards', path: '/boards', label: 'Boards' },
  { id: 'proximity', path: '/proximity', label: 'Proximity' },
  { id: 'update', path: '/update', label: 'Update' },
] as const

export type PageId = (typeof PAGES)[number]['id']

/** The dock's four sections, as on ashleychung.xyz; each page belongs to one. */
export const SECTIONS = [
  { id: 'index', label: 'index', title: 'Home', pages: ['home'] },
  { id: 'show', label: 'show', title: 'Show', pages: ['pictures', 'screens', 'text'] },
  { id: 'play', label: 'play', title: 'Play', pages: ['shots', 'forehead', 'bottle'] },
  { id: 'link', label: 'link', title: 'Link', pages: ['boards', 'proximity', 'update'] },
] as const satisfies readonly { id: string; label: string; title: string; pages: readonly PageId[] }[]

export type Section = (typeof SECTIONS)[number]

export function sectionOf(id: PageId): Section {
  return SECTIONS.find((section) => (section.pages as readonly PageId[]).includes(id)) ?? SECTIONS[0]
}

export function labelOf(id: PageId): string {
  return PAGES.find((page) => page.id === id)?.label ?? ''
}

/** Pages that moved: their old addresses open where they went. */
const MOVED: Record<string, PageId> = { '/wifi': 'boards' }

export function pageFromPath(pathname: string): PageId {
  const path = pathname.replace(/\/+$/, '') || '/'
  return PAGES.find((page) => page.path === path)?.id ?? MOVED[path] ?? 'home'
}

export function pathFor(id: PageId): string {
  return PAGES.find((page) => page.id === id)?.path ?? '/'
}

const listeners = new Set<() => void>()

/** Moves to another page without reloading, keeping the browser's back button working. */
export function navigate(id: PageId) {
  if (pageFromPath(window.location.pathname) === id) return
  window.history.pushState(null, '', pathFor(id))
  listeners.forEach((listener) => listener())
  window.scrollTo?.(0, 0)
}

/** The page the address shows; follows back and forward. */
export function usePage(): PageId {
  // Rendered with no browser (as some tests do): the first page.
  const read = useCallback(() => (typeof window === 'undefined' ? 'home' : pageFromPath(window.location.pathname)), [])
  const [page, setPage] = useState(read)
  useEffect(() => {
    // A transition: the page showing stays up while the next one's code downloads.
    const update = () => startTransition(() => setPage(read()))
    listeners.add(update)
    window.addEventListener('popstate', update)
    return () => {
      listeners.delete(update)
      window.removeEventListener('popstate', update)
    }
  }, [read])
  return page
}
