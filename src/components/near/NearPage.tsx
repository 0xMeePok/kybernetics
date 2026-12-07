import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { problemFor, problemMessage } from '../../flash/copy.ts'
import type { FlashSource } from '../../flash/deviceAsset.ts'
import { NEAR_TYPE } from '../../flash/mediaImage.ts'
import { busy as flashBusy, useFlash } from '../../flash/useFlash.ts'
import { mediaBudget } from '../../flashLayout.ts'
import { HubError } from '../../link/hub.ts'
import { NearBoard, type NearList, type PairedBoard } from '../../near/nearBoard.ts'
import { NEAR_H, NEAR_MAX, NEAR_W, PALETTE_RGB, isHeard, nearImageData, nearMetres, packNear, type NearView } from '../../near/nearCore.ts'
import { SCREEN, SCREEN_ID } from '../../screens.ts'
import FlashPanel from '../FlashPanel.tsx'
import Footer from '../Footer.tsx'
import Header from '../Header.tsx'
import SerialPanel from '../SerialPanel.tsx'
import UpdatePanel, { FallbackMethod, RadioSteps } from '../update/UpdatePanel.tsx'
import ScreenWifiConnect from '../ScreenWifiConnect.tsx'
import { useScreenWifi } from '../../flash/screenWifi.ts'
import '../board-screen.css'
import './near-page.css'
import BrightnessPanel from '../BrightnessPanel.tsx'
import { dimmed, useBrightness } from '../../brightness.ts'

/** How often the page asks the board how near its boards are. */
const ASK_EVERY_MS = 2000
/** The board's answers to that, left out of the serial output so they don't bury the rest. */
const ASKED = /near: @(near|near-me|near-list)\b/
/** A board's name fits 23 bytes on the board: plain letters, about that many. */
const NAME_MAX = 23

/** What the preview shows before a board is connected. */
const SAMPLE: NearView = {
  own: 'Your board',
  pairing: false,
  items: [
    { name: 'Bar left', zone: 'here', cm: 25 },
    { name: 'Door', zone: 'close', cm: 160 },
    { name: 'Sam', zone: 'room', cm: 640 },
    { name: 'Patio', zone: 'far20', cm: 2500 },
    { name: 'Kitchen', zone: 'away', cm: 0 },
  ],
}

function viewOf(list: NearList): NearView {
  return {
    own: list.me.name,
    pairing: list.me.pairing,
    items: list.boards.map((board) => ({ name: board.name, zone: board.zone, cm: board.cm ?? 0 })),
  }
}

/** How near a board on the screen is, in a few words, for the preview's description. */
function inWords(item: NearView['items'][number]): string {
  switch (item.zone) {
    case 'here':
      return 'right here'
    case 'close':
    case 'room':
      return `about ${nearMetres(item.cm)} m`
    case 'far10':
      return '10 to 20 m'
    case 'far20':
      return '20 to 30 m'
    case 'far30':
      return '30 to 40 m'
    case 'far40':
      return '40 m or more'
    case 'away':
      return 'away'
    default:
      return 'not heard yet'
  }
}

/** How near, in words, for the list on the page: whole metres, as the screen shows. */
function whereIs(board: PairedBoard): string {
  switch (board.zone) {
    case 'here':
      return 'Right here'
    case 'close':
      return `Close by: about ${nearMetres(board.cm ?? 0)} m`
    case 'room':
      return `In the room: about ${nearMetres(board.cm ?? 0)} m`
    case 'far10':
      return '10 to 20 m away'
    case 'far20':
      return '20 to 30 m away'
    case 'far30':
      return '30 to 40 m away'
    case 'far40':
      return '40 m or more away'
    case 'away':
      return board.seen === null ? 'Away' : `Away: not heard for ${board.seen} s`
    default:
      return 'Not heard since the board started'
  }
}

const swatch = (index: number) => {
  const [r, g, b] = PALETTE_RGB[index % NEAR_MAX]!
  return `rgb(${r} ${g} ${b})`
}

