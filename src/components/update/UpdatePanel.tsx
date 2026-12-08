import { useId, useState, type ReactNode } from 'react'
import { boardFor, boards, isBoardId, type BoardId } from '../../boards.ts'
import { needsChromeMessage, problemFor, problemMessage } from '../../flash/copy.ts'
import type { useFlash } from '../../flash/useFlash.ts'
import WifiUpdateDialog from './WifiUpdateDialog.tsx'
import '../flash-panel.css'
import '../board-screen.css'
import './update.css'

type Flash = ReturnType<typeof useFlash>

export type UpdatePanelProps = {
  flash: Pick<Flash, 'board' | 'chooseBoard' | 'usbAvailable' | 'updateOverUsb'>
  title?: string
  /** What it's about, under the title. */
  intro?: ReactNode
  /** The board, when the screen said which it is; otherwise the person picks it. */
  board?: string | null
  /** Its firmware now, when known. */
  version?: string | null
  /** A name for it in the guide ("the board plugged in"); left out: "your screen". */
  name?: string
  /** Its own Wi-Fi's name (ESPER-A1B2C3), when known. */
  wifiName?: string | null
  onDone?: () => void
}

type UsbJob = { status: 'idle' } | { status: 'working'; fraction: number | null } | { status: 'done' } | { status: 'failed'; message: string }

function messageFor(error: unknown): string {
  const { problem, detail } = problemFor(error)
  return problemMessage(problem, detail)
}

/**
 * Updating a screen: over its own Wi-Fi first, with a short guide, and over USB second. The radio link is the fallback, in its own dropdown at the end of
 * the page (FallbackMethod).
 */
export default function UpdatePanel({ flash, title = 'Update your screen', intro, board, version, name, wifiName, onDone }: UpdatePanelProps) {
  const [open, setOpen] = useState(false)
  const [usb, setUsb] = useState<UsbJob>({ status: 'idle' })
  const headingId = useId()
  const known: BoardId | null = board && isBoardId(board) ? board : null
  const usbBoard = known ?? flash.board
  const working = usb.status === 'working'

  async function updateOverUsb() {
    if (!flash.usbAvailable) {
      setUsb({ status: 'failed', message: needsChromeMessage() })
      return
    }
    setUsb({ status: 'working', fraction: null })
    try {
      const went = await flash.updateOverUsb((fraction) => setUsb({ status: 'working', fraction }), known)
      setUsb(went ? { status: 'done' } : { status: 'idle' })
      if (went) onDone?.()
    } catch (error) {
      setUsb({ status: 'failed', message: messageFor(error) })
    }
  }

  return (
    <section className="panel update-panel" aria-labelledby={headingId}>
      <h2 id={headingId}>{title}</h2>
      {intro ?? <p className="helper">New versions add features and fix problems. What your screen shows stays on it.</p>}
      <div className="update-panel__ways">
        <div className="update-panel__way">
          <span className="update-panel__badge">Best way</span>
          <h3>Over Wi-Fi</h3>
          <p className="helper">No cable, no buttons. Your phone joins your screen’s own Wi-Fi, and a short guide shows you each step.</p>
          <button type="button" className="button button-primary" onClick={() => setOpen(true)} disabled={working}>
            Update over Wi-Fi
          </button>
        </div>
        <div className="update-panel__way">
          <span className="update-panel__badge">Second choice</span>
          <h3>With a USB cable</h3>
          <p className="helper">Plug your screen in to this computer with a USB cable. Needs Chrome, Edge or Brave on a computer.</p>
          {known ? (
            <p className="helper">Board: {boardFor(known).title}</p>
          ) : (
            <label className="update-field">
              Which board is it built on?
              <select
                value={flash.board ?? ''}
                onChange={(event) => isBoardId(event.target.value) && flash.chooseBoard(event.target.value)}
                disabled={working}
              >
                {flash.board ? null : (
                  <option value="" disabled>
                    Pick your board
                  </option>
                )}
                {boards.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button type="button" className="button button-file" onClick={() => void updateOverUsb()} disabled={working || !usbBoard}>
            Update over USB
          </button>
          <UsbStatus job={usb} />
        </div>
      </div>
      {open ? (
        <WifiUpdateDialog
          onClose={() => setOpen(false)}
          name={name}
          board={usbBoard}
          boardKnown={known !== null}
          version={version}
          wifiName={wifiName}
          onDone={onDone ? () => onDone() : undefined}
        />
      ) : null}
    </section>
  )
}

function UsbStatus({ job }: { job: UsbJob }) {
  if (job.status === 'working') {
    const text = 'Updating over USB. Keep it plugged in…'
    if (job.fraction === null) {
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
  if (job.status === 'done') {
    return (
      <p className="update-ok" role="status">
        Updated. Your screen restarts with the new version and shows its picture again.
      </p>
    )
  }
  if (job.status === 'failed') {
    return (
      <p className="board-error" role="alert">
        {job.message}
      </p>
    )
  }
  return null
}
