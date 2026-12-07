import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { boardFor, boards, isBoardId, readBoard, saveBoard, type BoardId } from '../../boards.ts'
import { connectScreenWifi, disconnectScreenWifi, ScreenWifiError, useScreenWifi } from '../../flash/screenWifi.ts'
import { loadPlayer, takesWifiUpdates, WIFI_UPDATE_VERSION, type Player } from '../../flash/wifiUpdate.ts'
import '../board-screen.css'
import '../flash-panel.css'
import './update.css'

export type WifiUpdateDialogProps = {
  onClose: () => void
  /** The screen being updated, for headings ("Bar left"); left out: "your screen". */
  name?: string
  board: BoardId | null
  /** True when the board is known for sure (it said which it is), so it isn't asked. */
  boardKnown?: boolean
  /** Its firmware now, if known. */
  version?: string | null
  /** Its own Wi-Fi's name (ESPER-A1B2C3), when known. */
  wifiName?: string | null
  onDone?: (version: string) => void
}

type StepId = 'download' | 'join' | 'send'
const STEPS: StepId[] = ['download', 'join', 'send']

type Download = { status: 'idle' } | { status: 'loading' } | { status: 'ready'; player: Player } | { status: 'failed'; message: string }

type Send = { status: 'idle' } | { status: 'sending'; fraction: number } | { status: 'done'; version: string } | { status: 'failed'; message: string }

function boardTitle(id: string | null | undefined): string {
  return id && isBoardId(id) ? boardFor(id).title : 'another kind of board'
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Something went wrong. Try again.'
}

/**
 * The guided update over Wi-Fi: get the update while there's internet, join the screen's own
 * Wi-Fi, and send. No buttons on the screen, nothing to switch on (firmware/main/wifi_update.h).
 */