function messageFor(error: unknown): string {
  const { problem, detail } = problemFor(error)
  if (problem === 'hub-old') {
    return 'Your board has firmware from before proximity. Update it first (“Update your boards” on this page, over Wi-Fi or with its USB cable), then connect again.'
  }
  return problemMessage(problem, detail)
}

type Status = { kind: 'idle' } | { kind: 'working'; text: string } | { kind: 'error'; text: string }

/**
 * The Proximity page: pair boards once, held together, then see how near each one is, live from the
 * board you're connected to (over its own Wi-Fi, or USB), and put the proximity screen on any of them
 * (firmware/main/near.h).
 */
export default function NearPage() {
  const [brightness, setBrightness] = useBrightness('proximity')
  const flash = useFlash({
    brightness,
    screen: SCREEN,
    budget: mediaBudget(SCREEN_ID),
    source: async (): Promise<FlashSource> => ({
      kind: 'ready',
      blob: new Blob([packNear().slice().buffer], { type: NEAR_TYPE }),
      type: NEAR_TYPE,
    }),
    identity: () => ({ item: 'near', version: '1' }),
  })
  const wifiScreen = useScreenWifi().screen
  const connected = flash.monitoring || wifiScreen !== null
  // The effects below reach the USB link through this, so they don't restart on every render.
  const flashRef = useRef(flash)
  useEffect(() => {
    flashRef.current = flash
  })
  const [heard, setList] = useState<NearList | null>(null)
  const [shownStatus, setStatus] = useState<Status>({ kind: 'idle' })
  const [pairedNow, setPairedNow] = useState<string[]>([])
  const [pairUntil, setPairUntil] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const [asking, setAsking] = useState(0) // bumped to start asking again after a failure
  const canvasRef = useRef<HTMLCanvasElement>(null)

  // Unplugged: what it last said no longer holds.
  const list = connected ? heard : null
  const status: Status = !connected && shownStatus.kind === 'working' ? { kind: 'idle' } : shownStatus
  const pairing = Boolean(list?.me.pairing)
  const secondsLeft = pairing ? Math.max(0, Math.round((pairUntil - now) / 1000)) : 0

  // Ask the board every couple of seconds while it's connected.
  useEffect(() => {
    if (!connected) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const ask = async () => {
      const port = flashRef.current.port()
      if (!port || stopped) return
      try {
        const next = await new NearBoard(port).list()
        if (stopped) return
        setList(next)
        timer = setTimeout(() => void ask(), ASK_EVERY_MS)
      } catch (error) {
        if (!stopped) setStatus({ kind: 'error', text: messageFor(error) })
      }
    }
    void ask()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [connected, asking])

  // Boards that pair while it's looking.
  useEffect(() => {
    if (!connected) return
    const port = flashRef.current.port()
    if (!port) return
    return new NearBoard(port).events((event) => {
      if (event.type === 'paired') setPairedNow((names) => [...names, event.name])
    })
  }, [connected])

  // The countdown while pairing.
  useEffect(() => {
    if (!pairing) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [pairing])

  // The preview: what the board shows now, or an example before one is connected.
  const view = list ? viewOf(list) : SAMPLE
  useEffect(() => {
    const ctx = canvasRef.current?.getContext('2d')
    if (!ctx || typeof ImageData === 'undefined') return
    ctx.putImageData(nearImageData(view), 0, 0)
  })

  function near(): NearBoard | null {
    const port = flash.port()
    return port ? new NearBoard(port) : null
  }

  async function connect() {
    if (!flash.usbAvailable && !wifiScreen) {
      setStatus({ kind: 'error', text: 'Join your board’s Wi-Fi and tap Connect first.' })
      return
    }
    setStatus({ kind: 'working', text: 'Asking your board which boards it’s paired with…' })
    try {
      const port = await flash.connectPort()
      if (!port) {
        setStatus({ kind: 'idle' })
        return
      }
      setList(await new NearBoard(port).list())
      setStatus({ kind: 'idle' })
      setAsking((n) => n + 1)
    } catch (error) {
      setStatus({ kind: 'error', text: messageFor(error) })
    }
  }

  async function startPairing() {
    const board = near()
    if (!board) return
    try {
      const seconds = await board.startPairing()
      setPairedNow([])
      setNow(Date.now())
      setPairUntil(Date.now() + seconds * 1000)
      setList(await board.list())
    } catch (error) {
      setStatus({ kind: 'error', text: messageFor(error) })
    }
  }

  async function stopPairing() {
    const board = near()
    if (!board) return
    await board.stopPairing()
    setList(await board.list().catch(() => list))
  }

  async function rename(name: string) {
    const board = near()
    if (!board) return
    try {
      await board.rename(name)
      setList(await board.list())
    } catch (error) {
      setStatus({ kind: 'error', text: messageFor(error) })
    }
  }

  const ready = connected && status.kind !== 'working'

  return (
    <div className="page">
      <Header page="proximity" />
      <main className="page-main near-page">
        <div className="preview-column near-page__preview">
          <div className="near-preview">
            <div className="near-preview__frame">
              <canvas
                ref={canvasRef}
                style={dimmed(brightness)}
                className="near-preview__canvas"
                width={NEAR_W}
                height={NEAR_H}
                role="img"
                aria-label={
                  view.items.length
                    ? `The proximity screen: ${view.items.map((item) => `${item.name}, ${inWords(item)}`).join('; ')}`
                    : 'The proximity screen, with no boards paired yet'
                }
              />
            </div>
            <p className="helper near-preview__caption">
              {list ? 'What your board shows, live.' : 'An example: connect a board to see its own.'}
            </p>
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
          <p className="helper near-page__send-note">
            Sending puts the proximity screen on a board: its paired boards on a radar, and how far each one is. Pairing works whatever a
            board shows.
          </p>
          {flash.usbAvailable ? (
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
              hide={ASKED}
            />
          ) : null}
        </div>

        <div className="controls near-page__controls">
          <section className="panel near-panel" aria-labelledby="near-board-heading">
            <h2 id="near-board-heading">Your board</h2>
            {list ? (
              <OwnName name={list.me.name} disabled={!ready} onSave={(name) => void rename(name)} />
            ) : (
              <>
                <p className="helper">Connect to one of your boards to pair it, name it, and see how near the others are.</p>
                <ScreenWifiConnect disabled={status.kind === 'working'} />
                {wifiScreen ? (
                  <button type="button" className="button button-primary" onClick={() => void connect()} disabled={status.kind === 'working'}>
                    Show its paired boards
                  </button>
                ) : flash.usbAvailable ? (
                  <p className="helper">
                    Or plug it in to this computer with a USB cable, and{' '}
                    <button type="button" className="link-button" onClick={() => void connect()} disabled={status.kind === 'working'}>
                      connect over USB
                    </button>
                    .
                  </p>
                ) : null}
              </>
            )}
            <StatusLine status={status} onRetry={connected ? () => setAsking((n) => n + 1) : null} onDismiss={() => setStatus({ kind: 'idle' })} />
          </section>

          <section className="panel near-panel" aria-labelledby="near-pair-heading">
            <h2 id="near-pair-heading">Pair a board</h2>
            <ol className="near-steps">
              <li>Switch the other board on. New boards come with the Kybernetics firmware already on them.</li>
              <li>Click “Look for a board”, then hold it right next to your board, a few centimetres apart.</li>
              <li>It flashes blue when they’re paired. Pair as many as you like, up to {NEAR_MAX}.</li>
            </ol>
            {pairing ? (
              <div className="near-pairing" aria-live="polite">
                <p>Looking for a board… {secondsLeft} s left.</p>
                {pairedNow.length ? <p>Paired: {pairedNow.join(', ')}</p> : null}
                <button type="button" className="button button-file" onClick={() => void stopPairing()}>
                  Stop looking
                </button>
              </div>
            ) : (
              <button type="button" className="button button-primary" onClick={() => void startPairing()} disabled={!ready || !list}>
                Look for a board
              </button>
            )}
            {!connected ? <p className="helper">Connect to your board first.</p> : null}
          </section>

          <section className="panel near-panel" aria-labelledby="near-list-heading">
            <h2 id="near-list-heading">Paired boards</h2>
            {!list ? (
              <p className="helper">Connect to see the boards it’s paired with.</p>
            ) : list.boards.length === 0 ? (
              <p className="helper">None yet: pair one above.</p>
            ) : (
              <ul className="near-list">
                {list.boards.map((board, index) => (
                  <PairedRow
                    key={board.mac}
                    board={board}
                    colour={swatch(index)}
                    disabled={!ready}
                    near={near}
                    onChanged={async () => {
                      const fresh = await near()?.list().catch(() => null)
                      if (fresh) setList(fresh)
                    }}
                  />
                ))}
              </ul>
            )}
          </section>

          <section className="panel near-panel" aria-labelledby="near-how-heading">
            <h2 id="near-how-heading">How near is measured</h2>
            <p>
              Every second each board says “I’m here” by radio, and how strongly it hears each of its boards. Both boards of a pair share
              what they hear, so they show the same.
            </p>
            <ul className="near-zones">
              <li>
                <strong>Right here</strong>: under 50 cm
              </li>
              <li>
                <strong>Close by</strong>: 50 cm to 3 m
              </li>
              <li>
                <strong>In the room</strong>: 3 to 10 m
              </li>
              <li>
                <strong>10 to 20 m</strong>, <strong>20 to 30 m</strong>, <strong>30 to 40 m</strong> and <strong>40 m or more</strong>: heard,
                further off (indoors, often 20–50 m at most)
              </li>
              <li>
                <strong>Away</strong>: not heard for 10 seconds
              </li>
            </ul>
            <p className="helper">
              Distances come from signal strength, so walls, people and how a board faces move them about. They’re a guide, not a tape
              measure: up to 10 m they’re in whole metres, and past that only the band. The far bands are only a few dB apart, so a board
              can jump between them. Each board allows for its own antenna by itself (a C3 Super Mini’s is weaker, so it
              doesn’t read further away than it is). Calibrating a pair at 1 m is optional and makes them closer still.
            </p>
          </section>

          <UpdatePanel
            flash={flash}
            title="Update your boards"
            intro={
              <p className="helper">
                Paired boards should all have the newest version. Update each one over Wi-Fi (no cable), or with its USB cable. Pairings
                and what they show stay.
              </p>
            }
          />
        </div>

        <div className="near-page__fallback">
          <FallbackMethod>
            <RadioSteps />
          </FallbackMethod>
        </div>
      </main>
      <Footer />
    </div>
  )
}

function StatusLine({ status, onRetry, onDismiss }: { status: Status; onRetry: (() => void) | null; onDismiss: () => void }) {
  if (status.kind === 'working') {
    return (
      <div className="flash__status" aria-live="polite">
        <p>{status.text}</p>
        <div className="flash__bar flash__bar--busy" role="progressbar" aria-label={status.text} />
      </div>
    )
  }
  if (status.kind === 'error') {
    return (
      <div className="near-error">
        <p className="board-error" role="alert">
          {status.text}
        </p>
        <div className="near-row-actions">
          {onRetry ? (
            <button
              type="button"
              className="button button-file"
              onClick={() => {
                onDismiss()
                onRetry()
              }}
            >
              Ask again
            </button>
          ) : null}
          <button type="button" className="link-button" onClick={onDismiss}>
            Dismiss
          </button>
        </div>
      </div>
    )
  }
  return <p className="visually-hidden" aria-live="polite" />
}

function OwnName({ name, disabled, onSave }: { name: string; disabled: boolean; onSave: (name: string) => void }) {
  const id = useId()
  const [draft, setDraft] = useState<string | null>(null)
  const value = draft ?? name

  function submit(event: FormEvent) {
    event.preventDefault()
    const clean = value.trim()
    if (clean && clean !== name) onSave(clean)
    setDraft(null)
  }

  return (
    <form className="near-name" onSubmit={submit}>
      <label className="field__label" htmlFor={id}>
        Its name
      </label>
      <p className="helper">On its screen, and what the boards it pairs with call it.</p>
      <div className="near-name__row">
        <input id={id} value={value} maxLength={NAME_MAX} onChange={(event) => setDraft(event.target.value)} disabled={disabled} />
        <button type="submit" className="button button-file" disabled={disabled || draft === null || !value.trim() || value.trim() === name}>
          Save
        </button>
      </div>
    </form>
  )
}

function PairedRow({
  board,
  colour,
  disabled,
  near,
  onChanged,
}: {
  board: PairedBoard
  colour: string
  disabled: boolean
  near: () => NearBoard | null
  onChanged: () => Promise<void>
}) {
  const [step, setStep] = useState<'idle' | 'calibrate' | 'forget' | 'working'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const heard = isHeard(board.zone)

  async function run(action: (board: NearBoard) => Promise<void>, done: string | null) {
    const client = near()
    if (!client) return
    setStep('working')
    setError(null)
    try {
      await action(client)
      setNote(done)
      await onChanged()
    } catch (problem) {
      setError(
        problem instanceof HubError && problem.problem === 'off' ? 'It isn’t heard right now: bring it in range and try again.' : messageFor(problem),
      )
    }
    setStep('idle')
  }

  return (
    <li className="near-board">
      <div className="near-board__head">
        <span className="near-board__swatch" style={{ background: colour }} aria-hidden="true" />
        <h3 className="near-board__name">{board.name}</h3>
      </div>
      <p className={`near-board__where${heard ? '' : ' near-board__where--gone'}`}>{whereIs(board)}</p>
      {heard ? (
        <p className="helper">
          {board.mine !== null ? `This board hears it at ${board.mine} dBm` : 'Not heard by this board yet'}
          {board.theirs !== null ? `; it hears this one at ${board.theirs} dBm` : ''}.{' '}
          {board.ref !== null ? `Calibrated: ${board.ref} dBm is 1 m.` : 'Not calibrated yet.'}
        </p>
      ) : null}
      {note ? <p className="near-note">{note}</p> : null}
      {error ? (
        <p className="board-error" role="alert">
          {error}
        </p>
      ) : null}

      {step === 'calibrate' ? (
        <div className="near-confirm" role="group" aria-label={`Calibrate ${board.name}`}>
          <p>Stand the two boards 1 m apart, wait about 15 seconds for the readings to settle, then calibrate. Both boards keep it.</p>
          <div className="near-row-actions">
            <button
              type="button"
              className="button button-primary"
              onClick={() =>
                void run((client) => client.calibrate(board.mac), 'Calibrated: what they hear each other at now counts as 1 m, on both boards.')
              }
            >
              Calibrate now
            </button>
            <button type="button" className="button button-file" onClick={() => setStep('idle')}>
              Cancel
            </button>
          </div>
        </div>
      ) : step === 'forget' ? (
        <div className="near-confirm near-confirm--danger" role="group" aria-label={`Forget ${board.name}?`}>
          <p>Forget {board.name}? This board stops showing it. Forget this one on {board.name} too, or it keeps looking for it.</p>
          <div className="near-row-actions">
            <button type="button" className="button button-file near-danger" onClick={() => void run((client) => client.forget(board.mac), null)}>
              Forget it
            </button>
            <button type="button" className="button button-file" onClick={() => setStep('idle')}>
              Keep it
            </button>
          </div>
        </div>
      ) : (
        <div className="near-row-actions">
          <button type="button" className="button button-file" onClick={() => setStep('calibrate')} disabled={disabled || step === 'working' || !heard}>
            Calibrate at 1 m
          </button>
          <button type="button" className="button button-file" onClick={() => setStep('forget')} disabled={disabled || step === 'working'}>
            Forget
          </button>
        </div>
      )}
    </li>
  )
}
