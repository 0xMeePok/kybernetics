import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { readBoard, saveBoard, type BoardId } from '../boards.ts'
import { wifiEnabled } from '../features.ts'
import type { Size } from '../crop.ts'
import { flashLayout, partition } from '../flashLayout.ts'
import { problemFor, problemMessage, type FlashProblem } from './copy.ts'
import { prepareDeviceAsset, type FlashSource } from './deviceAsset.ts'
import { deviceFromUrls, readKnownDevice, saveKnownDevice, type KnownDevice } from './deviceStore.ts'
import { loadFirmware } from './firmware.ts'
import { packMediaImage, readMediaHeader } from './mediaImage.ts'
import { readOnScreen, reconcileOnScreen, saveOnScreen, type OnScreen } from './onScreen.ts'
import { LineBuffer, MAX_LOG_LINES, reportedPicture, type Expected, type LogLine } from './serialLog.ts'
import { choosePort, hasWebSerial, ImprovLink, writeOverUsb, type LinkOptions } from './usb.ts'
import { findScreen, openScreenWindow, readLog, screenAddress, sendInPage, sendOverWifi, WifiError } from './wifi.ts'
import { currentScreenWifi, onSharedNetwork, parseOwnWifi, useScreenWifi, type OwnWifi, type ScreenWifi } from './screenWifi.ts'
import { hubReady, type HubPort } from '../link/hub.ts'
import { networkScreensNow, updateLinkedBoard, type NetworkScreen } from '../link/linked.ts'
import { rememberOwnWifi } from '../link/ownWifi.ts'

/** Commands to the other screens on the shared network (Boards). */
export type ScreenNetwork = { command: (mac: string, line: string) => Promise<void> }

/** USB to this screen, Wi-Fi to this screen, or to other screens on the shared network. */
export type FlashRoute = 'usb' | 'wifi' | 'link'

export type FlashState =
  | { phase: 'idle' }
  | { phase: 'preparing'; route: FlashRoute }
  /**
   * `fraction` is null when the browser can't report progress (Wi-Fi from this page). By radio,
   * `to` names the board it's going to now.
   */
  | { phase: 'sending'; route: FlashRoute; fraction: number | null; to?: string }
  | { phase: 'restarting' }
  | { phase: 'wifi-setup'; failed: boolean }
  | { phase: 'joining' }
  /** `linked`: this screen after that many others (over the shared network). */
  | { phase: 'done'; route: FlashRoute; wifi: boolean; linked?: number }
  | { phase: 'error'; route: FlashRoute; problem: FlashProblem; detail?: string }

/** The pieces that talk to the outside world, swappable in tests. */
export type FlashDriver = {
  hasWebSerial: typeof hasWebSerial
  choosePort: typeof choosePort
  loadFirmware: typeof loadFirmware
  writeOverUsb: typeof writeOverUsb
  openImprov: (
    port: SerialPort,
    options: LinkOptions,
  ) => Promise<Pick<ImprovLink, 'waitForPlayer' | 'joinWifi' | 'restart' | 'close' | 'sendLine'> & Partial<Pick<ImprovLink, 'sendBytes'>>>
  sendInPage: typeof sendInPage
  findScreen: typeof findScreen
  readLog: typeof readLog
  openScreenWindow: typeof openScreenWindow
  sendOverWifi: typeof sendOverWifi
  prepareDeviceAsset: typeof prepareDeviceAsset
  /** Scales the wait for a board to start after its port opens (tests make it short). */
  hubWaitScale?: number
}

export const browserDriver: FlashDriver = {
  hasWebSerial,
  choosePort,
  loadFirmware,
  writeOverUsb,
  openImprov: (port, options) => ImprovLink.open(port, options),
  sendInPage,
  findScreen,
  readLog,
  openScreenWindow,
  sendOverWifi,
  prepareDeviceAsset,
}

let activeDriver = browserDriver

/** Tests swap in a fake; pass nothing to restore the real one. */
export function setFlashDriver(next?: FlashDriver) {
  activeDriver = next ?? browserDriver
}

