import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { FlashSource } from '../../flash/deviceAsset.ts'
import { GUESS_TYPE } from '../../flash/mediaImage.ts'
import { busy as flashBusy, useFlash } from '../../flash/useFlash.ts'
import { mediaBudget } from '../../flashLayout.ts'
import { BUILT_IN_DECKS } from '../../guess/decks.ts'
import {
  GUESS_H,
  GUESS_MAX_DECKS,
  GUESS_MAX_NAME,
  GUESS_MAX_WORD,
  GUESS_MAX_WORDS,
  GUESS_W,
  guessImage,
  guessKey,
  guessPhase,
  guessResult,
  guessTick,
  newGuess,
  packGuess,
  parseGuess,
  screenText,
  type Guess,
  type GuessDeck,
  type GuessSet,
  type GuessTurn,
} from '../../guess/guessCore.ts'
import { SCREEN, SCREEN_ID } from '../../screens.ts'
import FlashPanel from '../FlashPanel.tsx'
import Footer from '../Footer.tsx'
import Header from '../Header.tsx'
import SerialPanel from '../SerialPanel.tsx'
import { Choice } from '../text/controls.tsx'
import './guess-page.css'
import BrightnessPanel from '../BrightnessPanel.tsx'
import { dimmed, useBrightness } from '../../brightness.ts'

const KEY = 'kybernetics:forehead'
const TICK_MS = 40
const SECONDS = ['30', '60', '90', '120'] as const
const HELD = [
  { value: '1', label: 'Pins on the right', title: 'Sideways, the screen’s pins on the right' },
  { value: '3', label: 'Pins on the left', title: 'Sideways, the screen’s pins on the left' },
] as const

type MyDeck = GuessDeck & { id: string }
type Saved = { mine: MyDeck[]; off: string[]; seconds: number; turn: GuessTurn }

function load(): Saved {
  const empty: Saved = { mine: [], off: [], seconds: 60, turn: 1 }
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Saved>
    const mine = Array.isArray(raw.mine)
      ? raw.mine.filter((d) => d && typeof d.name === 'string' && Array.isArray(d.words)).map((d) => ({ ...d, id: String(d.id) }))
      : []
    return {
      mine,
      off: Array.isArray(raw.off) ? raw.off.map(String) : [],
      seconds: SECONDS.includes(String(raw.seconds) as (typeof SECONDS)[number]) ? Number(raw.seconds) : 60,
      turn: raw.turn === 3 ? 3 : 1,
    }
  } catch {
    return empty
  }
}

function keep(saved: Saved) {
  try {
    localStorage.setItem(KEY, JSON.stringify(saved))
  } catch {
    // Storage off: the decks last until the page reloads.
  }
}

/** The words typed, one a line (or comma-separated), as the screen will show them. */
function wordsOf(text: string): { words: string[]; dropped: string[] } {
  const words: string[] = []
  const dropped = new Set<string>()
  for (const part of text.split(/[\n,]/)) {
    const shown = screenText(part, GUESS_MAX_WORD)
    for (const ch of part.normalize('NFD').replace(/\p{M}/gu, '')) {
      if (!/[\s]/.test(ch) && !screenText(ch, 2)) dropped.add(ch)
    }
    if (shown) words.push(shown)
  }
  return { words: words.slice(0, GUESS_MAX_WORDS), dropped: [...dropped] }
}

