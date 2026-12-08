import { useId, useState, type FormEvent } from 'react'
import { boardFor, boards, type BoardId } from '../boards.ts'
import { wifiEnabled } from '../features.ts'
import { FLASH_COPY, needsChromeMessage, problemMessage } from '../flash/copy.ts'
import { busy, type ConnectState, type FlashState } from '../flash/useFlash.ts'
import { onSharedNetwork, useScreenWifi, type OwnWifi } from '../flash/screenWifi.ts'
import ScreenWifiConnect from './ScreenWifiConnect.tsx'
import { SELF, targetBoards, targetName, targetsSelf, toggleSendTarget, useLinked, useSendTarget, type Linked, type NetworkScreen, type SendTarget } from '../link/linked.ts'
import './flash-panel.css'

type FlashPanelProps = {
  state: FlashState
  /** Why nothing can be sent right now, or null when it can. */
  blocked: string | null
  /** The screen's Wi-Fi address, once this browser knows it. */
  screenUrl: string | null
  connect: ConnectState
  onConnect: (input: string) => void
  onKeepAddress: (url: string) => void
  onForgetScreen: () => void
  /** False when this browser can't use USB (Safari, Firefox, phones). */
  usbAvailable: boolean
  /** The board picked for USB installs, or null before one is picked. */
  board: BoardId | null
  onChooseBoard: (id: BoardId) => void
  onStartWifi: () => void
  onStartUsb: () => void
  /** The small-window route, for browsers that can't reach the screen from this page. */
  onStartScreenPage: () => void
  onDismiss: () => void
  onSubmitWifi: (ssid: string, password: string) => void
  onSkipWifi: () => void
  /** The screen's own Wi-Fi's name and password, once it said them over USB: for the card in the box. */
  ownWifi?: OwnWifi | null
  /**
   * Sends straight to other screens on the shared network (the Boards page), then, with `self`, to
   * this one too. Without it, sends only go to this screen.
   */
  onStartLinked?: (to: NetworkScreen[], self: boolean) => void
}

function percent(fraction: number): number {
  return Math.round(Math.max(0, Math.min(1, fraction)) * 100)
}

