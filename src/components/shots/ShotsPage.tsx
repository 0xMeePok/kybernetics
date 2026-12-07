import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { FlashSource } from '../../flash/deviceAsset.ts'
import { needsChromeMessage } from '../../flash/copy.ts'
import { SHOTS_TYPE } from '../../flash/mediaImage.ts'
import type { LogLine } from '../../flash/serialLog.ts'
import { busy as flashBusy, useFlash } from '../../flash/useFlash.ts'
import { mediaBudget } from '../../flashLayout.ts'
import { SCREEN, SCREEN_ID } from '../../screens.ts'
import {
  advanceShots,
  DRINKS,
  newShots,
  packShots,
  PLACES,
  setShotsCount,
  setShotsLook,
  SHOTS_MAX,
  shotsImage,
  shotsLevel,
  tiltShots,
  type DrinkId,
  type Place,
  type Shots,
  type Turn,
} from '../../shots/shotsCore.ts'
import { ORIENTATION_CHOICES, type Orientation } from '../../text/design.ts'
import { targetBoards, targetsSelf, useLinked, useSendTarget } from '../../link/linked.ts'
import FlashPanel from '../FlashPanel.tsx'
import Footer from '../Footer.tsx'
import Header from '../Header.tsx'
import SerialPanel from '../SerialPanel.tsx'
import { Choice } from '../text/controls.tsx'
import PlacementPicker from './PlacementPicker.tsx'
import { keepCount, keepLook, readCount, readLook, type Look } from '../../shots/saved.ts'
import { PLACE_CHOICES } from './placeChoices.ts'
import './shots-page.css'
import BrightnessPanel from '../BrightnessPanel.tsx'
import { dimmed, useBrightness } from '../../brightness.ts'

/** The screen draws about 30 frames a second: so does the preview. */
const FRAME_MS = 33

const LEVELS = [
  { range: '0–2', name: 'Normal', detail: 'Steady as she goes.' },
  { range: '3–5', name: 'Groggy', detail: 'A gentle sway, and a faint double.' },
  { range: '6–7', name: 'Stronger', detail: 'More sway, the picture bobs, colours start to split.' },
  { range: '8+', name: 'The most', detail: 'Swaying, bobbing, seeing double, dark at the edges.' },
] as const

const COUNT_LINE = /shots: count (\d+)|not showing the shot counter/
const LOOK_LINE = /shots: drink (\w+), turn (\d)(?:, place (\w+))?/

/** The newest line from the screen that matches (and `accept` takes), or null. */
function newestLine(log: LogLine[], pattern: RegExp, accept: (text: string) => boolean = () => true): LogLine | null {
  for (let i = log.length - 1; i >= 0; i--) {
    const line = log[i]!
    if (line.source === 'board' && pattern.test(line.text) && accept(line.text)) return line
  }
  return null
}

// A linked board's line, passed on by the hub plugged in (firmware/main/link.h).
const NOTE = /link: @note (\S+) /

const DRINK_CHOICES = DRINKS.map((drink) => ({ value: drink.id, label: drink.label }))
const turnOf = (orientation: `${Orientation}`) => (Number(orientation) / 90) as Turn
const orientationOf = (turn: Turn) => `${turn * 90}` as `${Orientation}`

