import { useEffect, useId, useState, type FormEvent } from 'react'
import { boardFor, isBoardId, type BoardId } from '../../boards.ts'
import { problemFor, problemMessage } from '../../flash/copy.ts'
import { firmwareVersion, olderVersion } from '../../flash/firmware.ts'
import {
  connectSharedNetwork,
  disconnectScreenWifi,
  FIND_SCREENS_VERSION,
  networkProblem,
  onSharedNetwork,
  OWN_WIFI_ADDRESS,
  useScreenWifi,
  type ScreenWifi,
} from '../../flash/screenWifi.ts'
import {
  forgetScreen,
  networkScreensNow,
  rememberHeardScreens,
  rememberScreen,
  setSendTarget,
  updateLinkedBoard,
  useNetworkScreens,
  type NetworkScreen,
} from '../../link/linked.ts'
import { navigate } from '../../route.ts'
import Footer from '../Footer.tsx'
import Header from '../Header.tsx'
import ScreenWifiConnect from '../ScreenWifiConnect.tsx'
import OwnWifiList from './OwnWifi.tsx'
import '../board-screen.css'
import '../flash-panel.css'
import './boards-page.css'

/** A name for a screen, kept in this browser only. */
const NAME_MAX = 32
const NETWORK_NAME_KEY = 'kybernetics:shared-network'

