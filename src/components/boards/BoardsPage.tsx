import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { boardFor, isBoardId, type BoardId } from '../../boards.ts'
import { needsChromeMessage, problemFor, problemMessage } from '../../flash/copy.ts'
import { firmwareVersion, loadFirmware, olderVersion, playerPart } from '../../flash/firmware.ts'
import { busy as flashBusy, useFlash } from '../../flash/useFlash.ts'
import { networkProblem, useScreenWifi, type ScreenWifi } from '../../flash/screenWifi.ts'
import { ownWifiName, takesWifiUpdates, WIFI_UPDATE_VERSION } from '../../flash/wifiUpdate.ts'
import { mediaBudget } from '../../flashLayout.ts'
import type { Hub } from '../../link/hub.ts'
import type { HubMe, LinkedBoard } from '../../link/hubLines.ts'
import { setLinked, setSendTarget, useLinked } from '../../link/linked.ts'
import { navigate } from '../../route.ts'
import { SCREEN, SCREEN_ID } from '../../screens.ts'
import Footer from '../Footer.tsx'
import Header from '../Header.tsx'
import SerialPanel from '../SerialPanel.tsx'
import ScreenWifiConnect from '../ScreenWifiConnect.tsx'
import UpdatePanel, { FallbackMethod } from '../update/UpdatePanel.tsx'
import WifiUpdateDialog from '../update/WifiUpdateDialog.tsx'
import '../board-screen.css'
import '../flash-panel.css'
import './boards-page.css'

/** What each linked board shows, by media kind (firmware/main/media_format.h). */
const SHOWING: Record<number, string> = {
  1: 'A picture',
  2: 'A GIF',
  3: 'A text design',
  4: 'The shot counter',
  5: 'The digital clock',
}

/** A board's name fits 23 bytes on the hub (LINK_NAME_LEN): plain letters, about that many. */
const NAME_MAX = 23

function signal(rssi: number | null): string {
  if (rssi === null) return ''
  const words = rssi >= -55 ? 'Strong' : rssi >= -70 ? 'Good' : rssi >= -80 ? 'Weak' : 'Very weak'
  return `${words} signal (${rssi} dBm)`
}