export default function FlashPanel(props: FlashPanelProps) {
  const { state, blocked, usbAvailable } = props
  // The old home-network Wi-Fi (VITE_WIFI), or else the screen's own Wi-Fi, which a phone joins.
  const legacy = wifiEnabled()
  const screenWifi = useScreenWifi().screen
  const wifi = true
  const wireless = legacy ? props.screenUrl !== null : screenWifi !== null
  const helperId = useId()
  const working = busy(state)
  const held = working || blocked !== null || state.phase === 'wifi-setup'
  const wifiDisabled = held || !wireless
  const usbDisabled = held || !usbAvailable || props.board === null
  const linked = useLinked()
  const target = useSendTarget()
  // Other screens only while this page reaches one on the shared network (Boards).
  const canLink = Boolean(props.onStartLinked) && onSharedNetwork(screenWifi) && linked.children.length > 0
  // Null: only this screen, over Wi-Fi (or USB) as before.
  const to = canLink ? targetBoards(target, linked) : null
  // This board too, over USB once the others have it.
  const self = to !== null && targetsSelf(target, linked)

  // Why a button that looks available can't go yet, said when it's clicked.
  const [why, setWhy] = useState<string | null>(null)
  let helper: string = wireless ? FLASH_COPY.helperWifi : FLASH_COPY.connectFirst
  if (to) helper = self ? FLASH_COPY.linkedSelfHelper : FLASH_COPY.linkedHelper
  if (blocked) helper = blocked
  else if (why) helper = why

  return (
    <section className="flash" aria-label="Put it on your screen">
      {canLink ? <SendTo linked={linked} target={target} disabled={working} /> : null}
      {legacy && !to ? <ScreenConnect {...props} disabled={working} /> : null}
      {!legacy && !(to && props.usbAvailable && !screenWifi) ? <ScreenWifiConnect disabled={working} /> : null}
      <div className={`flash__buttons${to ? ' flash__buttons--one' : ''}`}>
        {to ? (
          <SendButton
            label={FLASH_COPY.sendLinked(targetName(target, linked))}
            disabled={held || (!usbAvailable && !screenWifi) || (self && !screenWifi && props.board === null)}
            describedBy={helperId}
            onClick={() => {
              setWhy(null)
              props.onStartLinked?.(to, self)
            }}
            onBlocked={() =>
              setWhy(!usbAvailable && !screenWifi ? FLASH_COPY.connectFirst : self && props.board === null ? FLASH_COPY.pickBoard : null)
            }
          />
        ) : null}
        {wifi && !to ? (
          <SendButton label={FLASH_COPY.sendWifi} disabled={wifiDisabled} describedBy={helperId} onClick={props.onStartWifi} />
        ) : null}
        {!to ? (
          <SendButton
            label={FLASH_COPY.sendUsb}
            disabled={usbDisabled}
            describedBy={helperId}
            onClick={() => {
              setWhy(null)
              props.onStartUsb()
            }}
            onBlocked={() => setWhy(!usbAvailable ? needsChromeMessage() : props.board === null ? FLASH_COPY.pickBoard : null)}
          />
        ) : null}
      </div>
      <p id={helperId} className="helper flash__helper">
        {helper}
      </p>
      <FlashStatus {...props} />
      {props.ownWifi ? (
        <p className="helper flash__own-wifi" role="status">
          {FLASH_COPY.ownWifi} <strong>{props.ownWifi.name}</strong> · {FLASH_COPY.ownWifiPassword}{' '}
          <strong>{props.ownWifi.password}</strong>
        </p>
      ) : null}
      {usbAvailable ? (
        <details className="flash__usb">
          <summary>
            {FLASH_COPY.usbSummary} ·{' '}
            {props.board ? boardFor(props.board).title : FLASH_COPY.pickBoard}
          </summary>
          {/* With Wi-Fi off, USB is how every send goes, not only the first. */}
          {wifi ? (
            <p className="helper">
              {FLASH_COPY.usbSummaryHelper} {FLASH_COPY.helperUsb}
            </p>
          ) : null}
          <BoardPicker board={props.board} disabled={working} onChoose={props.onChooseBoard} />
        </details>
      ) : null}
    </section>
  )
}

/** Where sends go: this screen, other screens on the shared network, or any mix of them. */
function SendTo({ linked, target, disabled }: { linked: Linked; target: SendTarget; disabled: boolean }) {
  const self = targetsSelf(target, linked)
  const boards = targetBoards(target, linked) ?? []
  const picked = (self ? 1 : 0) + boards.length
  const items = [
    { id: SELF, name: FLASH_COPY.sendToThis, on: true, checked: self },
    ...linked.children.map((child) => ({ id: child.mac, name: child.name, on: child.on, checked: boards.includes(child) })),
  ]
  return (
    <fieldset className="flash__send-to">
      <legend className="field__label">{FLASH_COPY.sendTo}</legend>
      {items.map((item) => (
        <label key={item.id} className="flash__send-to-item">
          <input
            type="checkbox"
            name="send-to"
            value={item.id}
            checked={item.checked}
            // One stays ticked: a send has to go somewhere.
            disabled={disabled || (item.checked && picked === 1)}
            onChange={() => toggleSendTarget(item.id)}
          />
          <span>{item.name}</span>
          {item.on ? null : <span className="helper">{FLASH_COPY.sendToOff}</span>}
        </label>
      ))}
    </fieldset>
  )
}

