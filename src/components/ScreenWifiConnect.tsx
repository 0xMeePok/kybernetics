import { connectScreenWifi, disconnectScreenWifi, OWN_WIFI_ADDRESS, useScreenWifi } from '../flash/screenWifi.ts'
import './flash-panel.css'

const CONNECT_COPY = {
  heading: 'Connect to your screen',
  steps: [
    'Point your phone’s camera at the QR code on your screen and tap to join its Wi-Fi.',
    'No QR code on the screen? It goes once you send something. Open Settings, then Wi-Fi, pick the network whose name starts with ESPER- and type its password. Both are on the card in the box, and on the Boards page once you’ve connected from here.',
    'If your phone says the network has no internet, choose to stay connected.',
    'Come back here and tap Connect. A tab from your screen opens: leave it open, and come back to this one.',
  ],
  brief:
    'With your phone on its Wi-Fi (if it says the network has no internet, stay connected), tap Connect. A tab from your screen opens: leave it open, and come back to this one.',
  connect: 'Connect',
  connecting: 'Finding your screen…',
  connectedTo: 'Connected to',
  disconnect: 'Disconnect',
  lost: 'Your screen isn’t answering. Is your phone still on its Wi-Fi?',
}

type Props = {
  disabled?: boolean
  /** Show what went wrong connecting (a page that shows it elsewhere turns this off). */
  showError?: boolean
  /** Called as Connect is tapped. */
  onConnect?: () => void
  /** Leave out the steps for joining the screen's Wi-Fi (a page that shows them itself). */
  brief?: boolean
}

/**
 * Joining the screen's own Wi-Fi and connecting this page to it: how a phone sends to a screen.
 * Shared by every page; the connection carries over between them.
 */
export default function ScreenWifiConnect({ disabled = false, showError = true, onConnect, brief = false }: Props) {
  const { screen, connecting, error } = useScreenWifi()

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

  return (
    <div className="flash__connect screen-wifi">
      <p className="field__label">{CONNECT_COPY.heading}</p>
      {brief ? (
        <p className="helper">{CONNECT_COPY.brief}</p>
      ) : (
        <ol className="screen-wifi__steps">
          {CONNECT_COPY.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      )}
      <button
        type="button"
        className="button"
        disabled={disabled || connecting}
        onClick={() => {
          onConnect?.()
          void connectScreenWifi()
        }}
      >
        {connecting ? CONNECT_COPY.connecting : CONNECT_COPY.connect}
      </button>
      {error && showError ? (
        <p className="board-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
