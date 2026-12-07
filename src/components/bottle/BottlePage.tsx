import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { BUILT_IN_PROMPTS, type PromptKind } from '../../bottle/decks.ts'
import {
  BOTTLE_H,
  BOTTLE_MAX_NAME,
  BOTTLE_MAX_PROMPTS,
  BOTTLE_MAX_SLICES,
  BOTTLE_MIN_SLICES,
  BOTTLE_NO_READING,
  BOTTLE_W,
  bottleChoose,
  bottleImage,
  bottleKey,
  bottlePhase,
  bottleSlice,
  bottleSpin,
  bottleTick,
  newBottle,
  packBottle,
  parseBottle,
  promptText,
  type Bottle,
  type BottlePhase,
} from '../../bottle/bottleCore.ts'
import type { FlashSource } from '../../flash/deviceAsset.ts'
import { BOTTLE_TYPE } from '../../flash/mediaImage.ts'
import { busy as flashBusy, useFlash } from '../../flash/useFlash.ts'
import { mediaBudget } from '../../flashLayout.ts'
import { targetBoards, targetsSelf, useLinked, useSendTarget } from '../../link/linked.ts'
import { SCREEN, SCREEN_ID } from '../../screens.ts'
import FlashPanel from '../FlashPanel.tsx'
import Footer from '../Footer.tsx'
import Header from '../Header.tsx'
import SerialPanel from '../SerialPanel.tsx'
import './bottle-page.css'
import BrightnessPanel from '../BrightnessPanel.tsx'
import { dimmed, useBrightness } from '../../brightness.ts'

const KEY = 'kybernetics:bottle'
const TICK_MS = 33
// What the screen says it dealt (bottle_screen.c), or that it isn't showing the game.
const DEALT = /bottle: (truth|dare): (.+)$/

type Saved = { off: string[]; truths: string; dares: string; slices: number; names: string[] }
// Family-friendly to start with; the 18+ lists are a tick away.
const FIRST: Saved = {
  off: BUILT_IN_PROMPTS.filter((deck) => deck.rating === 'adult').map((deck) => deck.id),
  truths: '',
  dares: '',
  slices: 0,
  names: [],
}
const SLICE_CHOICES = [0, ...Array.from({ length: BOTTLE_MAX_SLICES - BOTTLE_MIN_SLICES + 1 }, (_, k) => k + BOTTLE_MIN_SLICES)]

function load(): Saved {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Saved> | null
    if (!raw) return FIRST
    return {
      off: Array.isArray(raw.off) ? raw.off.map(String) : FIRST.off,
      truths: typeof raw.truths === 'string' ? raw.truths : '',
      dares: typeof raw.dares === 'string' ? raw.dares : '',
      slices: SLICE_CHOICES.includes(Number(raw.slices)) ? Number(raw.slices) : 0,
      names: Array.isArray(raw.names) ? raw.names.slice(0, BOTTLE_MAX_SLICES).map(String) : [],
    }
  } catch {
    return FIRST
  }
}

function keep(saved: Saved) {
  try {
    localStorage.setItem(KEY, JSON.stringify(saved))
  } catch {
    // Storage off: the picks last until the page reloads.
  }
}

/** Typed ones, one a line, that the screen can show. */
const linesOf = (text: string) => text.split('\n').map((line) => line.trim()).filter((line) => promptText(line))

/** The ticked lists and your own, as they go to the screen: in order, no more than it takes. */
function listOf(kind: PromptKind, saved: Saved): string[] {
  const ticked = BUILT_IN_PROMPTS.filter((deck) => deck.kind === kind && !saved.off.includes(deck.id)).flatMap((deck) => deck.prompts)
  return [...ticked, ...linesOf(kind === 'truth' ? saved.truths : saved.dares)].filter((p) => promptText(p)).slice(0, BOTTLE_MAX_PROMPTS)
}

const PICKING: readonly BottlePhase[] = ['point', 'choose', 'truth', 'dare']

/** Who slice `k` is, as typed (or its number, as the screen shows it). */
const who = (saved: Saved, k: number) => saved.names[k]?.trim() || `Player ${k + 1}`