/** Which screen Wi-Fi sends go to, or a box to find it by name or address. No USB needed. */
function ScreenConnect({
  screenUrl,
  connect,
  disabled,
  onConnect,
  onKeepAddress,
  onForgetScreen,
}: FlashPanelProps & { disabled: boolean }) {
  const [input, setInput] = useState('')
  const inputId = useId()
  const helperId = useId()

  if (screenUrl) {
    return (
      <p className="flash__screen">
        {FLASH_COPY.sendingTo} <code>{screenUrl}</code>{' '}
        <button type="button" className="link-button" onClick={onForgetScreen} disabled={disabled}>
          {FLASH_COPY.change}
        </button>
      </p>
    )
  }

  const checking = connect.status === 'checking'
  return (
    <form
      className="flash__connect"
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        if (input.trim() && !checking) onConnect(input)
      }}
    >
      <label htmlFor={inputId}>{FLASH_COPY.connectHeading}</label>
      <p id={helperId} className="helper">
        {FLASH_COPY.connectHelper}
      </p>
      <div className="flash__connect-row">
        <input
          id={inputId}
          aria-describedby={helperId}
          aria-label={FLASH_COPY.connectLabel}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder={FLASH_COPY.connectPlaceholder}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={disabled}
        />
        <button type="submit" className="button button-file" disabled={disabled || checking || !input.trim()}>
          {FLASH_COPY.connect}
        </button>
      </div>
      {checking ? <p aria-live="polite">{FLASH_COPY.connecting}</p> : null}
      {connect.status === 'failed' ? (
        <div aria-live="assertive">
          <p className="board-error" role="alert">
            {connect.problem === 'bad-address'
              ? FLASH_COPY.connectBad
              : connect.problem === 'other-screen'
                ? FLASH_COPY.connectOther
                : FLASH_COPY.connectUnreachable}
          </p>
          {connect.problem === 'unreachable' && connect.url ? (
            <p className="helper">
              <button type="button" className="link-button" onClick={() => onKeepAddress(connect.url!)}>
                {FLASH_COPY.keepAddress}
              </button>{' '}
              {FLASH_COPY.keepAddressHelper}
            </p>
          ) : null}
        </div>
      ) : null}
    </form>
  )
}

function SendButton({
  label,
  disabled,
  describedBy,
  onClick,
  onBlocked,
}: {
  label: string
  disabled: boolean
  describedBy: string
  onClick: () => void
  /** Clicked while it can't go. */
  onBlocked?: () => void
}) {
  return (
    <button
      type="button"
      className="button button-primary flash__button"
      aria-describedby={describedBy}
      aria-disabled={disabled || undefined}
      onClick={() => {
        if (!disabled) onClick()
        else onBlocked?.()
      }}
    >
      {label}
    </button>
  )
}

function DismissButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="flash__dismiss" aria-label={FLASH_COPY.dismiss} title={FLASH_COPY.dismiss} onClick={onClick}>
      ×
    </button>
  )
}

function BoardPicker({
  board,
  disabled,
  onChoose,
}: {
  board: BoardId | null
  disabled: boolean
  onChoose: (id: BoardId) => void
}) {
  const helperId = useId()
  return (
    <fieldset className="flash__boards" aria-describedby={helperId} disabled={disabled}>
      <legend>{FLASH_COPY.boardHeading}</legend>
      <p id={helperId} className="helper">
        {FLASH_COPY.boardHelper}
      </p>
      {boards.map((option) => (
        <label key={option.id} className="flash__board">
          <input
            type="radio"
            name="esper-board"
            value={option.id}
            checked={board === option.id}
            onChange={() => onChoose(option.id)}
          />
          <span>
            <strong>{option.title}</strong>
            <span className="helper">{option.detail}</span>
          </span>
        </label>
      ))}
    </fieldset>
  )
}