export default function WifiUpdateDialog(props: WifiUpdateDialogProps) {
  const { onClose } = props
  const [step, setStep] = useState<StepId>('download')
  const [board, setBoard] = useState<BoardId>(() => props.board ?? readBoard() ?? boards[0]!.id)
  const [download, setDownload] = useState<Download>({ status: 'idle' })
  const [send, setSend] = useState<Send>({ status: 'idle' })
  const { screen, connecting, error: connectError } = useScreenWifi()
  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const who = props.name ?? 'your screen'
  const Who = props.name ?? 'Your screen'
  const sending = send.status === 'sending'
  const index = STEPS.indexOf(step)
  const tooOld = !takesWifiUpdates(props.version)
  // Connected, but to a different screen than the one being updated.
  const otherScreen = Boolean(screen && props.wifiName && screen.info.own !== props.wifiName)

  useEffect(() => {
    heading.current?.focus()
  }, [step])

  async function getUpdate() {
    setDownload({ status: 'loading' })
    try {
      setDownload({ status: 'ready', player: await loadPlayer(board) })
    } catch (error) {
      setDownload({ status: 'failed', message: messageOf(error) })
    }
  }

  async function sendIt() {
    if (download.status !== 'ready' || !screen) return
    const player = download.player
    setSend({ status: 'sending', fraction: 0 })
    try {
      await screen.sendUpdate(player, (fraction) => setSend({ status: 'sending', fraction }))
      setSend({ status: 'done', version: player.version })
      // It restarts on the new version: this connection is over.
      disconnectScreenWifi()
      props.onDone?.(player.version)
    } catch (error) {
      const message =
        error instanceof ScreenWifiError && error.problem === 'other-board'
          ? `This screen is built on the ${boardTitle(screen.info.board)}, but the update you got is for the ${boardTitle(player.board)}. Go back to the start, pick the right board and get the update again (that needs internet).`
          : messageOf(error)
      setSend({ status: 'failed', message })
    }
  }

  let title: string
  let body: ReactNode
  let next: { label: string; disabled: boolean } | null = { label: 'Next', disabled: false }

  switch (step) {
    case 'download':
      title = 'Get the update'
      next = { label: 'Next', disabled: download.status !== 'ready' }
      body = tooOld ? (
        <p className="boards-note" role="note">
          {Who} has firmware {props.version}, from before Wi-Fi updates ({WIFI_UPDATE_VERSION}). Update it once with a USB cable; after
          that it updates over Wi-Fi.
        </p>
      ) : (
        <>
          <p>First, get the update onto this device while it still has internet. It’s about 850 KB.</p>
          {props.boardKnown ? (
            <p className="helper">Board: {boardFor(board).title}</p>
          ) : (
            <label className="update-field">
              Which board is {who} built on?
              <select
                value={board}
                onChange={(event) => {
                  if (!isBoardId(event.target.value)) return
                  setBoard(event.target.value)
                  saveBoard(event.target.value)
                  setDownload({ status: 'idle' })
                }}
                disabled={download.status === 'loading'}
              >
                {boards.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {download.status === 'ready' ? (
            <p className="update-ok" role="status">
              Update {download.player.version} is ready on this device.
            </p>
          ) : (
            <button type="button" className="button button-primary" onClick={() => void getUpdate()} disabled={download.status === 'loading'}>
              {download.status === 'loading' ? 'Downloading…' : 'Download the update'}
            </button>
          )}
          {download.status === 'failed' ? (
            <p className="board-error" role="alert">
              {download.message}
            </p>
          ) : null}
        </>
      )
      break

    case 'join':
      title = `Join ${who}’s Wi-Fi`
      next = { label: 'Next', disabled: !screen || otherScreen }
      body = screen && !otherScreen ? (
        <p className="update-ok" role="status">
          Connected to {screen.info.own} (firmware {screen.info.version}).
        </p>
      ) : (
        <>
          <ol className="update-list">
            <li>On this device, open Settings, then Wi-Fi.</li>
            <li>
              Pick <strong>{props.wifiName ?? 'your screen’s Wi-Fi'}</strong>
              {props.wifiName ? '' : ' (its name starts with ESPER-)'} and type its password. Both are on the card that came with{' '}
              {who}. If {who} still shows a QR code, you can point the camera at it instead.
            </li>
            <li>If your phone says the network has no internet, choose to stay connected.</li>
            <li>
              Come back here and tap Connect. A tab from {who} opens: leave it open and come back to this one.
            </li>
          </ol>
          {otherScreen ? (
            <p className="boards-note" role="note">
              This page is connected to {screen!.info.own}, not {props.wifiName}. Join {props.wifiName}’s Wi-Fi, then connect again.
            </p>
          ) : null}
          <button type="button" className="button button-primary" onClick={() => void connectScreenWifi()} disabled={connecting}>
            {connecting ? 'Finding your screen…' : 'Connect'}
          </button>
          {connectError ? (
            <p className="board-error" role="alert">
              {connectError}
            </p>
          ) : null}
        </>
      )
      break

    case 'send':
      title = 'Send the update'
      next = null
      body = (
        <>
          {send.status === 'done' ? (
            <div className="update-ok" role="status">
              <p>
                Updated to {send.version}. {Who} restarts and shows its picture again.
              </p>
              <p>You can switch this device back to your usual Wi-Fi now.</p>
            </div>
          ) : (
            <>
              <p>Keep {who} switched on and this device near it until it says it’s done.</p>
              <button type="button" className="button button-primary" onClick={() => void sendIt()} disabled={sending || !screen}>
                Send update
              </button>
            </>
          )}
          {send.status === 'sending' ? <Progress fraction={send.fraction} text="Sending the update…" /> : null}
          {send.status === 'failed' ? (
            <p className="board-error" role="alert">
              {send.message}
            </p>
          ) : null}
        </>
      )
      break
  }

  return (
    <div className="update-backdrop">
      <div className="update-dialog" role="dialog" aria-modal="true" aria-labelledby={headingId}>
        <div className="update-dialog__head">
          <p className="update-dialog__step">
            Update over Wi-Fi · step {index + 1} of {STEPS.length}
          </p>
          <button type="button" className="flash__dismiss" aria-label="Close" title="Close" onClick={onClose} disabled={sending}>
            ×
          </button>
        </div>
        <h2 id={headingId} ref={heading} tabIndex={-1}>
          {title}
        </h2>
        <div className="update-dialog__body">{body}</div>
        <div className="update-dialog__foot">
          {index > 0 && send.status !== 'done' ? (
            <button type="button" className="button button-file" onClick={() => setStep(STEPS[index - 1]!)} disabled={sending}>
              Back
            </button>
          ) : (
            <button type="button" className="button button-file" onClick={onClose} disabled={sending}>
              {send.status === 'done' ? 'Close' : 'Cancel'}
            </button>
          )}
          {next && !tooOld ? (
            <button type="button" className="button button-primary" onClick={() => setStep(STEPS[index + 1]!)} disabled={next.disabled}>
              {next.label}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function Progress({ fraction, text }: { fraction: number; text: string }) {
  const value = Math.round(Math.max(0, Math.min(1, fraction)) * 100)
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