/** Finding the screen on the Wi-Fi from its name or address, with no USB. */
export type ConnectState =
  | { status: 'idle' }
  | { status: 'checking'; url: string }
  | { status: 'failed'; url: string | null; problem: 'bad-address' | 'unreachable' | 'other-screen' }

/** Reading the screen's log over Wi-Fi. */
export type WifiLogState = 'off' | 'on' | 'failed'

/** After a USB install, how long the screen takes to start before it's asked for its Wi-Fi. */
const ASK_WIFI_AFTER_MS = 4000

/** A device list that closes faster than this was never shown. */
const NO_LIST_MS = 400

/** How often the log is read over Wi-Fi, and how many misses in a row stop it. */
const WIFI_LOG_EVERY_MS = 1000
const WIFI_LOG_MISSES = 3

export function busy(state: FlashState): boolean {
  return state.phase === 'preparing' || state.phase === 'sending' || state.phase === 'restarting' || state.phase === 'joining'
}

type Options = {
  screen: Size
  budget: number
  /** What to send, worked out when the button is clicked. */
  source: () => Promise<FlashSource>
  /** Which item that is, to mark it "On the screen" once it gets there. */
  identity: () => { item: string; version: string } | null
  /** The backlight while it shows, in percent; left out, it's up to what is sent. */
  brightness?: number
}

