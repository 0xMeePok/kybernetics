import { useMemo, useState, type FormEvent } from 'react'
import { encode } from 'uqr'
import type { OwnWifi } from '../../flash/screenWifi.ts'
import { useNetworkScreens } from '../../link/linked.ts'
import { forgetOwnWifi, ownName, ownPasswordOk, rememberOwnWifi, useOwnWifis, wifiQrText } from '../../link/ownWifi.ts'
import Footer from '../Footer.tsx'
import Header from '../Header.tsx'
import '../update/update.css'
import './wifi-page.css'

/** White modules round the code, as the QR standard asks. */
const QUIET = 4

/**
 * The Wi-Fi page: each screen's own Wi-Fi this browser knows, with a QR code a phone's camera
 * joins it with, its name and its password, to join it again without the card in the box.
 */
export default function WifiPage() {
  const wifis = useOwnWifis()
  const screens = useNetworkScreens()

  return (
    <div className="page">
      <Header page="wifi" />
      <main className="page-main wifi-page">
        <section className="panel" aria-labelledby="wifi-list-heading">
          <h2 id="wifi-list-heading">Your screens’ own Wi-Fi</h2>
          <p className="helper">
            Point your phone’s camera at a code to join that screen’s Wi-Fi, or pick its name in your phone’s Wi-Fi settings and type the
            password. Kept in this browser only.
          </p>
          {wifis.length === 0 ? (
            <p className="helper">
              None yet. Connect to a screen over its own Wi-Fi, or plug it in over USB, and its details are kept here. Or type them from
              the card in the box below.
            </p>
          ) : (
            <ul className="wifi-list">
              {wifis.map((wifi) => {
                const onNetwork = screens.find((screen) => screen.mac === wifi.name)
                return <WifiCard key={wifi.name} wifi={wifi} label={onNetwork && onNetwork.name !== wifi.name ? onNetwork.name : null} at={onNetwork?.address ?? null} />
              })}
            </ul>
          )}
        </section>
        <AddFromCard />
      </main>
      <Footer />
    </div>
  )
}

function WifiCard({ wifi, label, at }: { wifi: OwnWifi; label: string | null; at: string | null }) {
  const [copied, setCopied] = useState(false)
  const [confirming, setConfirming] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(wifi.password)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // No clipboard here: the password is on screen to type.
    }
  }

  return (
    <li className="wifi-card">
      <QrCode text={wifiQrText(wifi)} label={`QR code to join ${wifi.name}`} />
      <div className="wifi-card__details">
        <h3 className="wifi-card__name">{label ?? wifi.name}</h3>
        <dl className="wifi-card__facts">
          <div>
            <dt>Wi-Fi name</dt>
            <dd>
              <code>{wifi.name}</code>
            </dd>
          </div>
          <div>
            <dt>Password</dt>
            <dd>
              <code>{wifi.password}</code>{' '}
              <button type="button" className="link-button" onClick={() => void copy()}>
                {copied ? 'Copied' : 'Copy'}
              </button>
            </dd>
          </div>
          {at ? (
            <div>
              <dt>On your network</dt>
              <dd>
                <code>{at}</code>
              </dd>
            </div>
          ) : null}
        </dl>
        {confirming ? (
          <div className="wifi-card__actions" role="group" aria-label={`Forget ${wifi.name}?`}>
            <p>Forget it here? The card in the box still has it.</p>
            <button type="button" className="button button-file" onClick={() => forgetOwnWifi(wifi.name)}>
              Forget it
            </button>
            <button type="button" className="button button-file" onClick={() => setConfirming(false)}>
              Keep it
            </button>
          </div>
        ) : (
          <div className="wifi-card__actions">
            <button type="button" className="button button-file" onClick={() => setConfirming(true)}>
              Forget
            </button>
          </div>
        )}
      </div>
    </li>
  )
}

/** A QR code, drawn module for module, dark on white whatever the theme so cameras read it. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const { path, size } = useMemo(() => {
    const code = encode(text, { ecc: 'L', border: 0 })
    let d = ''
    code.data.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (!row[x]) continue
        let end = x
        while (end + 1 < row.length && row[end + 1]) end++
        d += `M${x + QUIET} ${y + QUIET}h${end - x + 1}v1h-${end - x + 1}z`
        x = end
      }
    })
    return { path: d, size: code.size + QUIET * 2 }
  }, [text])
  return (
    <svg className="wifi-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  )
}

/** For a screen never connected from this browser: its details from the card in the box. */
function AddFromCard() {
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  function save(event: FormEvent) {
    event.preventDefault()
    const own = ownName(name)
    if (!own) {
      setProblem('That isn’t a screen’s Wi-Fi name. It looks like ESPER-A1B2C3.')
      return
    }
    if (!ownPasswordOk(password)) {
      setProblem('A Wi-Fi password is 8 to 63 characters. A screen’s is 12 digits.')
      return
    }
    rememberOwnWifi({ name: own, password })
    setProblem(null)
    setName('')
    setPassword('')
  }

  return (
    <section className="panel" aria-labelledby="wifi-add-heading">
      <h2 id="wifi-add-heading">Add one from its card</h2>
      <form className="update-form" onSubmit={save}>
        <label className="update-field">
          Wi-Fi name
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="ESPER-A1B2C3" autoComplete="off" autoCapitalize="characters" spellCheck={false} />
        </label>
        <label className="update-field">
          Password
          <input value={password} onChange={(event) => setPassword(event.target.value)} inputMode="numeric" autoComplete="off" spellCheck={false} />
        </label>
        <div className="wifi-card__actions">
          <button type="submit" className="button button-primary" disabled={!name.trim() || !password}>
            Keep it
          </button>
        </div>
        {problem ? (
          <p className="board-error" role="alert">
            {problem}
          </p>
        ) : null}
      </form>
    </section>
  )
}