function boardTitle(board: string | null): string {
  return board && isBoardId(board) ? boardFor(board).title : 'Unknown board'
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type Status = { kind: 'idle' } | { kind: 'working'; text: string } | { kind: 'ready' } | { kind: 'error'; text: string }

/** One board's update or removal under way, or how it ended. */
type Job = { what: 'update' | 'remove' | 'rename'; fraction: number | null; error?: string; done?: boolean }

function messageFor(error: unknown): string {
  const { problem, detail } = problemFor(error)
  return problemMessage(problem, detail)
}

/**
 * The Boards page: one screen, reached over its own Wi-Fi (or USB), adds others held right next to
 * it, then sends them pictures and commands by radio (firmware/main/link.h). Screens can also all
 * join one Wi-Fi network, so a phone on that network reaches each of them; that's the only place a
 * screen joins another network (wifi_update.h). Each board updates over its own Wi-Fi; updating by
 * radio is the fallback, in a dropdown at the end.
 */
export default function BoardsPage() {
  const flash = useFlash({
    screen: SCREEN,
    budget: mediaBudget(SCREEN_ID),
    source: async () => {
      throw new Error('Nothing to send from this page.')
    },
    identity: () => null,
  })
  const linked = useLinked()
  const me = linked.me
  const [shownStatus, setStatus] = useState<Status>({ kind: 'idle' })
  const [lookingFor, setAdding] = useState<{ until: number; added: string[] } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [jobs, setJobs] = useState<Record<string, Job>>({})
  const [versions, setVersions] = useState<Partial<Record<BoardId, string>>>({})
  const stopListening = useRef<(() => void) | null>(null)
  /** The board being updated over Wi-Fi, with the guide open. */
  const [wifiFor, setWifiFor] = useState<LinkedBoard | null>(null)
  const wifiScreen = useScreenWifi().screen
  const connected = flash.monitoring || wifiScreen !== null
  // Unplugged or stopped: nothing is being done with it any more.
  const status: Status = !connected && (shownStatus.kind === 'ready' || shownStatus.kind === 'working') ? { kind: 'idle' } : shownStatus
  const adding = connected ? lookingFor : null

  // The version this site installs, for each kind of board in the list.
  const boardsInUse = [me?.board, ...linked.children.map((child) => child.board)].filter(
    (board): board is BoardId => typeof board === 'string' && isBoardId(board),
  )
  const boardsKey = [...new Set(boardsInUse)].sort().join(',')
  useEffect(() => {
    for (const board of boardsKey ? (boardsKey.split(',') as BoardId[]) : []) {
      firmwareVersion(board)
        .then((version) => setVersions((all) => ({ ...all, [board]: version })))
        .catch(() => {})
    }
  }, [boardsKey])

  // The countdown while adding.
  useEffect(() => {
    if (!adding) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [adding])

  // Unplugged or stopped: nothing to listen to.
  useEffect(() => {
    if (!connected) {
      stopListening.current?.()
      stopListening.current = null
    }
  }, [connected])

  useEffect(() => () => stopListening.current?.(), [])

  const setJob = useCallback((mac: string, job: Job | null) => {
    setJobs((all) => {
      const next = { ...all }
      if (job) next[mac] = job
      else delete next[mac]
      return next
    })
  }, [])

  async function refresh(hub: Hub, ping: boolean) {
    const list = await hub.list(ping)
    setLinked(list)
    return list
  }

  async function connect() {
    if (!flash.usbAvailable && !wifiScreen) {
      setStatus({ kind: 'error', text: needsChromeMessage() })
      return
    }
    setStatus({ kind: 'working', text: 'Asking your main screen which boards it has…' })
    try {
      const hub = await flash.connectHub()
      if (!hub) {
        setStatus({ kind: 'idle' })
        return
      }
      await refresh(hub, true)
      setStatus({ kind: 'ready' })
    } catch (error) {
      setStatus({ kind: 'error', text: messageFor(error) })
    }
  }

  async function check() {
    const hub = flash.hub()
    if (!hub) return void connect()
    setStatus({ kind: 'working', text: 'Asking each board how it is…' })
    try {
      await refresh(hub, true)
      setStatus({ kind: 'ready' })
    } catch (error) {
      setStatus({ kind: 'error', text: messageFor(error) })
    }
  }

  async function startAdding() {
    const hub = flash.hub()
    if (!hub) return
    stopListening.current?.()
    stopListening.current = hub.events((event) => {
      if (event.type === 'added') {
        setAdding((current) => (current ? { ...current, added: [...current.added, event.name] } : current))
        void refresh(hub, false).catch(() => {})
      }
      if (event.type === 'adding' && event.seconds === 0) {
        setAdding(null)
        stopListening.current?.()
        stopListening.current = null
      }
    })
    try {
      const seconds = await hub.startAdding()
      setNow(Date.now())
      setAdding({ until: Date.now() + seconds * 1000, added: [] })
    } catch (error) {
      stopListening.current?.()
      stopListening.current = null
      setStatus({ kind: 'error', text: messageFor(error) })
    }
  }

  async function stopAdding() {
    await flash.hub()?.stopAdding()
    setAdding(null)
  }

  async function rename(child: LinkedBoard, name: string) {
    const hub = flash.hub()
    if (!hub) return
    setJob(child.mac, { what: 'rename', fraction: null })
    try {
      await hub.rename(child.mac, name)
      await refresh(hub, false)
      setJob(child.mac, null)
    } catch (error) {
      setJob(child.mac, { what: 'rename', fraction: null, error: messageFor(error) })
    }
  }

  async function remove(child: LinkedBoard) {
    const hub = flash.hub()
    if (!hub) return
    setJob(child.mac, { what: 'remove', fraction: null })
    try {
      await hub.forget(child.mac)
      await refresh(hub, false)
      setJob(child.mac, null)
    } catch (error) {
      setJob(child.mac, { what: 'remove', fraction: null, error: messageFor(error) })
    }
  }

  /** The hub copies its own firmware when it can (same board, newest version); otherwise it comes from here. */
  async function update(child: LinkedBoard) {
    const hub = flash.hub()
    if (!hub || !me) return
    const progress = (fraction: number) => setJob(child.mac, { what: 'update', fraction })
    progress(0)
    try {
      const sameBoard = child.board === me.board
      const hubCurrent = isBoardId(me.board) && versions[me.board] === me.version
      if (sameBoard && hubCurrent) {
        await hub.copyFirmware(child.mac, progress)
      } else if (child.board && isBoardId(child.board)) {
        await hub.sendFirmware(child.mac, playerPart(await loadFirmware(child.board)), progress)
      } else {
        throw new Error("This board didn't say which kind it is. Plug it in and update it over USB.")
      }
      setJob(child.mac, { what: 'update', fraction: 1, done: true })
      // It restarts on the new firmware: ask again once it's back.
      await wait(6000)
      await refresh(hub, true).catch(() => {})
      setJob(child.mac, null)
    } catch (error) {
      setJob(child.mac, { what: 'update', fraction: null, error: messageFor(error) })
    }
  }

  async function updateAll() {
    for (const child of linked.children) {
      if (child.on && child.version && child.board && isBoardId(child.board)) {
        const latest = versions[child.board]
        if (latest && olderVersion(child.version, latest)) await update(child)
      }
    }
  }

  async function leave() {
    const hub = flash.hub()
    if (!hub) return
    setStatus({ kind: 'working', text: 'Leaving…' })
    try {
      const after = await hub.leave()
      setLinked({ me: after, children: [] })
      setStatus({ kind: 'ready' })
    } catch (error) {
      setStatus({ kind: 'error', text: messageFor(error) })
    }
  }

  function sendTo(child: LinkedBoard) {
    setSendTarget([child.mac])
    navigate('pictures')
  }

  const ready = connected && status.kind !== 'working'
  const hubLatest = me && isBoardId(me.board) ? versions[me.board] : undefined
  const hubOld = Boolean(me && hubLatest && olderVersion(me.version, hubLatest))
  const updatable = linked.children.filter(
    (child) => child.on && child.version && child.board && isBoardId(child.board) && versions[child.board] && olderVersion(child.version, versions[child.board]!),
  )
  const anyJob = Object.values(jobs).some((job) => !job.error && !job.done)
  const secondsLeft = adding ? Math.max(0, Math.round((adding.until - now) / 1000)) : 0

  return (
    <div className="page">
      <Header page="boards" />
      <main className="page-main boards-page">
        <section className="panel boards-hub" aria-labelledby="boards-hub-heading">
          <h2 id="boards-hub-heading">Your main screen</h2>
          <p className="helper">
            Your phone talks to one screen, your main screen, and it passes everything on to the others by radio.
          </p>
          {me ? <HubSummary me={me} latest={hubLatest} via={flash.monitoring ? 'usb' : wifiScreen ? wifiScreen.info.own : null} /> : null}
          <ScreenWifiConnect shared disabled={status.kind === 'working'} />
          {!connected && flash.usbAvailable ? (
            <p className="helper">
              Or plug it in to this computer with a USB cable, and{' '}
              <button type="button" className="link-button" onClick={() => void connect()} disabled={status.kind === 'working'}>
                connect over USB
              </button>
              .
            </p>
          ) : null}
          {connected ? (
            <div className="boards-hub__actions">
              <button type="button" className="button button-primary" onClick={() => void check()} disabled={!ready || anyJob || Boolean(adding)}>
                {me ? 'Check the boards again' : 'Show its boards'}
              </button>
            </div>
          ) : null}
          {hubOld ? (
            <p className="boards-note" role="note">
              Your main screen runs firmware {me!.version}; this site has {hubLatest}. Update it first, just below, then the others.
            </p>
          ) : null}
          <StatusLine status={status} />
        </section>

        {me && hubOld ? (
          <UpdatePanel
            flash={flash}
            title="Update your main screen"
            intro={<p className="helper">Do this one first: it passes sends on to the others. What it shows stays on it.</p>}
            board={me.board}
            version={me.version}
            name="your main screen"
            wifiName={wifiScreen?.info.own ?? null}
            onDone={() => void wait(6000).then(check)}
          />
        ) : null}

        {me?.role === 'child' ? (
          <section className="panel" aria-labelledby="boards-child-heading">
            <h2 id="boards-child-heading">It’s linked to another board</h2>
            <p>
              This board takes what <strong>{me.hubName ?? 'another board'}</strong> sends it, so it can’t add boards of its own. To run
              others from it, make it leave first.
            </p>
            <button type="button" className="button button-file" onClick={() => void leave()} disabled={!ready}>
              Leave {me.hubName ?? 'that board'}
            </button>
          </section>
        ) : (
          <>
            <section className="panel boards-list" aria-labelledby="boards-list-heading">
              <div className="boards-list__head">
                <h2 id="boards-list-heading">Boards it runs</h2>
              </div>
              {linked.children.length === 0 ? (
                <p className="helper">None yet. Add one below.</p>
              ) : (
                <ul className="boards-list__items">
                  {linked.children.map((child) => (
                    <ChildRow
                      key={child.mac}
                      child={child}
                      latest={child.board && isBoardId(child.board) ? versions[child.board] : undefined}
                      job={jobs[child.mac] ?? null}
                      disabled={!ready || Boolean(adding) || (anyJob && !jobs[child.mac])}
                      onRename={(name) => void rename(child, name)}
                      onRemove={() => void remove(child)}
                      onUpdate={() => setWifiFor(child)}
                      onSendTo={() => sendTo(child)}
                      onDismiss={() => setJob(child.mac, null)}
                    />
                  ))}
                </ul>
              )}
            </section>

            <section className="panel boards-add" aria-labelledby="boards-add-heading">
              <h2 id="boards-add-heading">Add a board</h2>
              <ol className="boards-add__steps">
                <li>Switch it on. A new screen comes with the Kybernetics firmware already on it.</li>
                <li>Click “Look for boards”, then hold it right next to your main screen, a few centimetres apart.</li>
              </ol>
              {adding ? (
                <div className="boards-add__looking" aria-live="polite">
                  <p>
                    Looking for boards… {secondsLeft} s left. A board that joins flashes green.
                  </p>
                  {adding.added.length ? <p>Added: {adding.added.join(', ')}</p> : null}
                  <button type="button" className="button button-file" onClick={() => void stopAdding()}>
                    Stop looking
                  </button>
                </div>
              ) : (
                <button type="button" className="button button-primary" onClick={() => void startAdding()} disabled={!ready || anyJob}>
                  Look for boards
                </button>
              )}
              {!connected ? <p className="helper">Connect to your main screen first, at the top of this page.</p> : null}
            </section>
          </>
        )}

        {me?.role === 'child' ? null : <SharedNetwork screen={wifiScreen} />}

        {flash.usbAvailable ? (
          <SerialPanel
            log={flash.log}
            expected={null}
            monitoring={flash.monitoring}
            busy={flashBusy(flash.state)}
            onWatch={flash.watchSerial}
            onRestart={flash.restartScreen}
            onStop={flash.stopSerial}
            knownUrl={null}
            onUseScreen={flash.useScreen}
            usbAvailable={flash.usbAvailable}
            wifiLog={flash.wifiLog}
            onWatchWifi={flash.startWifiLog}
            onStopWifi={flash.stopWifiLog}
          />
        ) : null}

        {me?.role === 'child' ? null : (
          <FallbackMethod>
            <RadioFallback
              connected={connected}
              hubOld={hubOld}
              boards={linked.children}
              updatable={updatable}
              versions={versions}
              jobs={jobs}
              busy={!ready || anyJob || Boolean(adding)}
              onUpdate={(child) => void update(child)}
              onUpdateAll={() => void updateAll()}
              onDismiss={(mac) => setJob(mac, null)}
            />
          </FallbackMethod>
        )}

        {wifiFor ? (
          <WifiUpdateDialog
            onClose={() => setWifiFor(null)}
            name={wifiFor.name}
            board={wifiFor.board && isBoardId(wifiFor.board) ? wifiFor.board : null}
            boardKnown={Boolean(wifiFor.board && isBoardId(wifiFor.board))}
            version={wifiFor.version}
            wifiName={ownWifiName(wifiFor.mac)}
            onDone={() => setStatus({ kind: 'idle' })}
          />
        ) : null}
      </main>
      <Footer />
    </div>
  )
}

function HubSummary({ me, latest, via }: { me: HubMe; latest: string | undefined; via: string | null }) {
  return (
    <dl className="boards-facts">
      <div>
        <dt>Board</dt>
        <dd>{boardTitle(me.board)}</dd>
      </div>
      <div>
        <dt>Firmware</dt>
        <dd>
          {me.version}
          {latest && olderVersion(me.version, latest) ? ` (${latest} available)` : ''}
        </dd>
      </div>
      <div>
        <dt>Connection</dt>
        <dd>{via === 'usb' ? 'Connected over USB' : via ? `Connected over its Wi-Fi (${via})` : 'Not connected'}</dd>
      </div>
    </dl>
  )
}

function StatusLine({ status }: { status: Status }) {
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
      <p className="board-error" role="alert">
        {status.text}
      </p>
    )
  }
  return <p className="visually-hidden" aria-live="polite" />
}

