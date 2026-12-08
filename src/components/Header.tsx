import type { MouseEvent } from 'react'
import { labelOf, navigate, pathFor, sectionOf, SECTIONS, type PageId } from '../route.ts'
import ThemeToggle from './ThemeToggle.tsx'

const COPY: Record<PageId, { tagline: string; subtitle: string }> = {
  home: {
    tagline: 'Make this keychain an accessory that benefits, aids and adds fun.',
    subtitle: 'Pictures, a clock, signs, games and more on a little screen.',
  },
  pictures: {
    tagline: 'See how your own pictures and GIFs will look on your screen.',
    subtitle: 'Upload one, crop it to fit your screen, then put it on with one click.',
  },
  screens: {
    tagline: 'Ready-made screens: a clock, or a callout with your name.',
    subtitle: 'Pick one, fill it in, then put it on your screen with one click.',
  },
  text: {
    tagline: 'Make a sign: scrolling, neon or LED text, with pictures if you like.',
    subtitle: 'Place it, colour it and set it moving, save it to change later, then send it to your screen.',
  },
  shots: {
    tagline: 'A shot counter: every tip of the glass counts one.',
    subtitle: 'The beer sloshes with each tip and the screen gets groggier as the count climbs. Set or reset the count here.',
  },
  forehead: {
    tagline: 'Forehead: a guessing game on your screen.',
    subtitle: 'Hold it to your forehead while your friends describe the word. Tip it down when you get it, up to pass. Pick decks, or make your own.',
  },
  bottle: {
    tagline: 'Spin the Bottle, with truth or dare.',
    subtitle: 'Lay the screen on the table and give it a twist, or spin it from here. Cut the table into a slice for each player, and whoever it points to picks truth or dare. Family-friendly or 18+ lists.',
  },
  proximity: {
    tagline: 'See how near other linked Kybernetics are.',
    subtitle: 'Pair boards once by holding them together. After that each one shows how far the others are, by radio, wherever they go.',
  },
  boards: {
    tagline: 'Run several screens on one network.',
    subtitle: 'Put every screen on one Wi-Fi network, your phone’s hotspot or your home Wi-Fi, then send to any of them from the other pages.',
  },
  wifi: {
    tagline: 'Join a screen’s own Wi-Fi again.',
    subtitle: 'The QR code, Wi-Fi name and password of each screen you’ve connected to, kept in this browser.',
  },
  update: {
    tagline: 'Get the newest version on your screen.',
    subtitle: 'Over your screen’s own Wi-Fi with no cable, the best way, or with a USB cable. A short guide shows you each step.',
  },
}

const GITHUB = 'https://github.com/0xMeePok/esper-magician'

/** Ordinary clicks stay on this page; new-tab clicks work as links. */
function go(event: MouseEvent<HTMLAnchorElement>, id: PageId) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  navigate(id)
}

/** The dock's pixel icons, 16 by 16 like the ones on ashleychung.xyz. */
const ICONS: Record<(typeof SECTIONS)[number]['id'], string> = {
  index: 'M7 1h2v1h-2zM6 2h4v1h-4zM5 3h2v1h-2zM9 3h2v1h-2zM4 4h2v1h-2zM10 4h2v1h-2zM3 5h2v1h-2zM11 5h2v1h-2zM2 6h12v1h-12zM3 7h1v6h-1zM12 7h1v6h-1zM6 9h4v1h-4zM6 10h1v3h-1zM9 10h1v3h-1zM3 13h10v1h-10z',
  show: 'M2 2h12v1h-12zM2 3h1v8h-1zM13 3h1v8h-1zM2 11h12v1h-12zM5 5h2v2h-2zM4 9h8v1h-8zM8 7h3v2h-3zM7 12h2v2h-2zM5 14h6v1h-6z',
  play: 'M3 1h10v1h-10zM3 2h1v4h-1zM12 2h1v4h-1zM4 6h1v4h-1zM11 6h1v4h-1zM4 6h8v2h-8zM5 10h1v4h-1zM10 10h1v4h-1zM5 14h6v1h-6z',
  link: 'M7 7h2v2h-2zM5 5h1v6h-1zM10 5h1v6h-1zM3 3h1v10h-1zM12 3h1v10h-1zM1 1h1v14h-1zM14 1h1v14h-1z',
}

/** The bar along the bottom: four sections, each opening its first page. */
function Dock({ page }: { page: PageId }) {
  const here = sectionOf(page).id
  return (
    <nav className="dock" aria-label="Sections">
      {SECTIONS.map((section) => {
        const first = section.pages[0]
        return (
          <a
            key={section.id}
            href={pathFor(first)}
            className="dock__item"
            aria-current={section.id === here ? 'page' : undefined}
            onClick={(event) => go(event, first)}
          >
            <svg width="22" height="22" viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true">
              <path d={ICONS[section.id]} fill="currentColor" />
            </svg>
            <span className="dock__label">{section.label}</span>
          </a>
        )
      })}
    </nav>
  )
}

export function Brand() {
  return (
    <a href="/" className="brand" onClick={(event) => go(event, 'home')}>
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 1l3.2 7.2 7.8.7-5.9 5.2 1.8 7.7L12 17.8 5.1 21.8l1.8-7.7L1 8.9l7.8-.7z" fill="currentColor" />
      </svg>
      Kybernetics
    </a>
  )
}

export default function Header({ page }: { page: PageId }) {
  const section = sectionOf(page)
  const label = labelOf(page)
  return (
    <>
      <header className="site-header">
        <div className="site-bar">
          <Brand />
          <nav className="site-bar__links" aria-label="Elsewhere">
            <a href={GITHUB} target="_blank" rel="noreferrer">
              GitHub
            </a>
          </nav>
        </div>
        {page === 'home' ? null : (
          <div className="page-title">
            <div className="page-title__row">
              <h1>{label}</h1>
              <span className="page-title__meta">
                {section.title} / {label}
              </span>
            </div>
            <div className="page-title__sub">
              {section.pages.length > 1 ? (
                <nav className="subtabs" aria-label={section.title}>
                  {section.pages.map((id) => (
                    <a
                      key={id}
                      href={pathFor(id)}
                      className="subtabs__link"
                      aria-current={id === page ? 'page' : undefined}
                      onClick={(event) => go(event, id)}
                    >
                      {labelOf(id).toLowerCase()}
                    </a>
                  ))}
                </nav>
              ) : null}
              <div className="page-title__copy">
                <p className="tagline">{COPY[page].tagline}</p>
                <p className="subtitle">{COPY[page].subtitle}</p>
              </div>
            </div>
          </div>
        )}
      </header>
      <Dock page={page} />
      <ThemeToggle />
    </>
  )
}