/** Adding or changing one of your own decks. */
function DeckEditor({ start, onSave, onCancel }: { start: MyDeck | null; onSave: (deck: GuessDeck) => void; onCancel: () => void }) {
  const [name, setName] = useState(start?.name ?? '')
  const [text, setText] = useState(start?.words.join('\n') ?? '')
  const shownName = screenText(name, GUESS_MAX_NAME)
  const { words, dropped } = wordsOf(text)
  const ok = shownName.length > 0 && words.length > 0
  return (
    <form
      className="guess-editor"
      onSubmit={(event) => {
        event.preventDefault()
        if (ok) onSave({ name: name.trim(), words: text.split(/[\n,]/).map((w) => w.trim()).filter((w) => screenText(w, GUESS_MAX_WORD)) })
      }}
    >
      <label className="field__label" htmlFor="guess-deck-name">
        Deck name
      </label>
      <input id="guess-deck-name" type="text" value={name} maxLength={40} placeholder="Our holiday" onChange={(e) => setName(e.target.value)} />
      <label className="field__label" htmlFor="guess-deck-words">
        Words, one a line
      </label>
      <textarea
        id="guess-deck-words"
        rows={8}
        value={text}
        placeholder={'Beach\nSunburn\nLost passport'}
        onChange={(e) => setText(e.target.value)}
      />
      <p className="helper" aria-live="polite">
        {words.length} {words.length === 1 ? 'word' : 'words'}
        {shownName ? ` in “${shownName}”` : ''}. The screen shows capitals, digits and {`! ' & ? , . : - + / ( ) "`}; accents are dropped.
        {dropped.length ? ` Left out: ${dropped.join(' ')}` : ''}
      </p>
      <div className="guess-editor__buttons">
        <button type="submit" className="button button-primary" disabled={!ok}>
          Save deck
        </button>
        <button type="button" className="button button-file" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}

/** A way the preview's screen is held, until `done` says the game has taken it. */
type Move = { facing: number; tilt: number; done: (g: Guess) => boolean }
const ON_TABLE = { facing: 90, tilt: 0 } // face up: it won't start by itself
const ON_FOREHEAD = { facing: 0, tilt: 0 } // level and steady

/** The Forehead page: the game playing as the screen plays it, its decks, and sending it. */
export default function GuessPage() {
  const [saved, setSaved] = useState(load)
  const [editing, setEditing] = useState<MyDeck | 'new' | null>(null)
  const [phase, setPhase] = useState('menu')
  const [result, setResult] = useState<{ got: string[]; passed: string[] } | null>(null)
  const [, setPick] = useState(0)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // How the preview's screen is held, a step at a time; between moves it rests on
  // the table (face up) or, during a round, level on a forehead.
  const moves = useRef<Move[]>([])
  const game = useRef<Guess | null>(null)

  const decks = useMemo(
    () => [...BUILT_IN_DECKS, ...saved.mine].filter((deck) => !saved.off.includes(deck.id)).slice(0, GUESS_MAX_DECKS),
    [saved],
  )
  const set: GuessSet = useMemo(() => ({ turn: saved.turn, seconds: saved.seconds, decks }), [saved, decks])
  const payload = useMemo(() => packGuess(set), [set])
  const index = useMemo(() => parseGuess(payload), [payload])

  function change(next: Saved) {
    setSaved(next)
    keep(next)
  }

  const [brightness, setBrightness] = useBrightness('forehead')
  const flash = useFlash({
    brightness,
    screen: SCREEN,
    budget: mediaBudget(SCREEN_ID),
    source: async (): Promise<FlashSource> => ({
      kind: 'ready',
      blob: new Blob([packGuess(set).slice().buffer], { type: GUESS_TYPE }),
      type: GUESS_TYPE,
    }),
    identity: () => ({ item: 'forehead', version: '1' }),
  })

  // The preview plays the game, with buttons for the moves.
  useEffect(() => {
    if (!index) return
    const g = newGuess(index, (Math.random() * 0xffffffff) >>> 0)
    game.current = g
    moves.current = []
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    const start = performance.now()
    let shownKey = -1
    let image: ImageData | undefined
    let ticked = -Infinity
    let was = ''
    let frame = requestAnimationFrame(function step(t) {
      frame = requestAnimationFrame(step)
      if (t - ticked < TICK_MS) return
      ticked = t
      const now = Math.round(t - start)
      const move = moves.current[0]
      const resting = ['countdown', 'play', 'got', 'passed'].includes(guessPhase(g)) ? ON_FOREHEAD : ON_TABLE
      const pose = move ?? resting
      guessTick(g, now, pose.facing, pose.tilt)
      if (move && move.done(g)) moves.current.shift()
      const shown = guessPhase(g)
      if (shown !== was) {
        was = shown
        setPhase(shown)
        setPick(g.pick)
        if (shown === 'score') setResult(guessResult(g))
      } else setPick(g.pick)
      const key = guessKey(g, now)
      if (ctx && typeof ImageData !== 'undefined' && key !== shownKey) {
        shownKey = key
        image = guessImage(g, now, image)
        ctx.putImageData(image, 0, 0)
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [index])

  /** Tips the preview's screen face down (got it) or face up (pass), until the game counts it. */
  function tip(facing: number) {
    moves.current = [{ facing, tilt: 0, done: (g) => guessPhase(g) !== 'play' }]
  }

  /** Picked up and tilted left or right: the deck before or after, or back to the decks after a round. */
  function steer(tilt: number) {
    const g = game.current
    if (!g) return
    const from = g.pick
    const was = guessPhase(g)
    moves.current = [
      { ...ON_FOREHEAD, done: () => true }, // held level a moment first
      { facing: 0, tilt, done: (now) => now.pick !== from || guessPhase(now) !== was },
    ]
  }

  function startRound() {
    const g = game.current
    if (!g) return
    const steady: Move = { ...ON_FOREHEAD, done: (now) => guessPhase(now) === 'countdown' }
    // After a round, a tilt goes back to the decks first.
    moves.current = guessPhase(g) === 'score' ? [{ ...ON_FOREHEAD, done: () => true }, { facing: 0, tilt: 45, done: (now) => guessPhase(now) === 'menu' }, steady] : [steady]
    setResult(null)
  }

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowDown' && playing) tip(-70)
    else if (event.key === 'ArrowUp' && playing) tip(70)
    else if (event.key === 'ArrowLeft' && canSteer) steer(-45)
    else if (event.key === 'ArrowRight' && canSteer) steer(45)
    else return
    event.preventDefault()
  }

  const playing = phase === 'play' || phase === 'got' || phase === 'passed'
  const canSteer = (phase === 'menu' && (index?.decks ?? 0) > 1) || phase === 'score'
  const totalWords = index ? index.count.reduce((n, c) => n + c, 0) : 0
  const blocked = !index ? 'Pick at least one deck to send.' : null

  return (
    <div className="page">
      <Header page="forehead" />
      <main className="page-main guess-page">
        <div className="preview-column guess-page__preview">
          <div className="guess-preview" onKeyDown={keys}>
            <div className="guess-preview__frame">
              <canvas
                ref={canvasRef}
                style={dimmed(brightness)}
                className="guess-preview__canvas"
                width={GUESS_W}
                height={GUESS_H}
                role="img"
                aria-label={`Forehead as your screen shows it: ${phase === 'menu' ? 'picking a deck' : phase}`}
              />
            </div>
            <div className="guess-preview__buttons">
              <button type="button" className="button button-primary" onClick={startRound} disabled={!index || (phase !== 'menu' && phase !== 'score')}>
                Hold to forehead
              </button>
              <button type="button" className="button button-file guess-preview__got" onClick={() => tip(-70)} disabled={!playing}>
                Tip down: got it
              </button>
              <button type="button" className="button button-file" onClick={() => tip(70)} disabled={!playing}>
                Tip up: pass
              </button>
              <button type="button" className="button button-file" onClick={() => steer(-45)} disabled={!canSteer}>
                Tilt left
              </button>
              <button type="button" className="button button-file" onClick={() => steer(45)} disabled={!canSteer}>
                Tilt right
              </button>
            </div>
            <p className="helper guess-preview__hint">
              Try it here: tilting left or right picks a deck, “Hold to forehead” starts a round, and the arrow keys work too (left and
              right: tilt, down: got it, up: pass).
            </p>
            {result ? (
              <p className="guess-preview__result" aria-live="polite">
                Got {result.got.length}
                {result.got.length ? `: ${result.got.join(', ')}` : ''}. Passed {result.passed.length}.
              </p>
            ) : null}
          </div>

          <BrightnessPanel value={brightness} onChange={setBrightness} />
          <FlashPanel
            state={flash.state}
            blocked={blocked}
            screenUrl={flash.device?.url ?? null}
            connect={flash.connect}
            onConnect={flash.connectScreen}
            onKeepAddress={flash.keepAddress}
            onForgetScreen={flash.forgetScreen}
            usbAvailable={flash.usbAvailable}
            board={flash.board}
            onChooseBoard={flash.chooseBoard}
            onStartWifi={flash.startWifi}
            onStartUsb={flash.startUsb}
            onStartLinked={flash.startLinked}
            onStartScreenPage={flash.startScreenPage}
            onDismiss={flash.dismiss}
            onSubmitWifi={(ssid, password) => void flash.submitWifi(ssid, password)}
            onSkipWifi={flash.skipWifi}
            ownWifi={flash.ownWifi}
          />
          <p className="helper guess-page__send-note">
            Sending puts Forehead on your screen: {index ? index.decks : 0} {index?.decks === 1 ? 'deck' : 'decks'}, {totalWords} words,{' '}
            {saved.seconds} s a round, held with its pins on the {saved.turn === 3 ? 'left' : 'right'}.
          </p>
          {flash.usbAvailable || flash.device ? (
            <SerialPanel
              log={flash.log}
              expected={flash.expected}
              monitoring={flash.monitoring}
              busy={flashBusy(flash.state)}
              onWatch={flash.watchSerial}
              onRestart={flash.restartScreen}
              onStop={flash.stopSerial}
              knownUrl={flash.device?.url ?? null}
              onUseScreen={flash.useScreen}
              usbAvailable={flash.usbAvailable}
              wifiLog={flash.wifiLog}
              onWatchWifi={flash.startWifiLog}
              onStopWifi={flash.stopWifiLog}
            />
          ) : null}
        </div>

        <div className="controls guess-page__controls">
          <section className="panel guess-decks" aria-labelledby="guess-decks-heading">
            <h2 id="guess-decks-heading">Decks</h2>
            <p className="helper">Ticked decks go to your screen; tilting it left or right flips between them before a round.</p>
            <ul className="guess-decks__list">
              {[...BUILT_IN_DECKS, ...saved.mine].map((deck) => {
                const mine = saved.mine.some((m) => m.id === deck.id)
                const on = !saved.off.includes(deck.id)
                return (
                  <li key={deck.id} className="guess-deck">
                    <label className="guess-deck__pick">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() =>
                          change({ ...saved, off: on ? [...saved.off, deck.id] : saved.off.filter((id) => id !== deck.id) })
                        }
                      />
                      <span className="guess-deck__name">{deck.name}</span>
                      <span className="helper">
                        {deck.words.length} words{mine ? ', yours' : ''}
                      </span>
                    </label>
                    <details className="guess-deck__words">
                      <summary>Words</summary>
                      <p>{deck.words.join(', ')}</p>
                    </details>
                    {mine ? (
                      <div className="guess-deck__mine">
                        <button type="button" className="button button-file" onClick={() => setEditing(deck as MyDeck)}>
                          Edit
                        </button>
                        <button
                          type="button"
                          className="button button-file"
                          onClick={() =>
                            change({ ...saved, mine: saved.mine.filter((m) => m.id !== deck.id), off: saved.off.filter((id) => id !== deck.id) })
                          }
                        >
                          Delete
                        </button>
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            {editing ? (
              <DeckEditor
                key={editing === 'new' ? 'new' : editing.id}
                start={editing === 'new' ? null : editing}
                onCancel={() => setEditing(null)}
                onSave={(deck) => {
                  const mine =
                    editing === 'new'
                      ? [...saved.mine, { ...deck, id: `mine-${Date.now().toString(36)}` }]
                      : saved.mine.map((m) => (m.id === editing.id ? { ...deck, id: m.id } : m))
                  change({ ...saved, mine })
                  setEditing(null)
                }}
              />
            ) : (
              <button
                type="button"
                className="button button-file"
                onClick={() => setEditing('new')}
                disabled={BUILT_IN_DECKS.length + saved.mine.length >= GUESS_MAX_DECKS}
              >
                Add your own deck
              </button>
            )}
          </section>

          <section className="panel guess-round" aria-labelledby="guess-round-heading">
            <h2 id="guess-round-heading">Round</h2>
            <Choice
              label="How long"
              value={String(saved.seconds) as (typeof SECONDS)[number]}
              options={SECONDS.map((s) => ({ value: s, label: `${s} s` }))}
              onChange={(value) => change({ ...saved, seconds: Number(value) })}
            />
            <Choice
              label="How it’s held on your forehead"
              value={String(saved.turn) as (typeof HELD)[number]['value']}
              options={HELD}
              onChange={(value) => change({ ...saved, turn: value === '3' ? 3 : 1 })}
            />
          </section>

          <section className="panel guess-how" aria-labelledby="guess-how-heading">
            <h2 id="guess-how-heading">How to play</h2>
            <ol className="guess-how__steps">
              <li>Hold the screen sideways, facing you, and tilt it left or right like a steering wheel to pick a deck.</li>
              <li>Hold it steady for 2 seconds and it counts down 3, 2, 1: put it on your forehead, facing your friends.</li>
              <li>Your friends describe the word on the screen without saying it, or act it out.</li>
              <li>Tip your head down when you get it, up to pass. Level again before the next.</li>
              <li>When the time’s up, take it off to see how you did. Tilt it left or right to go back to the decks.</li>
            </ol>
            <p className="helper">It needs the gyro board wired as on the Shots page.</p>
          </section>
        </div>
      </main>
      <Footer />
    </div>
  )
}