function ChildRow({
  child,
  latest,
  job,
  disabled,
  onRename,
  onRemove,
  onUpdate,
  onSendTo,
  onDismiss,
}: {
  child: LinkedBoard
  latest: string | undefined
  job: Job | null
  disabled: boolean
  onRename: (name: string) => void
  onRemove: () => void
  onUpdate: () => void
  onSendTo: () => void
  onDismiss: () => void
}) {
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState(child.name)
  const [confirming, setConfirming] = useState(false)
  const nameId = useId()
  const old = Boolean(child.version && latest && olderVersion(child.version, latest))
  const working = Boolean(job && !job.error && !job.done)
  const wifiReady = takesWifiUpdates(child.version)

  function submit(event: FormEvent) {
    event.preventDefault()
    const name = draft.trim()
    if (!name) return
    setRenaming(false)
    if (name !== child.name) onRename(name)
  }

  return (
    <li className="boards-child">
      <div className="boards-child__head">
        <span className={`boards-child__dot${child.on ? ' boards-child__dot--on' : ''}`} aria-hidden="true" />
        {renaming ? (
          <form className="boards-child__rename" onSubmit={submit}>
            <label className="visually-hidden" htmlFor={nameId}>
              Name for {child.name}
            </label>
            <input id={nameId} value={draft} maxLength={NAME_MAX} onChange={(event) => setDraft(event.target.value)} autoFocus />
            <button type="submit" className="button button-file">
              Save
            </button>
            <button type="button" className="link-button" onClick={() => setRenaming(false)}>
              Cancel
            </button>
          </form>
        ) : (
          <h3 className="boards-child__name">{child.name}</h3>
        )}
      </div>
      <dl className="boards-facts">
        <div>
          <dt>State</dt>
          <dd>{child.on ? signal(child.rssi) || 'Answering' : 'Not answering: off, or out of range'}</dd>
        </div>
        <div>
          <dt>Showing</dt>
          <dd>{child.on ? (child.kind ? (SHOWING[child.kind] ?? 'Something') : 'Nothing yet (its test card)') : '—'}</dd>
        </div>
        <div>
          <dt>Board</dt>
          <dd>{boardTitle(child.board)}</dd>
        </div>
        <div>
          <dt>Firmware</dt>
          <dd>
            {child.version ?? '—'}
            {old ? ` (${latest} available)` : ''}
          </dd>
        </div>
      </dl>

      {job && job.what !== 'update' ? <JobLine job={job} onDismiss={onDismiss} /> : null}
      {job && job.what === 'update' && !job.error ? <p className="helper">Updating by radio: see the fallback method at the bottom of the page.</p> : null}
      {old && !wifiReady ? (
        <p className="boards-note" role="note">
          {child.name} has firmware {child.version}, from before Wi-Fi updates ({WIFI_UPDATE_VERSION}). Update it once with a USB cable
          (on the Update page), or by radio with the fallback method at the bottom of this page. After that it updates over Wi-Fi.
        </p>
      ) : null}

      {confirming ? (
        <div className="boards-child__confirm" role="group" aria-label={`Remove ${child.name}?`}>
          <p>Remove {child.name}? It stops taking sends from this board until you add it again.</p>
          <div className="boards-child__actions">
            <button
              type="button"
              className="button button-file boards-child__danger"
              onClick={() => {
                setConfirming(false)
                onRemove()
              }}
            >
              Remove it
            </button>
            <button type="button" className="button button-file" onClick={() => setConfirming(false)}>
              Keep it
            </button>
          </div>
        </div>
      ) : (
        <div className="boards-child__actions">
          <button type="button" className="button button-file" onClick={onSendTo} disabled={disabled || working}>
            Send to it
          </button>
          {old && wifiReady ? (
            <button type="button" className="button button-primary boards-child__update" onClick={onUpdate} disabled={working}>
              Update to {latest} over Wi-Fi
            </button>
          ) : null}
          <button
            type="button"
            className="button button-file"
            onClick={() => {
              setDraft(child.name)
              setRenaming(true)
            }}
            disabled={disabled || working || renaming}
          >
            Rename
          </button>
          <button type="button" className="button button-file" onClick={() => setConfirming(true)} disabled={disabled || working}>
            Remove
          </button>
        </div>
      )}
    </li>
  )
}