function boardTitle(board: string | null): string {
  return board && isBoardId(board) ? boardFor(board).title : 'Unknown board'
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function messageFor(error: unknown): string {
  const { problem, detail } = problemFor(error)
  return problemMessage(problem, detail)
}

function readNetworkName(): string {
  try {
    return localStorage.getItem(NETWORK_NAME_KEY) ?? ''
  } catch {
    return ''
  }
}

function keepNetworkName(name: string) {
  try {
    localStorage.setItem(NETWORK_NAME_KEY, name)
  } catch {
    // Typed again next time.
  }
}

type Status = { kind: 'idle' } | { kind: 'working'; text: string } | { kind: 'done'; text: string } | { kind: 'error'; text: string }

/**
 * Asks a screen which screens it hears on the network (player 1.27.0 and newer) and keeps them all.
 * Returns how many it heard, itself included, or null when it can't say.
 */
async function learnFrom(bridge: ScreenWifi): Promise<number | null> {
  const heard = await bridge.screens()
  if (!heard) return null
  rememberHeardScreens(heard)
  return heard.filter((item) => item.address).length
}

/**
 * The Boards page, in the order it's used: put this phone or computer on the network the screens
 * joined (a phone's hotspot or the home Wi-Fi, firmware/main/wifi_update.h), find every screen on it
 * through any one of them (each hears the others, GET /screens), then choose what each one shows.
 * Putting a screen on the network, or finding them from a new browser, goes through one screen's own
 * Wi-Fi, below. Updates are on the Update page.
 */
export default function BoardsPage() {
  const screens = useNetworkScreens()
  const { screen, connecting, error } = useScreenWifi()
  const onNetwork = onSharedNetwork(screen)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [versions, setVersions] = useState<Partial<Record<BoardId, string>>>({})
  const [network, setNetwork] = useState(readNetworkName)
  /** Which connect the shared connection's error belongs to, so it shows once, next to it. */
  const [tried, setTried] = useState<'network' | 'own' | null>(null)
  const working = status.kind === 'working'

  // The version this site has, for each kind of board in the list.
  const boardsKey = [...new Set(screens.map((item) => item.board).filter((board): board is BoardId => Boolean(board && isBoardId(board))))]
    .sort()
    .join(',')
  useEffect(() => {
    for (const board of boardsKey ? (boardsKey.split(',') as BoardId[]) : []) {
      firmwareVersion(board)
        .then((version) => setVersions((all) => ({ ...all, [board]: version })))
        .catch(() => {})
    }
  }, [boardsKey])

  async function find() {
    setTried('network')
    setStatus({ kind: 'working', text: `Finding your screens on ${network || 'the network'}…` })
    // The ones that answered last time first: each that doesn't costs a wait.
    const known = [...networkScreensNow()].sort((a, b) => Number(b.on) - Number(a.on))
    const bridge = await connectSharedNetwork(known.map((item) => item.address))
    if (!bridge) {
      setStatus({ kind: 'error', text: NOT_FOUND })
      return
    }
    await lookAgain(bridge)
  }

  /** Learns every screen the connected one hears, then asks each how it is. */
  async function lookAgain(bridge: ScreenWifi | null = screen) {
    if (!onSharedNetwork(bridge)) return
    setStatus({ kind: 'working', text: 'Finding every screen on the network…' })
    const heard = await learnFrom(bridge)
    const all = networkScreensNow()
    setStatus({ kind: 'working', text: 'Asking each screen how it is…' })
    // All at once: each is its own screen, so the wait is the slowest one's, not all of theirs.
    const answers = await Promise.all(
      all.map(async (item) => {
        const other = item.mac === bridge.info.own ? bridge : bridge.peer(item.address)
        const ok = await other.check()
        if (ok) rememberScreen(other.info, true)
        else updateLinkedBoard(item.mac, { on: false })
        return ok
      }),
    )
    const answered = answers.filter(Boolean).length
    const count = `${answered} of ${all.length} ${all.length === 1 ? 'screen' : 'screens'} answered.`
    const older =
      heard === null
        ? ` ${bridge.info.own} can’t say which other screens are on the network: update your screens to ${FIND_SCREENS_VERSION} or newer and they find each other.`
        : ''
    setStatus({ kind: 'done', text: count + older })
  }

  async function remove(item: NetworkScreen) {
    // Off the network too, when it can be told: it goes back to making only its own Wi-Fi.
    if (onSharedNetwork(screen)) {
      setStatus({ kind: 'working', text: `Telling ${item.name} to leave the network…` })
      const other = item.mac === screen.info.own ? screen : screen.peer(item.address)
      await other.saveNetwork('', '').catch(() => {})
      if (other === screen) disconnectScreenWifi()
    }
    forgetScreen(item.mac)
    setStatus({ kind: 'done', text: `${item.name} is off your list.` })
  }

  function choose(item: NetworkScreen) {
    setSendTarget([item.mac])
    navigate('pictures')
  }

  function changeNetwork(name: string) {
    setNetwork(name)
    keepNetworkName(name.trim())
  }

  const where = network ? <strong>{network}</strong> : 'the network your screens joined'

  return (
    <div className="page">
      <Header page="boards" />
      <main className="page-main boards-page">
        <section className="panel boards-hub" aria-labelledby="boards-hub-heading">
          <h2 id="boards-hub-heading">Your screens</h2>
          <p className="helper">
            Every screen joins one Wi-Fi network: your phone’s hotspot or your home Wi-Fi. Put this phone or computer on it too, find your
            screens, then choose what each one shows.
          </p>
          {onNetwork ? (
            <div className="flash__screen" aria-live="polite">
              <p>
                Connected through <strong>{screen.info.own}</strong> at <code>{screen.info.address || screen.address}</code>{' '}
                <button type="button" className="link-button" onClick={disconnectScreenWifi} disabled={working}>
                  Disconnect
                </button>
              </p>
              <div className="boards-hub__actions">
                <button type="button" className="button button-primary" onClick={() => void lookAgain()} disabled={working}>
                  Look again
                </button>
              </div>
            </div>
          ) : screens.length ? (
            <>
              <p className="helper">
                Put this phone or computer on {where}, then find your screens. A tab from one of them opens: leave it open and come back to
                this one.
              </p>
              <div className="boards-hub__actions">
                <button type="button" className="button button-primary" onClick={() => void find()} disabled={working || connecting}>
                  {connecting && tried === 'network' ? 'Finding your screens…' : 'Find your screens'}
                </button>
              </div>
            </>
          ) : (
            <p className="helper">
              This browser doesn’t know where your screens are yet. Already on a network? Connect to any one of them over its own Wi-Fi
              below, and it tells this page where they all are. New screens: put them on the network below.
            </p>
          )}
          {error && tried === 'network' && !working ? (
            <p className="board-error" role="alert">
              {error}
            </p>
          ) : null}
          <StatusLine status={status} />
          {screens.length ? (
            <ul className="boards-list__items" aria-label="Your screens">
              {screens.map((item) => (
                <ScreenRow
                  key={item.mac}
                  item={item}
                  latest={item.board && isBoardId(item.board) ? versions[item.board] : undefined}
                  through={onNetwork && item.mac === screen.info.own}
                  disabled={working}
                  onChoose={() => choose(item)}
                  onRename={(name) => updateLinkedBoard(item.mac, { name })}
                  onRemove={() => void remove(item)}
                />
              ))}
            </ul>
          ) : null}
        </section>

        <AddScreen
          screen={screen}
          onNetwork={onNetwork}
          network={network}
          onNetworkChange={changeNetwork}
          showError={tried !== 'network'}
          onConnect={() => setTried('own')}
        />
      </main>
      <Footer />
    </div>
  )
}

const NOT_FOUND =
  'None of your screens answered. Check your phone is on the same Wi-Fi as your screens, and that they’re switched on, then try again.'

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
  if (status.kind === 'done') {
    return (
      <p className="helper" role="status">
        {status.text}
      </p>
    )
  }
  return <p className="visually-hidden" aria-live="polite" />
}

/** At this percent or less a screen says its battery is low (firmware/main/battery_core.h). */
const BATTERY_LOW = 20