/** The Shots page: the counter playing as the screen plays it, its count, and sending it. */
export default function ShotsPage() {
  const [count, setCount] = useState(readCount)
  const [look, setLook] = useState(readLook)
  const shots = useRef<Shots | null>(null)
  shots.current ??= newShots(count, (Math.random() * 0xffffffff) >>> 0, look.drink, look.turn)
  // Sent with the counter: the preview doesn't need it.
  const place = useRef(look.place)
  const [tipped, setTipped] = useState(false)
  const [draft, setDraft] = useState('')
  const [absent, setAbsent] = useState(false)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  const [brightness, setBrightness] = useBrightness('shots')
  const flash = useFlash({
    brightness,
    screen: SCREEN,
    budget: mediaBudget(SCREEN_ID),
    source: async (): Promise<FlashSource> => {
      const s = shots.current!
      const payload = packShots(s.count, Math.floor(Date.now() / 1000), s.drink, s.turn, place.current)
      return { kind: 'ready', blob: new Blob([payload.slice().buffer], { type: SHOTS_TYPE }), type: SHOTS_TYPE }
    },
    identity: () => ({ item: 'shots', version: '1' }),
  })
  const connected = flash.monitoring
  const { sendLine, hub } = flash

  // The count and look go to the boards the sends go to: this one, boards it added (by radio), or both.
  const linked = useLinked()
  const target = useSendTarget()
  const radio = useMemo(() => targetBoards(target, linked), [target, linked])
  const self = targetsSelf(target, linked)
  const toScreen = useCallback(
    (line: string) => {
      if (self) void sendLine(line)
      if (!radio) return
      const through = hub()
      if (!through) return
      void (async () => {
        for (const board of radio) await through.command(board.mac, line).catch(() => {})
      })()
    },
    [self, radio, sendLine, hub],
  )
  /** Lines from the board the page follows: this one's own, or a linked one's passed on. */
  const fromTarget = useCallback(
    (text: string) => {
      const note = text.match(NOTE)
      if (note === null) return self
      return radio !== null && radio.some((board) => board.mac === note[1])
    },
    [self, radio],
  )

  /** A new count from this page: shown, kept, and sent to the screen if it's connected. */
  const commit = useCallback(
    (next: number, fromScreen = false) => {
      setCount(next)
      keepCount(next)
      if (!fromScreen && connected) toScreen(`shots ${next}`)
    },
    [connected, toScreen],
  )

  /** Another drink, way up or placement: shown, kept, and sent to the screen if it's connected. */
  const changeLook = useCallback(
    (next: Look, fromScreen = false) => {
      const s = shots.current!
      const before = { drink: s.drink, turn: s.turn, place: place.current }
      setShotsLook(s, next.drink, next.turn)
      place.current = next.place
      setLook(next)
      keepLook(next)
      if (fromScreen || !connected) return
      if (next.drink !== before.drink) toScreen(`shots drink ${next.drink}`)
      if (next.turn !== before.turn) toScreen(`shots turn ${next.turn}`)
      if (next.place !== before.place) toScreen(`shots place ${next.place}`)
    },
    [connected, toScreen],
  )

  function set(next: number) {
    const s = shots.current!
    setShotsCount(s, next)
    commit(s.count)
  }

  function tip(on: boolean) {
    const s = shots.current!
    setTipped(on)
    if (tiltShots(s, on)) commit(s.count)
  }

  // The screen's own count wins: it counts the real tips.
  const handled = useRef<LogLine | null>(null)
  useEffect(() => {
    const line = newestLine(flash.log, COUNT_LINE, fromTarget)
    if (!line || line === handled.current) return
    handled.current = line
    const match = line.text.match(/shots: count (\d+)/)
    setAbsent(!match)
    if (!match) return
    const reported = Number(match[1])
    if (reported !== shots.current!.count) {
      setShotsCount(shots.current!, reported)
      commit(reported, true)
    }
  }, [flash.log, commit, fromTarget])

  // And what it's pouring, which way up it stands and where it goes (older firmware doesn't say).
  const handledLook = useRef<LogLine | null>(null)
  useEffect(() => {
    const line = newestLine(flash.log, LOOK_LINE, fromTarget)
    if (!line || line === handledLook.current) return
    handledLook.current = line
    const [, name, turn, placed] = line.text.match(LOOK_LINE)!
    const drink = DRINKS.findIndex((item) => item.id === name)
    const where = PLACES.indexOf(placed as (typeof PLACES)[number])
    const next = {
      drink: drink < 0 ? 0 : drink,
      turn: (Number(turn) & 3) as Turn,
      place: (where < 0 ? place.current : where) as Place,
    }
    const s = shots.current!
    if (next.drink !== s.drink || next.turn !== s.turn || next.place !== place.current) changeLook(next, true)
  }, [flash.log, changeLook, fromTarget])

  // The preview plays at the screen's pace.
  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || typeof ImageData === 'undefined') return
    let image: ImageData | undefined
    const start = performance.now()
    let drawn = -Infinity
    let frame = requestAnimationFrame(function draw(now) {
      frame = requestAnimationFrame(draw)
      if (now - drawn < FRAME_MS) return
      drawn = now
      const s = shots.current!
      advanceShots(s, now - start)
      image = shotsImage(s, image)
      // Turned sideways, the picture changes shape.
      if (canvas.width !== image.width || canvas.height !== image.height) {
        canvas.width = image.width
        canvas.height = image.height
      }
      ctx.putImageData(image, 0, 0)
    })
    return () => cancelAnimationFrame(frame)
  }, [])

  function holdKey(event: KeyboardEvent<HTMLButtonElement>, on: boolean) {
    if (event.key !== ' ' && event.key !== 'Enter') return
    event.preventDefault()
    if (on && event.repeat) return
    tip(on)
  }

  const level = shotsLevel(count)
  const sideways = (look.turn & 1) === 1
  const drinkLabel = DRINKS[look.drink]!.label
  const standing = ORIENTATION_CHOICES.find((item) => item.value === orientationOf(look.turn))!.label.toLowerCase()
  const placed = PLACE_CHOICES[look.place]!.label.toLowerCase()
  const typed = draft.trim() === '' ? null : Number(draft)
  const typedOk = typed !== null && Number.isInteger(typed) && typed >= 0 && typed <= SHOTS_MAX

  return (
    <div className="page">
      <Header page="shots" />
      <main className="page-main shots-page">
        <div className="preview-column shots-page__preview">
          <div className="shots-preview">
            <div className="shots-preview__frame">
              <canvas
                ref={canvasRef}
                style={dimmed(brightness)}
                className={`shots-preview__canvas${sideways ? ' shots-preview__canvas--sideways' : ''}`}
                width={sideways ? 320 : 170}
                height={sideways ? 170 : 320}
                role="img"
                aria-label={`The shot counter as your screen shows it: ${drinkLabel.toLowerCase()}, at ${count}`}
              />
            </div>
            <button
              type="button"
              className={`button shots-preview__tip${tipped ? ' shots-preview__tip--held' : ''}`}
              aria-pressed={tipped}
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture?.(event.pointerId)
                tip(true)
              }}
              onPointerUp={() => tip(false)}
              onPointerCancel={() => tip(false)}
              onKeyDown={(event) => holdKey(event, true)}
              onKeyUp={(event) => holdKey(event, false)}
            >
              {tipped ? 'Tipped…' : 'Hold to tip the glass'}
            </button>
            <p className="helper shots-preview__hint">Tips it as a shot does on your screen: each tip counts one. Let go to stand it back up.</p>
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
          <p className="helper shots-page__send-note">
            Sending puts the shot counter on your screen: {drinkLabel.toLowerCase()}, {standing}, {placed}, starting from {count}.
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

        <div className="controls shots-page__controls">
          <section className="panel shots-count" aria-labelledby="shots-count-heading">
            <h2 id="shots-count-heading">Count</h2>
            <p className="shots-count__number" aria-live="polite">
              {count}
            </p>
            <div className="shots-count__buttons">
              <button type="button" className="button button-file" onClick={() => set(count - 1)} disabled={count <= 0}>
                −1
              </button>
              <button type="button" className="button button-file" onClick={() => set(count + 1)} disabled={count >= SHOTS_MAX}>
                +1
              </button>
              <button type="button" className="button button-file" onClick={() => set(0)} disabled={count === 0}>
                Reset to 0
              </button>
            </div>
            <form
              className="shots-count__set"
              onSubmit={(event) => {
                event.preventDefault()
                if (!typedOk || typed === null) return
                set(typed)
                setDraft('')
              }}
            >
              <label className="field__label" htmlFor="shots-set">
                Set to
              </label>
              <div className="shots-count__set-row">
                <input
                  id="shots-set"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={SHOTS_MAX}
                  step={1}
                  placeholder="0–999"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                />
                <button type="submit" className="button button-primary" disabled={!typedOk}>
                  Set
                </button>
              </div>
              {typed !== null && !typedOk ? <p className="board-error">A whole number from 0 to {SHOTS_MAX}.</p> : null}
            </form>
            <div className="shots-count__link" aria-live="polite">
              {connected ? (
                absent ? (
                  <p className="board-error">Your screen isn’t showing the shot counter yet. Send it over USB first.</p>
                ) : (
                  <p className="helper">Connected: the count changes on your screen too.</p>
                )
              ) : flash.usbAvailable ? (
                <>
                  <p className="helper">With your screen plugged in, connect to change its count from here. Tips on the screen show up here too.</p>
                  <button type="button" className="button button-file" onClick={flash.watchSerial} disabled={flashBusy(flash.state)}>
                    Connect over USB
                  </button>
                </>
              ) : (
                <p className="helper">{needsChromeMessage()}</p>
              )}
            </div>
          </section>

          <section className="panel shots-look" aria-labelledby="shots-look-heading">
            <h2 id="shots-look-heading">Drink and screen</h2>
            <Choice<DrinkId>
              label="Drink"
              value={DRINKS[look.drink]!.id}
              options={DRINK_CHOICES}
              onChange={(id) => changeLook({ ...look, drink: DRINKS.findIndex((item) => item.id === id) })}
            />
            <Choice
              label="How the screen stands"
              value={orientationOf(look.turn)}
              options={ORIENTATION_CHOICES}
              onChange={(value) => changeLook({ ...look, turn: turnOf(value) })}
            />
          </section>

          <section className="panel shots-place" aria-labelledby="shots-place-heading">
            <h2 id="shots-place-heading">Where it goes</h2>
            <p className="helper">
              Pick how your screen, with its board and gyro, is placed. Only the tilt that’s a shot there counts, so moving
              about doesn’t.
            </p>
            <PlacementPicker value={look.place} turn={look.turn} onChange={(next) => changeLook({ ...look, place: next })} />
          </section>

          <section className="panel shots-levels" aria-labelledby="shots-levels-heading">
            <h2 id="shots-levels-heading">How groggy</h2>
            <ol className="shots-levels__list">
              {LEVELS.map((item, index) => (
                <li key={item.range} className="shots-levels__item" aria-current={index === level ? 'step' : undefined}>
                  <span className="shots-levels__range">{item.range}</span>
                  <span>
                    <strong>{item.name}</strong> <span className="helper">{item.detail}</span>
                  </span>
                </li>
              ))}
            </ol>
          </section>

          <section className="panel shots-wiring" aria-labelledby="shots-wiring-heading">
            <h2 id="shots-wiring-heading">The gyro board</h2>
            <p className="helper">
              An MPU-9250, 6500 or 9255 board (or an MPU-6050) on I2C: <strong>SDA</strong> to <strong>GPIO 16</strong> and{' '}
              <strong>SCL</strong> to <strong>GPIO 17</strong> (GPIO 5 and 15 on the 30-pin board), ADO and FSYNC to GND, NCS to 3.3 V.
              Lay it with its pins along the same edge as the screen’s, so it can tell left from right.
            </p>
            <p className="helper">
              The beer follows it: tilt the screen and the surface stays level; tip its top back and the level rises up the glass.
              A shot throws the beer the way it was tipped.
            </p>
          </section>
        </div>
      </main>
      <Footer />
    </div>
  )
}