/**
 * The fallback: your main screen passes the update on by radio. For boards from before Wi-Fi
 * updates, or when Wi-Fi and USB don't work out.
 */
function RadioFallback({
  connected,
  hubOld,
  boards,
  updatable,
  versions,
  jobs,
  busy,
  onUpdate,
  onUpdateAll,
  onDismiss,
}: {
  connected: boolean
  hubOld: boolean
  boards: LinkedBoard[]
  updatable: LinkedBoard[]
  versions: Partial<Record<BoardId, string>>
  jobs: Record<string, Job>
  busy: boolean
  onUpdate: (child: LinkedBoard) => void
  onUpdateAll: () => void
  onDismiss: (mac: string) => void
}) {
  // Boards that can take it now, and any still showing how their update went.
  const rows = boards.filter((child) => updatable.includes(child) || jobs[child.mac]?.what === 'update')
  const off = boards.filter((child) => !child.on && child.board && isBoardId(child.board) && child.version && versions[child.board] && olderVersion(child.version, versions[child.board]!))
  return (
    <>
      <p>
        Your main screen passes the update on by radio to a board it runs. It needs no Wi-Fi, but it’s slower, and the two boards
        have to stay near each other until it’s done. Use it for boards from before Wi-Fi updates ({WIFI_UPDATE_VERSION}), or when
        updating over Wi-Fi or with a cable didn’t work.
      </p>
      <ol className="update-list">
        <li>Update your main screen first, if the top of this page says there’s a newer version.</li>
        <li>Connect to it at the top of this page, and switch on the board you want to update.</li>
        <li>Click “Update by radio” next to that board, below. Keep the two within a few metres of each other until it says it’s done. It restarts by itself.</li>
      </ol>
      {!connected ? (
        <p className="helper">Connect to your main screen first, at the top of this page.</p>
      ) : hubOld ? (
        <p className="boards-note" role="note">
          Update your main screen first (at the top of this page): it can only pass on an update it has itself.
        </p>
      ) : rows.length === 0 ? (
        <p className="helper">{boards.length ? 'Every board that’s on is up to date.' : 'No boards added yet.'}</p>
      ) : (
        <ul className="boards-radio">
          {rows.map((child) => {
            const job = jobs[child.mac]?.what === 'update' ? jobs[child.mac]! : null
            const latest = child.board && isBoardId(child.board) ? versions[child.board] : undefined
            return (
              <li key={child.mac} className="boards-radio__item">
                <p>
                  <strong>{child.name}</strong>: {child.version ?? '—'}
                  {latest ? ` → ${latest}` : ''}
                </p>
                {job ? (
                  <JobLine job={job} onDismiss={() => onDismiss(child.mac)} />
                ) : (
                  <button type="button" className="button button-file" onClick={() => onUpdate(child)} disabled={busy}>
                    Update by radio
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {connected && !hubOld && updatable.length > 1 ? (
        <button type="button" className="button button-file" onClick={onUpdateAll} disabled={busy}>
          Update all by radio ({updatable.length})
        </button>
      ) : null}
      {off.length ? (
        <p className="helper">
          Not answering, so switch {off.length === 1 ? 'it' : 'them'} on to update: {off.map((child) => child.name).join(', ')}.
        </p>
      ) : null}
    </>
  )
}

type NetworkTask = { status: 'idle' } | { status: 'working'; text: string } | { status: 'done'; text: string } | { status: 'failed'; text: string }

/**
 * Every screen on one Wi-Fi network (a phone's hotspot or the home Wi-Fi), so a phone on that
 * network reaches them without joining a screen's own Wi-Fi: Boards is the only place a screen
 * joins another network. Each screen is told through its own Wi-Fi, one at a time, so the password
 * never goes over the radio.
 */
function SharedNetwork({ screen }: { screen: ScreenWifi | null }) {
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [task, setTask] = useState<NetworkTask>({ status: 'idle' })
  const info = screen?.info
  const working = task.status === 'working'
  const onOwnWifi = Boolean(screen && /^http:\/\/192\.168\.4\.1\//.test(screen.address))

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!screen) return
    const problem = networkProblem(name, password)
    if (problem) {
      setTask({ status: 'failed', text: problem })
      return
    }
    setTask({ status: 'working', text: `Telling ${screen.info.own} about ${name.trim()}…` })
    try {
      await screen.saveNetwork(name.trim(), password)
      setPassword('')
      // It joins once the answer is home; ask where it ended up.
      for (let tries = 0; tries < 10; tries++) {
        await wait(2000)
        const now = await screen.refresh().catch(() => null)
        if (now?.network === 'joined' && now.address) {
          setTask({ status: 'done', text: `${now.own} joined ${now.networkName}. Its address there is ${now.address}.` })
          return
        }
        if (now?.network === 'failed') break
      }
      setTask({
        status: 'done',
        text: `Saved on ${screen.info.own}. It joins ${name.trim()} whenever it’s in range. If your phone left the screen’s Wi-Fi, join it again to see its address here.`,
      })
    } catch (error) {
      setTask({ status: 'failed', text: messageFor(error) })
    }
  }

  async function forget() {
    if (!screen) return
    setTask({ status: 'working', text: `Telling ${screen.info.own} to forget ${screen.info.networkName}…` })
    try {
      await screen.saveNetwork('', '')
      await screen.refresh().catch(() => null)
      setTask({ status: 'done', text: `${screen.info.own} only makes its own Wi-Fi now.` })
    } catch (error) {
      setTask({ status: 'failed', text: messageFor(error) })
    }
  }

  return (
    <details className="panel boards-network">
      <summary>
        <h2>Put your screens on one Wi-Fi network</h2>
        <span className="helper">Optional: keeps your phone on its hotspot or your home Wi-Fi while you use your screens.</span>
      </summary>
      <ol className="boards-add__steps">
        <li>
          Pick the network: your phone’s hotspot (on an iPhone, turn on Maximise Compatibility) or your home Wi-Fi. Screens use 2.4 GHz
          only.
        </li>
        <li>
          Join one screen’s own Wi-Fi, connect to it at the top of this page, and save the network below. Do this for every screen: each
          one needs the password, and a password never goes over the radio.
        </li>
        <li>Put every screen on the same network, or none: screens on different networks can’t reach each other by radio.</li>
        <li>
          Switch your phone back to that network, then connect to your main screen at the top of this page with its address on the
          network (“Screens on one Wi-Fi network”).
        </li>
      </ol>
      {info ? (
        <p className="helper">
          {info.own}:{' '}
          {info.network === 'none'
            ? 'no network saved, only its own Wi-Fi.'
            : info.network === 'joined'
              ? `on ${info.networkName} at ${info.address}.`
              : info.network === 'failed'
                ? `can’t join ${info.networkName} right now. Check the network is on and the password is right.`
                : `${info.networkName} saved; joins it when it’s in range.`}
        </p>
      ) : (
        <p className="helper">Connect to a screen at the top of this page first.</p>
      )}
      {screen && onOwnWifi ? (
        <form className="update-creds" onSubmit={(event) => void save(event)}>
          <label className="update-field">
            Wi-Fi network name
            <input value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={working} />
          </label>
          <label className="update-field">
            Wi-Fi password
            <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="off" disabled={working} />
          </label>
          <div className="boards-child__actions">
            <button type="submit" className="button button-primary" disabled={working || !name.trim()}>
              Save on {screen.info.own}
            </button>
            {info && info.network !== 'none' ? (
              <button type="button" className="button button-file" onClick={() => void forget()} disabled={working}>
                Forget {info.networkName}
              </button>
            ) : null}
          </div>
        </form>
      ) : screen ? (
        <p className="helper">To change the network, join {screen.info.own}’s own Wi-Fi and connect to it there.</p>
      ) : null}
      {task.status === 'working' ? <StatusLine status={{ kind: 'working', text: task.text }} /> : null}
      {task.status === 'done' ? (
        <p className="update-ok" role="status">
          {task.text}
        </p>
      ) : null}
      {task.status === 'failed' ? <StatusLine status={{ kind: 'error', text: task.text }} /> : null}
    </details>
  )
}

function JobLine({ job, onDismiss }: { job: Job; onDismiss: () => void }) {
  if (job.error) {
    return (
      <div className="flash__status flash__status--dismissable" aria-live="assertive">
        <button type="button" className="flash__dismiss" aria-label="Dismiss" title="Dismiss" onClick={onDismiss}>
          ×
        </button>
        <p className="board-error" role="alert">
          {job.error}
        </p>
      </div>
    )
  }
  const text =
    job.what === 'update'
      ? job.done
        ? 'Updated. It’s restarting on the new firmware…'
        : 'Updating its firmware by radio…'
      : job.what === 'remove'
        ? 'Removing…'
        : 'Renaming…'
  if (job.fraction === null || job.done) {
    return (
      <div className="flash__status" aria-live="polite">
        <p>{text}</p>
        <div className="flash__bar flash__bar--busy" role="progressbar" aria-label={text} />
      </div>
    )
  }
  const value = Math.round(job.fraction * 100)
  return (
    <div className="flash__status" aria-live="polite">
      <p>
        {text} {value}%
      </p>
      <div className="flash__bar" role="progressbar" aria-label={text} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}>
        <span style={{ width: `${value}%` }} />
      </div>
    </div>
  )
}
