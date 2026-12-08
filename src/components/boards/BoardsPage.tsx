import { useEffect, useId, useState, type FormEvent } from 'react'
import { boardFor, isBoardId, type BoardId } from '../../boards.ts'
import { problemFor, problemMessage } from '../../flash/copy.ts'
import { firmwareVersion, olderVersion } from '../../flash/firmware.ts'
import {
  connectSharedNetwork,
  disconnectScreenWifi,
  networkProblem,
  onSharedNetwork,
  OWN_WIFI_ADDRESS,
  useScreenWifi,
  type ScreenWifi,
} from '../../flash/screenWifi.ts'
import { forgetScreen, rememberScreen, setSendTarget, updateLinkedBoard, useNetworkScreens, type NetworkScreen } from '../../link/linked.ts'
import { navigate } from '../../route.ts'
import Footer from '../Footer.tsx'
import Header from '../Header.tsx'
import ScreenWifiConnect from '../ScreenWifiConnect.tsx'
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
 * The Boards page: every screen joins one Wi-Fi network (a phone's hotspot or the home Wi-Fi), the
 * only network a screen ever joins (firmware/main/wifi_update.h). A phone on that network reaches
 * each screen straight from this site, through one screen's page (screenWifi.ts), so any of them,
 * or several at once, can be sent to. Updates are on the Update page.
 */
export default function BoardsPage() {
  const screens = useNetworkScreens()
  const { screen, connecting, error } = useScreenWifi()
  const onNetwork = onSharedNetwork(screen)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [versions, setVersions] = useState<Partial<Record<BoardId, string>>>({})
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

  async function connect() {
    setStatus({ kind: 'working', text: 'Finding your screens on the network…' })
    const bridge = await connectSharedNetwork(screens.map((item) => item.address))
    if (!bridge) {
      setStatus({ kind: 'error', text: NOT_FOUND })
      return
    }
    await checkAll(bridge)
  }

  /** Asks every screen on the list how it is, through the one this page reaches. */
  async function checkAll(bridge: ScreenWifi | null = screen) {
    if (!onSharedNetwork(bridge)) return
    setStatus({ kind: 'working', text: 'Asking each screen how it is…' })
    let answered = 0
    for (const item of screens) {
      const other = item.mac === bridge.info.own ? bridge : bridge.peer(item.address)
      if (await other.check()) {
        rememberScreen(other.info, true)
        answered++
      } else {
        updateLinkedBoard(item.mac, { on: false })
      }
    }
    setStatus({ kind: 'done', text: `${answered} of ${screens.length} ${screens.length === 1 ? 'screen' : 'screens'} answered.` })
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

  function sendTo(item: NetworkScreen) {
    setSendTarget([item.mac])
    navigate('pictures')
  }

  return (
    <div className="page">
      <Header page="boards" />
      <main className="page-main boards-page">
        <section className="panel boards-hub" aria-labelledby="boards-hub-heading">
          <h2 id="boards-hub-heading">Your screens on one network</h2>
          <p className="helper">
            Every screen joins the same Wi-Fi: your phone’s hotspot or your home Wi-Fi. With your phone on that network too, this page
            reaches each screen straight from here, so you can send to any of them, or several at once.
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
                <button type="button" className="button button-primary" onClick={() => void checkAll()} disabled={working || !screens.length}>
                  Check your screens
                </button>
              </div>
            </div>
          ) : screens.length ? (
            <>
              <p className="helper">
                Put your phone on {readNetworkName() || 'the network your screens joined'} first. A tab from one of your screens opens: leave it
                open and come back to this one.
              </p>
              <div className="boards-hub__actions">
                <button type="button" className="button button-primary" onClick={() => void connect()} disabled={working || connecting}>
                  {connecting ? 'Finding your screens…' : 'Connect to your screens'}
                </button>
              </div>
            </>
          ) : (
            <p className="helper">No screens on a network yet. Add your first one below.</p>
          )}
          {error && !working ? (
            <p className="board-error" role="alert">
              {error}
            </p>
          ) : null}
          <StatusLine status={status} />
        </section>

        <section className="panel boards-list" aria-labelledby="boards-list-heading">
          <div className="boards-list__head">
            <h2 id="boards-list-heading">Your screens</h2>
          </div>
          {screens.length === 0 ? (
            <p className="helper">None yet. Add one below.</p>
          ) : (
            <ul className="boards-list__items">
              {screens.map((item) => (
                <ScreenRow
                  key={item.mac}
                  item={item}
                  latest={item.board && isBoardId(item.board) ? versions[item.board] : undefined}
                  through={onNetwork && item.mac === screen.info.own}
                  disabled={working}
                  onSendTo={() => sendTo(item)}
                  onRename={(name) => updateLinkedBoard(item.mac, { name })}
                  onRemove={() => void remove(item)}
                />
              ))}
            </ul>
          )}
        </section>

        <AddScreen screen={screen} onNetwork={onNetwork} />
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

function ScreenRow({
  item,
  latest,
  through,
  disabled,
  onSendTo,
  onRename,
  onRemove,
}: {
  item: NetworkScreen
  latest: string | undefined
  /** This page reaches the others through this one. */
  through: boolean
  disabled: boolean
  onSendTo: () => void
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
          <button type="button" className="button button-file" onClick={onSendTo} disabled={disabled}>
            Send to it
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
 * Adding a screen: the phone joins that screen's own Wi-Fi, connects, and tells it the network's
 * name and password. The screen joins and says its address there, which this site keeps. Each
 * screen is told through its own Wi-Fi, so the password never goes anywhere else.
 */
function AddScreen({ screen, onNetwork }: { screen: ScreenWifi | null; onNetwork: boolean }) {
  const [name, setName] = useState(readNetworkName)
  const [password, setPassword] = useState('')
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const working = status.kind === 'working'
  const onOwnWifi = Boolean(screen && screen.address === OWN_WIFI_ADDRESS)
  const info = screen?.info

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!screen) return
    const network = name.trim()
    const problem = networkProblem(network, password)
    if (problem) {
      setStatus({ kind: 'error', text: problem })
      return
    }
    keepNetworkName(network)
    setStatus({ kind: 'working', text: `Telling ${screen.info.own} about ${network}…` })
    try {
      await screen.saveNetwork(network, password)
      // It joins once the answer is home; ask where it ended up.
      for (let tries = 0; tries < 10; tries++) {
        if (tries) await wait(2000)
        const ok = await screen.check()
        const now = screen.info
        if (ok && now.network === 'joined' && now.address) {
          rememberScreen(now, true)
          setStatus({ kind: 'done', text: `${now.own} joined ${now.networkName} at ${now.address}, and is on your list.` })
          return
        }
        if (ok && now.network === 'failed') {
          setStatus({ kind: 'error', text: `${now.own} couldn’t join ${network}. Check the name and password, and that the network is on and 2.4 GHz.` })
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

  return (
    <section className="panel boards-add" aria-labelledby="boards-add-heading">
      <h2 id="boards-add-heading">Add a screen to the network</h2>
      <ol className="boards-add__steps">
        <li>
          Pick the network: your phone’s hotspot (on an iPhone, turn on Maximise Compatibility) or your home Wi-Fi. Screens use 2.4 GHz
          only. Every screen joins the same one.
        </li>
        <li>Join the screen’s own Wi-Fi: scan the QR code on it, or pick ESPER-… and type the password from the card in the box.</li>
        <li>Connect to it here, then type the network’s name and password and save. The screen joins and tells this page its address.</li>
        <li>Do the same for each screen. Then put your phone back on the network and connect to your screens at the top of this page.</li>
      </ol>
      {onNetwork ? (
        <p className="helper">
          You’re connected over the network. To add a screen,{' '}
          <button type="button" className="link-button" onClick={disconnectScreenWifi}>
            disconnect
          </button>
          , join that screen’s own Wi-Fi and connect to it.
        </p>
      ) : (
        <ScreenWifiConnect disabled={working} />
      )}
      {screen && onOwnWifi ? (
        <form className="update-creds" onSubmit={(event) => void save(event)}>
          {info && info.network !== 'none' ? (
            <p className="helper">
              {info.own} has {info.networkName} saved{info.network === 'joined' ? `, at ${info.address}` : ''}.
            </p>
          ) : null}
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
              Add {screen.info.own}
            </button>
          </div>
        </form>
      ) : null}
      <StatusLine status={status} />
    </section>
  )
}