function FlashStatus({ state, onStartScreenPage, onDismiss, onSubmitWifi, onSkipWifi }: FlashPanelProps) {
  switch (state.phase) {
    case 'idle':
      return <p className="visually-hidden" aria-live="polite" />
    case 'preparing':
    case 'restarting':
    case 'joining': {
      const text =
        state.phase === 'preparing' ? FLASH_COPY.preparing : state.phase === 'restarting' ? FLASH_COPY.restarting : FLASH_COPY.joining
      return (
        <div className="flash__status" aria-live="polite">
          <p>{text}</p>
          <div className="flash__bar flash__bar--busy" role="progressbar" aria-label={text} />
        </div>
      )
    }
    case 'sending': {
      const text =
        state.route === 'link'
          ? FLASH_COPY.sendingLinked(state.to ?? 'the other board')
          : state.route === 'usb'
            ? FLASH_COPY.installing
            : FLASH_COPY.sendingWifi
      if (state.fraction === null) {
        // No progress to show: the screen draws its own bar while the picture arrives.
        return (
          <div className="flash__status" aria-live="polite">
            <p>{text}</p>
            <div className="flash__bar flash__bar--busy" role="progressbar" aria-label={text} />
          </div>
        )
      }
      const value = percent(state.fraction)
      return (
        <div className="flash__status" aria-live="polite">
          <p>
            {text} {value}%
          </p>
          <div
            className="flash__bar"
            role="progressbar"
            aria-label={text}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={value}
          >
            <span style={{ width: `${value}%` }} />
          </div>
        </div>
      )
    }
    case 'wifi-setup':
      return wifiEnabled() ? <WifiForm failed={state.failed} onSubmit={onSubmitWifi} onSkip={onSkipWifi} /> : null
    case 'done':
      return (
        <div className="flash__status flash__status--done flash__status--dismissable" aria-live="polite">
          <DismissButton onClick={onDismiss} />
          <p>{state.linked ? FLASH_COPY.doneBoth : state.route === 'link' ? FLASH_COPY.doneLinked : FLASH_COPY.done}</p>
          <p className="helper">
            {state.route === 'link' || state.linked
              ? null
              : !wifiEnabled()
              ? FLASH_COPY.doneUsbOnly
              : state.route === 'wifi'
                ? FLASH_COPY.doneSentWifi
                : state.wifi
                  ? FLASH_COPY.doneWifi
                  : FLASH_COPY.doneNoWifi}
          </p>
        </div>
      )
    case 'error':
      return (
        <div className="flash__status flash__status--dismissable" aria-live="assertive">
          <DismissButton onClick={onDismiss} />
          <p className="board-error" role="alert">
            {problemMessage(state.problem, state.detail)}
          </p>
          {state.route === 'wifi' && state.problem === 'unreachable' ? (
            <>
              <button type="button" className="button button-file" onClick={onStartScreenPage}>
                {FLASH_COPY.screenPage}
              </button>
              <p className="helper">{FLASH_COPY.screenPageHelper}</p>
            </>
          ) : null}
        </div>
      )
  }
}

function WifiForm({
  failed,
  onSubmit,
  onSkip,
}: {
  failed: boolean
  onSubmit: (ssid: string, password: string) => void
  onSkip: () => void
}) {
  const [ssid, setSsid] = useState('')
  const [password, setPassword] = useState('')
  const headingId = useId()

  function submit(event: FormEvent) {
    event.preventDefault()
    if (ssid.trim()) onSubmit(ssid.trim(), password)
  }

  return (
    <form className="flash__wifi" aria-labelledby={headingId} onSubmit={submit}>
      <p className="flash__done">{FLASH_COPY.done}</p>
      <h3 id={headingId}>{FLASH_COPY.wifiHeading}</h3>
      <p className="helper">{FLASH_COPY.wifiHelper}</p>
      {failed ? (
        <p className="board-error" role="alert">
          {FLASH_COPY.wifiFailed}
        </p>
      ) : null}
      <label>
        {FLASH_COPY.wifiName}
        <input value={ssid} onChange={(event) => setSsid(event.target.value)} autoComplete="off" required maxLength={32} />
      </label>
      <label>
        {FLASH_COPY.wifiPassword}
        <input
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="current-password"
          maxLength={64}
        />
      </label>
      <div className="flash__actions">
        <button type="submit" className="button button-primary">
          {FLASH_COPY.wifiConnect}
        </button>
        <button type="button" className="button button-file" onClick={onSkip}>
          {FLASH_COPY.wifiSkip}
        </button>
      </div>
    </form>
  )
}