export function useFlash({ screen, budget, source, identity, brightness }: Options) {
  const [state, setState] = useState<FlashState>({ phase: 'idle' })
  // With Wi-Fi off there's no screen on the Wi-Fi to send to, even one remembered from before.
  const [device, setDevice] = useState<KnownDevice | null>(() => (wifiEnabled() ? readKnownDevice() : null))
  const [board, setBoard] = useState<BoardId | null>(() => readBoard())
  const [log, setLog] = useState<LogLine[]>([])
  const [expected, setExpected] = useState<Expected | null>(null)
  const [monitoring, setMonitoring] = useState(false)
  const [connect, setConnect] = useState<ConnectState>({ status: 'idle' })
  const [wifiLog, setWifiLog] = useState<WifiLogState>('off')
  const wifiLogRun = useRef(0) // bumped to stop the current reading loop
  const [onScreen, setOnScreenState] = useState<OnScreen | null>(() => readOnScreen())
  /** The picture being sent, until it is on the screen. */
  const pending = useRef<OnScreen | null>(null)
  const link = useRef<Awaited<ReturnType<FlashDriver['openImprov']>> | null>(null)
  const linkPort = useRef<SerialPort | null>(null) // the port `link` is open on
  const running = useRef(false)
  /** Whoever wants each line the board prints as it comes (talking to a hub). */
  const lineListeners = useRef(new Set<(line: string) => void>())
  /** The screen this page reaches over its own Wi-Fi, if any (screenWifi.ts). */
  const wifiScreen = useScreenWifi().screen

  /** Hears every line the board plugged in prints, whichever USB connection it comes on. */
  const onLine = useCallback((listener: (line: string) => void) => {
    lineListeners.current.add(listener)
    return () => {
      lineListeners.current.delete(listener)
    }
  }, [])

  const addLog = useCallback((source: LogLine['source'], lines: string[]) => {
    if (lines.length) setLog((all) => [...all, ...lines.map((text) => ({ source, text }))].slice(-MAX_LOG_LINES))
  }, [])

  /** Opens the screen's serial port for Improv and its log. Restarting reads the whole boot log. */
  async function openLink(driver: FlashDriver, port: SerialPort, restart: boolean) {
    const lines = new LineBuffer()
    const opened = await driver.openImprov(port, {
      restart,
      onText: (bytes) => {
        const got = lines.push(bytes)
        addLog('board', got)
        for (const line of got) lineListeners.current.forEach((listener) => listener(line))
      },
      onClose: () => {
        if (link.current === opened) {
          link.current = null
          setMonitoring(false)
        }
      },
    })
    link.current = opened
    linkPort.current = port
    setMonitoring(true)
    return opened
  }

  // What the screen says over its own Wi-Fi goes in the log too, while no cable is open.
  useEffect(() => {
    if (!wifiScreen) return
    return wifiScreen.onLine((line) => {
      if (!link.current) addLog('board', [line])
    })
  }, [wifiScreen, addLog])

  const setOnScreen = useCallback((value: OnScreen | null) => {
    saveOnScreen(value)
    setOnScreenState(value)
  }, [])

  // The digital clock asks for the time when it doesn't know it (after a send or a power cut): answer
  // over the open USB link, from whichever page is open.
  const answeredClock = useRef<LogLine | null>(null)
  useEffect(() => {
    let asked: LogLine | null = null
    for (let i = log.length - 1; i >= 0 && !asked; i--) {
      if (log[i]!.source === 'board' && /clock: needs the time/.test(log[i]!.text)) asked = log[i]!
    }
    const open = link.current ?? currentScreenWifi()
    if (!asked || asked === answeredClock.current || !open) return
    answeredClock.current = asked
    const now = new Date()
    void open.sendLine(`time ${now.getTime()} ${-now.getTimezoneOffset()}`).catch(() => {})
  }, [log])

  // Its own Wi-Fi's name and password, which it only says over USB: for the card in the box.
  const ownWifi = useMemo<OwnWifi | null>(() => {
    for (let i = log.length - 1; i >= 0; i--) {
      const found = log[i]!.source === 'board' ? parseOwnWifi(log[i]!.text) : null
      if (found) return found
    }
    return null
  }, [log])

  // Kept for the Wi-Fi page, to join this screen again.
  useEffect(() => {
    if (ownWifi) rememberOwnWifi(ownWifi)
  }, [ownWifi])

  // The screen's own log has the final say: it reports the CRC of the picture it stored.
  useEffect(() => {
    const reported = reportedPicture(log)
    if (!reported) return
    setOnScreenState((current) => {
      const next = reconcileOnScreen(current, pending.current, reported)
      if (next !== current) saveOnScreen(next)
      return next
    })
  }, [log])

  function stopWifiLog() {
    wifiLogRun.current++
    setWifiLog('off')
  }

  /**
   * Reads the screen's log over Wi-Fi every second: first what it still holds (about the last 100
   * lines), then each new line. Stops after a few misses in a row.
   */
  function startWifiLog(known: KnownDevice | null = readKnownDevice()) {
    if (!known || !wifiEnabled()) return
    const run = ++wifiLogRun.current
    const lines = new LineBuffer()
    let since = 0
    let misses = 0
    setLog([])
    setWifiLog('on')
    const step = async () => {
      if (run !== wifiLogRun.current) return
      try {
        const chunk = await activeDriver.readLog(known, since)
        if (run !== wifiLogRun.current) return
        if (since > 0 && chunk.start > since) {
          addLog('note', ['Some lines were missed: the screen only keeps its last 8 KB of log.'])
        }
        addLog('board', lines.push(chunk.text))
        since = chunk.next
        misses = 0
      } catch {
        if (run !== wifiLogRun.current) return
        if (++misses >= WIFI_LOG_MISSES) {
          setWifiLog('failed')
          return
        }
      }
      setTimeout(() => void step(), WIFI_LOG_EVERY_MS)
    }
    void step()
  }

  // Stop reading when the page goes.
  useEffect(
    () => () => {
      wifiLogRun.current++
    },
    [],
  )

  /** The screen accepted the picture: its CRC on Wi-Fi, or the chip's MD5 over USB. */
  function markSent() {
    if (pending.current) setOnScreen(pending.current)
  }

  function chooseBoard(id: BoardId) {
    saveBoard(id)
    setBoard(id)
  }

  const fail = useCallback((route: FlashRoute, error: unknown) => {
    setState({ phase: 'error', route, ...problemFor(error) })
  }, [])

  const remember = useCallback((urls: string[]) => {
    if (!wifiEnabled()) return null
    const found = deviceFromUrls(urls)
    if (found) {
      saveKnownDevice(found)
      setDevice(found)
    }
    return found
  }, [])

  /** The picture as the screen stores it. `forThisBoard` is false when it goes to linked boards. */
  async function prepareImage(driver: FlashDriver, forThisBoard = true): Promise<Uint8Array> {
    const asset = await driver.prepareDeviceAsset(await source(), screen, budget)
    const image = packMediaImage(asset.kind, asset.bytes, screen, brightness)
    const header = readMediaHeader(image)
    if (header && forThisBoard) {
      setExpected({ board, crc32: header.crc32, length: header.length })
      const which = identity()
      pending.current = { item: which?.item ?? null, version: which?.version ?? '', crc32: header.crc32, length: header.length }
    }
    return image
  }

  async function closeLink() {
    const open = link.current
    link.current = null
    linkPort.current = null
    setMonitoring(false)
    await open?.close().catch(() => {})
  }

  /**
   * First set-up, or whenever Wi-Fi isn't working: the whole install over USB. `given` is the port
   * the board is already open on, so the device list isn't asked for again; `linked`, how many
   * other screens got it first.
   */
  async function sendOverUsb(given: SerialPort | null = null, linked = 0) {
    const done = (wifi: boolean): FlashState => ({ phase: 'done', route: 'usb', wifi, ...(linked ? { linked } : {}) })
    const driver = activeDriver
    if (!driver.hasWebSerial()) {
      setState({ phase: 'error', route: 'usb', problem: 'no-serial' })
      return
    }
    if (!board) {
      setState({ phase: 'error', route: 'usb', problem: 'no-board' })
      return
    }
    let port: SerialPort | null
    const asked = Date.now()
    try {
      port = given ?? (await driver.choosePort())
    } catch (error) {
      fail('usb', error)
      return
    }
    if (!port) {
      // Closed by the person, or never shown: a list "closed" quicker than anyone could close
      // it means this browser can't show one (as in some apps' built-in browsers).
      if (Date.now() - asked < NO_LIST_MS) setState({ phase: 'error', route: 'usb', problem: 'no-port-list' })
      else setState({ phase: 'idle' })
      return
    }
    // The serial monitor may have the port open; the flasher needs it. USB's own log replaces
    // reading it over Wi-Fi.
    stopWifiLog()
    await closeLink()
    setState({ phase: 'preparing', route: 'usb' })
    setLog([])
    let written = false
    try {
      const [image, firmware] = await Promise.all([prepareImage(driver), driver.loadFirmware(board)])
      const media = partition(flashLayout(), 'media').offset
      setState({ phase: 'sending', route: 'usb', fraction: 0 })
      const esptool = new LineBuffer()
      await driver.writeOverUsb(
        port,
        { chipFamily: firmware.chipFamily, parts: [...firmware.parts, { data: image, address: media }] },
        (fraction) => setState({ phase: 'sending', route: 'usb', fraction }),
        (text) => addLog('esptool', esptool.push(text)),
      )
      written = true
      markSent()
      setState({ phase: 'restarting' })
      // Restarts the screen out of the flasher and reads its boot log from the first line.
      const open = await openLink(driver, port, true)
      if (!wifiEnabled()) {
        // Nothing to set up: the screen shows it as soon as it starts, and its log keeps coming.
        // Once it's up, ask for its own Wi-Fi's name and password, for the card in the box.
        setState(done(false))
        setTimeout(() => void open.sendLine('wifi?').catch(() => {}), ASK_WIFI_AFTER_MS)
        return
      }
      const urls = await open.waitForPlayer()
      // The port stays open afterwards, so the log keeps coming until the person stops it.
      if (remember(urls)) setState(done(true))
      else setState({ phase: 'wifi-setup', failed: false })
    } catch (error) {
      // Once the picture is on the screen, a Wi-Fi hiccup doesn't undo it.
      if (written) setState(done(false))
      else {
        await closeLink()
        fail('usb', error)
      }
    }
  }

  /**
   * Just the firmware, over USB: what the screen shows stays. Uses the board connected already, or
   * opens a device list (so it runs straight from a click). `forBoard` is the board when the page
   * knows it for sure (the board said so); otherwise the one picked. False when no board was picked;
   * throws what went wrong otherwise.
   */
  async function updateOverUsb(onProgress: (fraction: number) => void, forBoard?: BoardId | null): Promise<boolean> {
    const driver = activeDriver
    const target = forBoard ?? board
    if (!driver.hasWebSerial()) throw new Error(problemMessage('no-serial'))
    if (!target) throw new Error(problemMessage('no-board'))
    if (running.current) throw new Error('Something else is being sent to your screen. Try again when it’s done.')
    running.current = true
    try {
      const port = linkPort.current ?? (await driver.choosePort())
      if (!port) return false
      stopWifiLog()
      await closeLink()
      setLog([])
      const firmware = await driver.loadFirmware(target)
      const esptool = new LineBuffer()
      await driver.writeOverUsb(
        port,
        { chipFamily: firmware.chipFamily, parts: firmware.parts },
        onProgress,
        (text) => addLog('esptool', esptool.push(text)),
      )
      // Restarts it on the new firmware and keeps its log coming.
      await openLink(driver, port, true)
      return true
    } finally {
      running.current = false
    }
  }

  /** Shows the screen's serial output without installing anything. */
  async function watchSerial() {
    if (running.current) return
    const driver = activeDriver
    if (!driver.hasWebSerial()) return
    running.current = true
    try {
      const port = await driver.choosePort()
      if (!port) return
      stopWifiLog()
      await closeLink()
      setLog([])
      await openLink(driver, port, false)
    } catch (error) {
      fail('usb', error)
    } finally {
      running.current = false
    }
  }

  async function restartScreen() {
    await link.current?.restart().catch(() => {})
  }

  /**
   * The board plugged in, as a hub for the boards it added, over the open USB link, or else the
   * screen connected over its own Wi-Fi; null without either.
   */
  function hubPort(): HubPort | null {
    const open = link.current
    if (!open) return currentScreenWifi()?.port() ?? null
    return {
      sendLine: (text) => open.sendLine(text),
      sendBytes: (bytes) => (open.sendBytes ? open.sendBytes(bytes) : Promise.reject(new Error('This link sends text only.'))),
      onLine: (listener) => {
        lineListeners.current.add(listener)
        return () => lineListeners.current.delete(listener)
      },
    }
  }

  /**
   * Opens the USB link to the board plugged in, without restarting it, unless it's open already.
   * Opens a device list the first time, so it must run straight from a click. False when there's
   * no board to open (the list was closed).
   */
  async function ensureLink(): Promise<boolean> {
    if (link.current || currentScreenWifi()) return true
    const driver = activeDriver
    if (!driver.hasWebSerial()) return false
    const port = await driver.choosePort()
    if (!port) return false
    stopWifiLog()
    setLog([])
    const opened = await openLink(driver, port, false)
    // Opening it may have restarted it: wait until it's up, restarting it if its radio isn't.
    const lines = hubPort()
    if (lines) await hubReady(lines, () => opened.restart(), driver.hubWaitScale ?? 1)
    return true
  }

  /** The other screens on the shared network, through the screen this page reaches there; null when it reaches none. */
  function network(): ScreenNetwork | null {
    const bridge = currentScreenWifi()
    if (!onSharedNetwork(bridge)) return null
    return {
      command: async (mac, line) => {
        const screen = networkScreensNow().find((item) => item.mac === mac)
        if (screen) await bridge.peer(screen.address).sendLine(line)
      },
    }
  }

  /**
   * Straight to each of `to` on the shared network, one after another, through the screen this
   * page reaches there. With `last` false, more follows (this screen), so it doesn't say it's done.
   * True if it all went.
   */
  async function sendOverNetwork(to: NetworkScreen[], last = true): Promise<boolean> {
    const bridge = currentScreenWifi()
    if (!onSharedNetwork(bridge)) {
      setState({ phase: 'error', route: 'link', problem: 'no-network' })
      return false
    }
    let current: NetworkScreen | null = null
    try {
      setState({ phase: 'preparing', route: 'link' })
      const image = await prepareImage(activeDriver, false)
      const header = readMediaHeader(image)
      for (const [index, board] of to.entries()) {
        current = board
        const progress = (fraction: number) =>
          setState({ phase: 'sending', route: 'link', fraction: (index + fraction) / to.length, to: board.name })
        progress(0)
        await bridge.peer(board.address).sendMedia(image, progress)
        updateLinkedBoard(board.mac, { on: true, ...(header ? { kind: null, crc32: header.crc32, length: header.length } : {}) })
      }
      if (last) setState({ phase: 'done', route: 'link', wifi: false })
      return true
    } catch (error) {
      if (current) updateLinkedBoard(current.mac, { on: false })
      fail('link', error)
      return false
    }
  }

  /** Sends one of the player's commands over the open USB link or Wi-Fi. False when there's neither. */
  async function sendLine(text: string): Promise<boolean> {
    const open = link.current ?? currentScreenWifi()
    if (!open) return false
    try {
      await open.sendLine(text)
      return true
    } catch {
      return false
    }
  }

  /**
   * To the screen connected over its own Wi-Fi (screenWifi.ts): what the phone does. `linked`: how
   * many other screens got it first, over the shared network.
   */
  async function sendOverScreenWifi(to: ScreenWifi, linked = 0) {
    const driver = activeDriver
    setState({ phase: 'preparing', route: 'wifi' })
    try {
      const image = await prepareImage(driver)
      setState({ phase: 'sending', route: 'wifi', fraction: 0 })
      await to.sendMedia(image, (fraction) => setState({ phase: 'sending', route: 'wifi', fraction }))
      markSent()
      setState({ phase: 'done', route: 'wifi', wifi: true, ...(linked ? { linked } : {}) })
    } catch (error) {
      fail('wifi', error)
    }
  }

  /** Every time after: send straight to the screen on the Wi-Fi, from this page. */
  async function sendWirelessly(known: KnownDevice) {
    const driver = activeDriver
    setState({ phase: 'preparing', route: 'wifi' })
    try {
      const image = await prepareImage(driver)
      setState({ phase: 'sending', route: 'wifi', fraction: null })
      await driver.sendInPage(known, image, screen)
      markSent()
      setState({ phase: 'done', route: 'wifi', wifi: true })
      // Show what the screen says about it, unless USB is already showing its log.
      if (!link.current) startWifiLog(known)
    } catch (error) {
      fail('wifi', error)
    }
  }

  /**
   * For browsers that won't let this page reach the screen: hand the picture to the screen's own
   * page in a small window. Opens a window, so it must run straight from a click.
   */
  async function sendThroughScreenPage(known: KnownDevice) {
    const driver = activeDriver
    let popup: Window
    try {
      popup = driver.openScreenWindow()
    } catch (error) {
      fail('wifi', error)
      return
    }
    setState({ phase: 'preparing', route: 'wifi' })
    try {
      const image = await prepareImage(driver)
      setState({ phase: 'sending', route: 'wifi', fraction: 0 })
      await driver.sendOverWifi(popup, known, image, screen, (fraction) =>
        setState({ phase: 'sending', route: 'wifi', fraction }),
      )
      markSent()
      setState({ phase: 'done', route: 'wifi', wifi: true })
      if (!link.current) startWifiLog(known)
    } catch (error) {
      if (!popup.closed) popup.close()
      fail('wifi', error)
    }
  }

  function run(task: () => Promise<void>) {
    if (running.current) return
    running.current = true
    void task().finally(() => {
      running.current = false
    })
  }

  function startWifi() {
    const over = currentScreenWifi()
    if (over) {
      run(() => sendOverScreenWifi(over))
      return
    }
    if (!wifiEnabled()) return
    const known = readKnownDevice()
    if (known) run(() => sendWirelessly(known))
  }

  // Opens a device list, so it must run straight from a click.
  function startUsb() {
    run(() => sendOverUsb())
  }

  /**
   * To each of `to` on the shared network, then, with `self`, to the screen this page is connected
   * to (or the board plugged in over USB).
   */
  function startLinked(to: NetworkScreen[], self = false) {
    if (!to.length) return
    run(async () => {
      const over = link.current ? null : currentScreenWifi()
      if (!(await sendOverNetwork(to, !self)) || !self) return
      if (over) await sendOverScreenWifi(over, to.length)
      else await sendOverUsb(linkPort.current, to.length)
    })
  }

  function startScreenPage() {
    if (!wifiEnabled()) return
    const known = readKnownDevice()
    if (known) run(() => sendThroughScreenPage(known))
  }

  /** Finds the screen from what was typed, checks it's there, and sends over Wi-Fi to it from now on. */
  async function connectScreen(input: string) {
    if (!wifiEnabled()) return
    const url = screenAddress(input)
    if (!url) {
      setConnect({ status: 'failed', url: null, problem: 'bad-address' })
      return
    }
    setConnect({ status: 'checking', url })
    try {
      const found = await activeDriver.findScreen(url, screen)
      remember([found.url, ...(found.localUrl ? [found.localUrl] : [])])
      setConnect({ status: 'idle' })
    } catch (error) {
      const problem = error instanceof WifiError && error.problem === 'other-screen' ? 'other-screen' : 'unreachable'
      setConnect({ status: 'failed', url, problem })
    }
  }

  /**
   * For browsers that won't let this page check the screen: keep the address anyway, so the
   * screen's own page can take pictures.
   */
  function keepAddress(url: string) {
    remember([url])
    setConnect({ status: 'idle' })
  }

  /** Forgets the screen, to connect to another. */
  function forgetScreen() {
    saveKnownDevice(null)
    setDevice(null)
    setConnect({ status: 'idle' })
  }

  /** Clears a finished or failed send's message. */
  const dismiss = useCallback(() => {
    setState((current) => (current.phase === 'done' || current.phase === 'error' ? { phase: 'idle' } : current))
  }, [])

  async function submitWifi(ssid: string, password: string) {
    const open = link.current
    if (!open) return
    setState({ phase: 'joining' })
    try {
      const urls = await open.joinWifi(ssid, password)
      const found = remember(urls)
      setState({ phase: 'done', route: 'usb', wifi: Boolean(found) })
    } catch {
      setState({ phase: 'wifi-setup', failed: true })
    }
  }

  function skipWifi() {
    setState({ phase: 'done', route: 'usb', wifi: false })
  }

  return {
    state,
    /** The screen's own Wi-Fi's name and password, once it said them over USB. */
    ownWifi,
    device,
    board,
    chooseBoard,
    log,
    expected,
    monitoring,
    /** Lines reach a screen: over USB, or over Wi-Fi to the one this page is connected to. */
    connected: monitoring || Boolean(wifiScreen),
    onScreen,
    usbAvailable: activeDriver.hasWebSerial(),
    startWifi,
    startUsb,
    startLinked,
    /** The other screens on the shared network, when this page reaches one there. */
    network,
    /** The board's lines and commands on the USB link if it's open already; null if it isn't. */
    port: hubPort,
    /** The same, opening the USB link first if need be (so: from a click). */
    connectPort: async () => ((await ensureLink()) ? hubPort() : null),
    startScreenPage,
    /** Just the firmware over USB; see updateOverUsb. */
    updateOverUsb,
    onLine,
    dismiss,
    submitWifi,
    skipWifi,
    wifiLog,
    startWifiLog: () => startWifiLog(),
    stopWifiLog,
    connect,
    connectScreen: (input: string) => void connectScreen(input),
    keepAddress,
    forgetScreen,
    /** Sends over Wi-Fi go to the screen at these addresses (from its log). */
    useScreen: (url: string, localUrl: string | null) => void remember([url, ...(localUrl ? [localUrl] : [])]),
    watchSerial: () => void watchSerial(),
    restartScreen: () => void restartScreen(),
    sendLine,
    stopSerial: () => void closeLink(),
  }
}