/** The Bottle page: Spin the Bottle playing as the screen plays it, its truths and dares, and sending it. */
export default function BottlePage() {
  const [saved, setSaved] = useState(load)
  const [phase, setPhase] = useState<BottlePhase>('ready')
  const [shown, setShown] = useState<{ kind: PromptKind; text: string } | null>(null)
  const [slice, setSlice] = useState(-1)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const game = useRef<Bottle | null>(null)
  const clock = useRef(0)

  const truths = useMemo(() => listOf('truth', saved), [saved])
  const dares = useMemo(() => listOf('dare', saved), [saved])
  const wanted = useMemo(
    () => ({
      truths: BUILT_IN_PROMPTS.filter((d) => d.kind === 'truth' && !saved.off.includes(d.id)).reduce((n, d) => n + d.prompts.length, 0) + linesOf(saved.truths).length,
      dares: BUILT_IN_PROMPTS.filter((d) => d.kind === 'dare' && !saved.off.includes(d.id)).reduce((n, d) => n + d.prompts.length, 0) + linesOf(saved.dares).length,
    }),
    [saved],
  )
  const { slices, names } = saved
  const deck = useMemo(() => parseBottle(packBottle(truths, dares, slices, names)), [truths, dares, slices, names])

  function change(next: Saved) {
    setSaved(next)
    keep(next)
  }

  const [brightness, setBrightness] = useBrightness('bottle')
  const flash = useFlash({
    brightness,
    screen: SCREEN,
    budget: mediaBudget(SCREEN_ID),
    source: async (): Promise<FlashSource> => ({
      kind: 'ready',
      blob: new Blob([packBottle(truths, dares, slices, names).slice().buffer], { type: BOTTLE_TYPE }),
      type: BOTTLE_TYPE,
    }),
    identity: () => ({ item: 'bottle', version: '1' }),
  })

  // Spins and picks go to the boards the sends go to too, if it's connected: this one, boards it added (by radio), or both.
  const { sendLine, hub } = flash
  const connected = flash.monitoring
  const linked = useLinked()
  const target = useSendTarget()
  const radio = useMemo(() => targetBoards(target, linked), [target, linked])
  const self = targetsSelf(target, linked)
  const toScreen = useCallback(
    (line: string) => {
      if (!connected) return
      if (self) void sendLine(line)
      if (!radio) return
      const through = hub()
      if (!through) return
      void (async () => {
        for (const board of radio) await through.command(board.mac, line).catch(() => {})
      })()
    },
    [connected, self, radio, sendLine, hub],
  )

  // The preview plays the game as the screen does; with no gyro here, the buttons spin and pick.
  useEffect(() => {
    if (!deck) return
    const b = newBottle(deck, (Math.random() * 0xffffffff) >>> 0)
    game.current = b
    const ctx = canvasRef.current?.getContext('2d')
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
      clock.current = now
      bottleTick(b, now, BOTTLE_NO_READING)
      const at = bottlePhase(b)
      // A new phase, or another truth or dare dealt.
      const showing = `${at} ${b.truthDealt} ${b.dareDealt} ${b.prompt}`
      if (showing !== was) {
        was = showing
        setPhase(at)
        setSlice(at === 'spin' ? -1 : bottleSlice(b, now))
        const list = at === 'truth' ? truths : at === 'dare' ? dares : null
        setShown(list ? { kind: at as PromptKind, text: list[b.prompt] ?? '' } : null)
      }
      const key = bottleKey(b, now)
      if (ctx && typeof ImageData !== 'undefined' && key !== shownKey) {
        shownKey = key
        image = bottleImage(b, now, image)
        ctx.putImageData(image, 0, 0)
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [deck, truths, dares])

  function spin() {
    const b = game.current
    if (!b) return
    bottleSpin(b, clock.current)
    toScreen('bottle spin')
  }

  function choose(dare: boolean) {
    const b = game.current
    if (!b) return
    bottleChoose(b, clock.current, dare)
    toScreen(dare ? 'bottle dare' : 'bottle truth')
  }

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if ((event.key === ' ' || event.key === 'Enter') && phase !== 'spin') spin()
    else if (event.key === 'ArrowLeft' && canPick && truths.length) choose(false)
    else if (event.key === 'ArrowRight' && canPick && dares.length) choose(true)
    else return
    event.preventDefault()
  }

  const canPick = PICKING.includes(phase)
  const turn = slice >= 0 && slice < slices ? who(saved, slice) : null
  // The newest truth or dare the screen itself dealt, when it's connected.
  let fromScreen: { kind: PromptKind; text: string } | null = null
  for (let i = flash.log.length - 1; i >= 0 && !fromScreen; i--) {
    const line = flash.log[i]!
    const match = line.source === 'board' ? line.text.match(DEALT) : null
    if (match) fromScreen = { kind: match[1] as PromptKind, text: match[2]! }
  }

  const short = (wanted.truths > BOTTLE_MAX_PROMPTS ? 'truths' : '') || (wanted.dares > BOTTLE_MAX_PROMPTS ? 'dares' : '')
  const adult = BUILT_IN_PROMPTS.some((d) => d.rating === 'adult' && !saved.off.includes(d.id))

  return (
    <div className="page">
      <Header page="bottle" />
      <main className="page-main bottle-page">
        <div className="preview-column bottle-page__preview">
          <div className="bottle-preview" onKeyDown={keys}>
            <div className="bottle-preview__frame">
              <canvas
                ref={canvasRef}
                style={dimmed(brightness)}
                className="bottle-preview__canvas"
                width={BOTTLE_W}
                height={BOTTLE_H}
                role="img"
                aria-label={`Spin the Bottle as your screen shows it: ${phase === 'choose' ? 'truth or dare?' : phase}`}
              />
            </div>
            <div className="bottle-preview__buttons">
              <button type="button" className="button button-primary bottle-preview__spin" onClick={spin} disabled={!deck || phase === 'spin'}>
                {phase === 'spin' ? 'Spinning…' : 'Spin the bottle'}
              </button>
              <button type="button" className="button button-file" onClick={() => choose(false)} disabled={!canPick || !truths.length}>
                {phase === 'truth' ? 'Another truth' : 'Truth'}
              </button>
              <button type="button" className="button button-file" onClick={() => choose(true)} disabled={!canPick || !dares.length}>
                {phase === 'dare' ? 'Another dare' : 'Dare'}
              </button>
            </div>
            <p className="bottle-preview__prompt" aria-live="polite" data-kind={shown?.kind ?? ''}>
              {shown ? (
                <>
                  {turn ? `${turn}: ` : ''}
                  <strong>{shown.kind === 'truth' ? 'Truth' : 'Dare'}</strong> {shown.text}
                </>
              ) : phase === 'choose' ? (
                `${turn ? `${turn}: t` : 'T'}ruth or dare?`
              ) : phase === 'spin' ? (
                'Round and round…'
              ) : phase === 'point' ? (
                turn ? `It’s ${turn}’s turn!` : 'It’s pointing at someone!'
              ) : (
                'Spin it to start.'
              )}
            </p>
            <p className="helper bottle-preview__hint">
              {connected
                ? 'Your screen is connected: Spin, Truth and Dare work it too.'
                : 'Try it here: Space spins, then the left arrow key picks truth and the right, dare. Connect your screen over USB and these buttons work it too.'}
            </p>
            {connected && fromScreen ? (
              <p className="bottle-preview__screen" aria-live="polite">
                On your screen: <strong>{fromScreen.kind === 'truth' ? 'Truth' : 'Dare'}</strong> {fromScreen.text}
              </p>
            ) : null}
          </div>

          <BrightnessPanel value={brightness} onChange={setBrightness} />
          <FlashPanel
            state={flash.state}
            blocked={null}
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
          <p className="helper bottle-page__send-note">
            Sending puts Spin the Bottle on your screen with {truths.length} {truths.length === 1 ? 'truth' : 'truths'} and {dares.length}{' '}
            {dares.length === 1 ? 'dare' : 'dares'}
            {truths.length || dares.length ? '.' : ': just the bottle.'}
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

        <div className="controls bottle-page__controls">
          <section className="panel bottle-players" aria-labelledby="bottle-players-heading">
            <h2 id="bottle-players-heading">Players</h2>
            <p className="helper">Cut the table into a slice for each player, so it’s clear whose turn it is: the slice it stops on lights up and their name shows.</p>
            <label className="field__label" htmlFor="bottle-slices">
              Slices
            </label>
            <select
              id="bottle-slices"
              className="bottle-players__count"
              value={slices}
              onChange={(event) => change({ ...saved, slices: Number(event.target.value) })}
            >
              {SLICE_CHOICES.map((n) => (
                <option key={n} value={n}>
                  {n ? `${n} slices` : 'None: a plain table'}
                </option>
              ))}
            </select>
            {slices ? (
              <>
                <ol className="bottle-players__names">
                  {Array.from({ length: slices }, (_, k) => (
                    <li key={k}>
                      <label className="bottle-players__name">
                        <span className="bottle-players__number">{k + 1}</span>
                        <input
                          type="text"
                          value={names[k] ?? ''}
                          maxLength={24}
                          placeholder={`Player ${k + 1}`}
                          aria-label={`Slice ${k + 1}: name`}
                          onChange={(event) => {
                            const next = Array.from({ length: Math.max(names.length, k + 1) }, (_, i) => names[i] ?? '')
                            next[k] = event.target.value
                            change({ ...saved, names: next })
                          }}
                        />
                      </label>
                    </li>
                  ))}
                </ol>
                <p className="helper">
                  Clockwise from the top, as on the screen. Up to {BOTTLE_MAX_NAME} letters show (the first few on the table, all of it when it’s
                  their turn); a slice with no name shows its number.
                </p>
              </>
            ) : null}
          </section>

          <section className="panel bottle-lists" aria-labelledby="bottle-lists-heading">
            <h2 id="bottle-lists-heading">Truths and dares</h2>
            <p className="helper">Tick the lists to send. The screen deals from every ticked truth, or every ticked dare, without repeats.</p>
            <ul className="bottle-lists__list">
              {BUILT_IN_PROMPTS.map((list) => {
                const on = !saved.off.includes(list.id)
                return (
                  <li key={list.id} className="bottle-list" data-rating={list.rating}>
                    <label className="bottle-list__pick">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => change({ ...saved, off: on ? [...saved.off, list.id] : saved.off.filter((id) => id !== list.id) })}
                      />
                      <span className="bottle-list__name">{list.kind === 'truth' ? 'Truths' : 'Dares'}</span>
                      <span className="bottle-list__rating">{list.rating === 'adult' ? '18+' : 'Family'}</span>
                      <span className="helper">{list.prompts.length}</span>
                    </label>
                    <details className="bottle-list__prompts">
                      <summary>See them</summary>
                      <ul>
                        {list.prompts.map((prompt) => (
                          <li key={prompt}>{prompt}</li>
                        ))}
                      </ul>
                    </details>
                  </li>
                )
              })}
            </ul>
            {adult ? <p className="helper bottle-lists__adult">The 18+ lists are for adults only. Anyone can pass on anything.</p> : null}
            {short ? (
              <p className="helper" role="status">
                The screen takes {BOTTLE_MAX_PROMPTS} {short} at most: the first {BOTTLE_MAX_PROMPTS} go.
              </p>
            ) : null}
          </section>

          <section className="panel bottle-own" aria-labelledby="bottle-own-heading">
            <h2 id="bottle-own-heading">Your own</h2>
            <label className="field__label" htmlFor="bottle-own-truths">
              Truths, one a line
            </label>
            <textarea
              id="bottle-own-truths"
              rows={4}
              value={saved.truths}
              placeholder="What’s the best trip you’ve been on?"
              onChange={(event) => change({ ...saved, truths: event.target.value })}
            />
            <label className="field__label" htmlFor="bottle-own-dares">
              Dares, one a line
            </label>
            <textarea
              id="bottle-own-dares"
              rows={4}
              value={saved.dares}
              placeholder="Do your best impression of the host."
              onChange={(event) => change({ ...saved, dares: event.target.value })}
            />
            <p className="helper">The screen shows capitals, digits and {`! ' & ? , . : - + / ( ) "`}, up to 90 letters each; accents are dropped.</p>
          </section>

          <section className="panel bottle-how" aria-labelledby="bottle-how-heading">
            <h2 id="bottle-how-heading">How to play</h2>
            <ol className="bottle-how__steps">
              <li>Lay the screen flat in the middle of the table, everyone sitting round it.</li>
              <li>Give it a quick twist on the table to spin the bottle (the harder the twist, the further it spins), or press Spin here.</li>
              <li>When it stops, its cap points at whoever’s turn it is (and with slices, their slice lights up and their name shows).</li>
              <li>
                They lift the screen and tilt it towards themselves for a truth, or away from themselves (its top edge down) for a dare. Or
                press Truth or Dare here.
              </li>
              <li>Twist it again for the next turn.</li>
            </ol>
            <p className="helper">
              Just want to read it? Leave it flat: once it asks, lifting it towards you counts as a truth. The twist and the tilts need the gyro
              board wired as on the Shots page; without it, spin and pick from this page over USB.
            </p>
          </section>
        </div>
      </main>
      <Footer />
    </div>
  )
}