/** A small battery, filled to `percent`. */
function BatteryMeter({ percent, charging }: { percent: number; charging: boolean }) {
  const tone = charging ? ' boards-battery--charging' : percent <= BATTERY_LOW ? ' boards-battery--low' : ''
  return (
    <span className={`boards-battery${tone}`} aria-hidden="true">
      <span className="boards-battery__fill" style={{ width: `${percent}%` }} />
    </span>
  )
}

function ScreenRow({
  item,
  latest,
  through,
  disabled,
  onChoose,
  onRename,
  onRemove,
}: {
  item: NetworkScreen
  latest: string | undefined
  /** This page reaches the others through this one. */
  through: boolean
  disabled: boolean
  onChoose: () => void
  onRename: (name: string) => void
  onRemove: () => void
}) {
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState(item.name)
  const [confirming, setConfirming] = useState(false)
  const nameId = useId()
  const old = Boolean(item.version && latest && olderVersion(item.version, latest))

  function submit(event: FormEvent) {
    event.preventDefault()
    const name = draft.trim()
    setRenaming(false)
    if (name && name !== item.name) onRename(name)
  }

  return (
    <li className="boards-child">
      <div className="boards-child__head">
        <span className={`boards-child__dot${item.on ? ' boards-child__dot--on' : ''}`} aria-hidden="true" />
        {renaming ? (
          <form className="boards-child__rename" onSubmit={submit}>
            <label className="visually-hidden" htmlFor={nameId}>
              Name for {item.name}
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
          <h3 className="boards-child__name">{item.name}</h3>
        )}
      </div>
      <dl className="boards-facts">
        <div>
          <dt>State</dt>
          <dd>{through ? 'Connected: the others are reached through it' : item.on ? 'Answering' : 'Not answering last time: off, or off the network'}</dd>
        </div>
        <div>
          <dt>Address</dt>
          <dd>
            {item.address}
            {item.name !== item.mac ? ` (${item.mac})` : ''}
          </dd>
        </div>
        <div>
          <dt>Board</dt>
          <dd>{boardTitle(item.board)}</dd>
        </div>
        <div>
          <dt>Firmware</dt>
          <dd>{item.version ?? '—'}</dd>
        </div>
        {typeof item.battery === 'number' || item.charging === true ? (
          <div>
            <dt>Battery</dt>
            <dd>
              <BatteryMeter percent={item.battery ?? 0} charging={item.charging === true} />
              {typeof item.battery !== 'number'
                ? 'Charging'
                : item.charging
                  ? `About ${item.battery}%, charging`
                  : `${item.battery}%${item.battery <= BATTERY_LOW ? ', low: charge it soon' : ''}`}
              {item.on ? '' : ' when it last answered'}
            </dd>
          </div>
        ) : null}
      </dl>
      {old ? (
        <p className="boards-note" role="note">
          {latest} is out.{' '}
          <button type="button" className="link-button" onClick={() => navigate('update')}>
            Update it on the Update page
          </button>
          .
        </p>
      ) : null}

      {confirming ? (
        <div className="boards-child__confirm" role="group" aria-label={`Remove ${item.name}?`}>
          <p>Remove {item.name}? It leaves the network and makes only its own Wi-Fi again, until you add it again.</p>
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
          <button type="button" className="button button-file" onClick={onChoose} disabled={disabled}>
            Choose what it shows
          </button>
          <button
            type="button"
            className="button button-file"
            onClick={() => {
              setDraft(item.name)
              setRenaming(true)
            }}
            disabled={disabled || renaming}
          >
            Rename
          </button>
          <button type="button" className="button button-file" onClick={() => setConfirming(true)} disabled={disabled}>
            Remove
          </button>
        </div>
      )}
    </li>
  )
}

/**
 * Putting a screen on the network: the phone joins that screen's own Wi-Fi, connects, and tells it
 * the network's name and password. The screen joins and says its address there, which this site
 * keeps. Each screen is told through its own Wi-Fi, so the password never goes anywhere else. A
 * screen already on the network says, the same way, where all the others are.
 */
