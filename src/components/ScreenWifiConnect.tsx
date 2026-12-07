import { useId, useState, type FormEvent } from 'react'
import { connectScreenWifi, disconnectScreenWifi, OWN_WIFI_ADDRESS, readAddresses, screenWifiAddress, useScreenWifi } from '../flash/screenWifi.ts'
import './flash-panel.css'

const CONNECT_COPY = {
  heading: 'Connect to your screen',
  steps: [
    'Point your phone’s camera at the QR code on your screen and tap to join its Wi-Fi.',
    'No QR code on the screen? It goes once you send something. Open Settings, then Wi-Fi, pick the network whose name starts with ESPER- and type its password. Both are on the card in the box.',
    'If your phone says the network has no internet, choose to stay connected.',
    'Come back here and tap Connect. A tab from your screen opens: leave it open, and come back to this one.',
  ],
  connect: 'Connect',
  connecting: 'Finding your screen…',
  connectedTo: 'Connected to',
  disconnect: 'Disconnect',
  lost: 'Your screen isn’t answering. Is your phone still on its Wi-Fi?',
  shared: 'Screens on one Wi-Fi network (Boards)',
  sharedHelp: 'If your screens joined your phone’s hotspot or your home Wi-Fi, stay on that network and type a screen’s address instead.',
  addressLabel: 'Screen’s address on the network',
  addressBad: 'That doesn’t look like an address. Try one like 172.20.10.3.',
}

type Props = {
  /** Also offer a screen's address on a shared network: Boards only. */
  shared?: boolean
  disabled?: boolean
}

/**
 * Joining the screen's own Wi-Fi and connecting this page to it: how a phone sends to a screen.
 * Shared by every page; the connection carries over between them.
 */
export default function ScreenWifiConnect({ shared = false, disabled = false }: Props) {
  const { screen, connecting, error } = useScreenWifi()
  const [address, setAddress] = useState('')
  const [bad, setBad] = useState(false)
  const addressId = useId()

  if (screen) {
    return (
      <div className="flash__screen screen-wifi" aria-live="polite">
        <p>
          {CONNECT_COPY.connectedTo} <strong>{screen.info.own}</strong>
          {screen.address !== OWN_WIFI_ADDRESS ? (
            <>
              {' '}
              at <code>{screen.address.replace(/^http:\/\/|\/$/g, '')}</code>
            </>
          ) : null}{' '}
          <button type="button" className="link-button" onClick={disconnectScreenWifi} disabled={disabled}>
            {CONNECT_COPY.disconnect}
          </button>
        </p>
        {!screen.reachable ? (
          <p className="board-error" role="alert">
            {CONNECT_COPY.lost}
          </p>
        ) : null}
      </div>
    )
  }

  function connectShared(event: FormEvent) {
    event.preventDefault()
    const url = screenWifiAddress(address)
    setBad(!url)
    if (url) void connectScreenWifi(url)
  }

  return (
    <div className="flash__connect screen-wifi">
      <p className="field__label">{CONNECT_COPY.heading}</p>
      <ol className="screen-wifi__steps">
        {CONNECT_COPY.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <button type="button" className="button" disabled={disabled || connecting} onClick={() => void connectScreenWifi()}>
        {connecting ? CONNECT_COPY.connecting : CONNECT_COPY.connect}
      </button>
      {error ? (
        <p className="board-error" role="alert">
          {error}
        </p>
      ) : null}
      {shared ? (
        <details className="screen-wifi__shared">
          <summary>{CONNECT_COPY.shared}</summary>
          <p className="helper">{CONNECT_COPY.sharedHelp}</p>
          {Object.entries(readAddresses()).map(([own, at]) => (
            <p key={own} className="helper">
              <button type="button" className="link-button" onClick={() => void connectScreenWifi(`http://${at}/`)} disabled={disabled || connecting}>
                {own} at {at}
              </button>
            </p>
          ))}
          <form className="flash__connect-row" onSubmit={connectShared}>
            <input
              id={addressId}
              aria-label={CONNECT_COPY.addressLabel}
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              placeholder="172.20.10.3"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              inputMode="decimal"
              disabled={disabled || connecting}
            />
            <button type="submit" className="button button-file" disabled={disabled || connecting || !address.trim()}>
              {CONNECT_COPY.connect}
            </button>
          </form>
          {bad ? (
            <p className="board-error" role="alert">
              {CONNECT_COPY.addressBad}
            </p>
          ) : null}
        </details>
      ) : null}
    </div>
  )
}