function AddScreen({
  screen,
  onNetwork,
  network,
  onNetworkChange,
  showError,
  onConnect,
}: {
  screen: ScreenWifi | null
  onNetwork: boolean
  network: string
  onNetworkChange: (name: string) => void
  showError: boolean
  onConnect: () => void
}) {
  const [password, setPassword] = useState('')
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [heard, setHeard] = useState<{ own: string; count: number | null } | null>(null)
  const working = status.kind === 'working'
  const onOwnWifi = Boolean(screen && screen.address === OWN_WIFI_ADDRESS)
  const info = screen?.info
  const joined = Boolean(onOwnWifi && info?.network === 'joined' && info.address)

  // Connected over the own Wi-Fi of a screen already on the network: it says where all of them are.
  const joinedOwn = joined ? (info?.own ?? '') : ''
  useEffect(() => {
    if (!joinedOwn || !screen) return
    let live = true
    void learnFrom(screen).then((count) => {
      if (live) setHeard({ own: joinedOwn, count })
    })
    return () => {
      live = false
    }
  }, [joinedOwn, screen])

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!screen) return
    const name = network.trim()
    const problem = networkProblem(name, password)
    if (problem) {
      setStatus({ kind: 'error', text: problem })
      return
    }
    onNetworkChange(name)
    setStatus({ kind: 'working', text: `Telling ${screen.info.own} about ${name}…` })
    try {
      await screen.saveNetwork(name, password)
      // It joins once the answer is home; ask where it ended up, every second for 20 s.
      for (let tries = 0; tries < 20; tries++) {
        if (tries) await wait(1000)
        const ok = await screen.check()
        const now = screen.info
        if (ok && now.network === 'joined' && now.address) {
          rememberScreen(now, true)
          setStatus({ kind: 'done', text: `${now.own} joined ${now.networkName} at ${now.address}, and is on your list.` })
          return
        }
        if (ok && now.network === 'failed') {
          setStatus({ kind: 'error', text: `${now.own} couldn’t join ${name}. Check the name and password, and that the network is on and 2.4 GHz.` })
          return
        }
      }
      setStatus({
        kind: 'error',
        text: `${screen.info.own} has the network saved, but hasn’t joined yet. Keep your phone on its Wi-Fi and check the network is on, then save again.`,
      })
    } catch (error) {
      setStatus({ kind: 'error', text: messageFor(error) })
    }
  }

  const heardHere = heard && heard.own === joinedOwn ? heard.count : undefined

  return (
    <section className="panel boards-add" aria-labelledby="boards-add-heading">
      <h2 id="boards-add-heading">Put a screen on the network</h2>
      <p className="helper">
        A new screen doesn’t know your network, so you tell it once, over the screen’s own Wi-Fi. The same way, from a new phone or
        browser, any screen already on the network tells this page where all of them are.
      </p>
      <ol className="boards-add__steps">
        <li>
          <label className="update-field">
            Your network’s name
            <input
              value={network}
              onChange={(event) => onNetworkChange(event.target.value)}
              placeholder="Its name, as your phone shows it"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={working}
            />
          </label>
          <p className="helper">Your phone’s hotspot (on an iPhone, turn on Maximise Compatibility) or your home Wi-Fi. Screens use 2.4 GHz only.</p>
        </li>
        <li>
          <p>Join the screen’s own Wi-Fi: scan the QR code on it or one of these, or pick ESPER-… and type the password from the card in the box.</p>
          <OwnWifiList />
        </li>
        <li>
          {onNetwork ? (
            <p className="helper">
              You’re connected over the network. To put another screen on it,{' '}
              <button type="button" className="link-button" onClick={disconnectScreenWifi}>
                disconnect
              </button>
              , join that screen’s own Wi-Fi and connect to it.
            </p>
          ) : (
            <ScreenWifiConnect disabled={working} showError={showError} onConnect={onConnect} brief />
          )}
        </li>
        <li>
          {screen && onOwnWifi && info ? (
            <div className="boards-add__tell">
              {joined ? (
                <p className="helper" role="status">
                  {info.own} is on {info.networkName} at {info.address}
                  {heardHere === undefined
                    ? '.'
                    : heardHere === null
                      ? `. Update it to ${FIND_SCREENS_VERSION} or newer to find the other screens there through it.`
                      : heardHere > 1
                        ? `, and hears ${heardHere - 1} more ${heardHere === 2 ? 'screen' : 'screens'} there. They’re all on your list.`
                        : ', and is on your list.'}
                </p>
              ) : info.network !== 'none' ? (
                <p className="helper">
                  {info.own} has {info.networkName} saved but isn’t on it yet.
                </p>
              ) : null}
              <form className="update-creds" onSubmit={(event) => void save(event)}>
                <label className="update-field">
                  {network.trim() ? `${network.trim()}’s password` : 'The network’s password'}
                  <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="off" disabled={working} />
                </label>
                <div className="boards-child__actions">
                  <button type="submit" className="button button-primary" disabled={working || !network.trim()}>
                    {joined && info.networkName === network.trim() ? `Tell ${info.own} again` : `Put ${info.own} on ${network.trim() || 'the network'}`}
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <p>Tell it the network’s password here, and it joins and tells this page its address.</p>
          )}
          <StatusLine status={status} />
        </li>
        <li>Do the same for each screen. Then put this phone or computer back on the network and find your screens at the top.</li>
      </ol>
    </section>
  )
}
