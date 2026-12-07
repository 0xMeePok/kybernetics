import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import BoardScreen from './components/BoardScreen.tsx'
import CompressionPanel from './components/CompressionPanel.tsx'
import CropControl from './components/CropControl.tsx'
import CropEditor from './components/CropEditor.tsx'
import { SCREENS_EMPTY_HELPER } from './components/viewportState.ts'
import BrightnessPanel from './components/BrightnessPanel.tsx'
import { useBrightness } from './brightness.ts'
import FlashPanel from './components/FlashPanel.tsx'
import SerialPanel from './components/SerialPanel.tsx'
import ExamplesSection from './components/ExamplesSection.tsx'
import Footer from './components/Footer.tsx'
import Header from './components/Header.tsx'
import MyUploadsSection from './components/MyUploadsSection.tsx'
import TryYourOwnSection from './components/TryYourOwnSection.tsx'
import { SCREEN, SCREEN_ID } from './screens.ts'
import { useCompression } from './compress/useCompression.ts'
import { exampleById } from './examples.ts'
import { FLASH_COPY } from './flash/copy.ts'
import type { FlashSource } from './flash/deviceAsset.ts'
import { calloutPicture } from './callout.ts'
import { exampleTurn, turnedSize, useExampleTurn } from './exampleTurn.ts'
import { usesTwelveHourClock } from './clock.ts'
import { packClock } from './clock/clockCore.ts'
import { CLOCK_TYPE } from './flash/mediaImage.ts'
import { assetIdentity, itemStatus } from './flash/onScreen.ts'
import { busy as flashBusy, useFlash } from './flash/useFlash.ts'
import { mediaBudget } from './flashLayout.ts'
import { useScreenContent } from './useScreenContent.ts'

/**
 * Pictures (your own uploads, cropped and compressed) or Screens (the ready-made clock and
 * callout): previewed on the screen and sent to it the same way, each on its own page.
 */
export default function PicturesPage({ page = 'pictures' }: { page?: 'pictures' | 'screens' }) {
  const screens = page === 'screens'
  const nothing = screens ? FLASH_COPY.nothingScreen : FLASH_COPY.nothing
  const screenId = SCREEN_ID
  const screen = SCREEN
  const content = useScreenContent()
  const turn = useExampleTurn()
  const [editing, setEditing] = useState(false)
  const cropButtonRef = useRef<HTMLButtonElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const returnFocus = useRef(false)
  const current = content.current
  const compression = useCompression(current, screenId, content.chooseCompression)
  const showOriginal = compression.state.visible && compression.state.showingOriginal
  const editorOpen = editing && current !== null
  const asset = content.assetFor(screenId)
  const flashBlocked = !asset ? nothing : null
  const selected = assetIdentity(asset, content.selectedId)
  const viewport = content.viewportFor(screenId, showOriginal)
  // An example on a screen on its side shows as it reads: wider than tall.
  const shownScreen =
    viewport.status === 'layout' && turn & 1
      ? { ...screen, ...turnedSize(screen, turn), bezelCaption: `Your screen on its side (${screen.height} × ${screen.width})` }
      : screen
  const [brightness, setBrightness] = useBrightness(page)
  const flash = useFlash({
    brightness,
    screen,
    budget: mediaBudget(screenId),
    source: flashSource,
    identity: () => assetIdentity(content.assetFor(screenId), content.selectedId),
  })
  // A new pick clears the last send's "Done" or error: it was about something else.
  const selectionKey = selected ? `${selected.item}|${selected.version}` : (current?.url ?? asset?.kind ?? 'none')
  const { dismiss: dismissFlash } = flash
  useEffect(() => {
    dismissFlash()
  }, [selectionKey, dismissFlash])

  /** What a send puts on the screen, worked out at the moment it is clicked. */
  async function flashSource(): Promise<FlashSource> {
    const now = content.assetFor(screenId)
    if (!now) throw new Error(nothing)
    if (now.kind === 'upload') {
      return now.compressed
        ? { kind: 'ready', blob: now.blob, type: now.type }
        : { kind: 'convert', blob: now.blob, animated: now.animated, crop: now.crop }
    }
    const example = exampleById(now.id)
    if (!example) throw new Error(nothing)
    if (example.kind === 'clock') {
      // The screen draws the clock itself; this site tells it the time once it starts.
      const offset = -new Date().getTimezoneOffset()
      const payload = packClock(usesTwelveHourClock(), offset, Math.floor(Date.now() / 1000), exampleTurn())
      return { kind: 'ready', blob: new Blob([payload.slice().buffer], { type: CLOCK_TYPE }), type: CLOCK_TYPE }
    }
    return { kind: 'convert', blob: await calloutPicture(screen, exampleTurn()), animated: false, crop: null }
  }

  useEffect(() => {
    if (editorOpen || !returnFocus.current) return
    returnFocus.current = false
    cropButtonRef.current?.focus()
  }, [editorOpen])

  function closeEditor() {
    returnFocus.current = true
    setEditing(false)
  }

  function openPicker() {
    fileInputRef.current?.click()
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.target
    if (!(input instanceof HTMLInputElement)) return
    const file = input.files?.[0]
    input.value = ''
    if (file) void content.openFile(file)
  }

  return (
    <>
      <div className="page" inert={editorOpen}>
        <Header page={page} />
        <main className="page-main">
          <div className="preview-column">
            <BoardScreen
              screen={shownScreen}
              state={viewport}
              libraryHasItems={content.libraryHasItems}
              brightness={brightness}
              emptyHelper={screens ? SCREENS_EMPTY_HELPER : undefined}
              cropControl={
                screens ? null : (
                  <CropControl
                    enabled={content.canCrop}
                    cropped={Boolean(current?.crops[screenId])}
                    announcement={content.cropMessage.text}
                    announcementNonce={content.cropMessage.nonce}
                    buttonRef={cropButtonRef}
                    onOpen={() => setEditing(true)}
                  />
                )
              }
            />
            {screens ? null : (
              <CompressionPanel
                state={compression.state}
                onSelect={compression.select}
                onToggleOriginal={compression.toggleOriginal}
              />
            )}
            <BrightnessPanel value={brightness} onChange={setBrightness} />
            <FlashPanel
              state={flash.state}
              blocked={flashBlocked}
              screenUrl={flash.device?.url ?? null}
              connect={flash.connect}
              onConnect={flash.connectScreen}
              onKeepAddress={flash.keepAddress}
              onForgetScreen={flash.forgetScreen}
              usbAvailable={flash.usbAvailable}
              board={flash.board}
              onChooseBoard={flash.chooseBoard}
              onStartWifi={flash.startWifi}
              onStartUsb={flash.startUsb}
              onStartLinked={flash.startLinked}
              onStartScreenPage={flash.startScreenPage}
              onDismiss={flash.dismiss}
              onSubmitWifi={(ssid, password) => void flash.submitWifi(ssid, password)}
              onSkipWifi={flash.skipWifi}
              ownWifi={flash.ownWifi}
            />
            {flash.usbAvailable || flash.device ? (
              <SerialPanel
                log={flash.log}
                expected={flash.expected}
                monitoring={flash.monitoring}
                busy={flashBusy(flash.state)}
                onWatch={flash.watchSerial}
                onRestart={flash.restartScreen}
                onStop={flash.stopSerial}
                knownUrl={flash.device?.url ?? null}
                onUseScreen={flash.useScreen}
                usbAvailable={flash.usbAvailable}
                wifiLog={flash.wifiLog}
                onWatchWifi={flash.startWifiLog}
                onStopWifi={flash.stopWifiLog}
              />
            ) : null}
          </div>
          <div className="controls">
            {screens ? (
              <ExamplesSection
                selectedId={content.selectedExampleId}
                statusFor={(id) => itemStatus(`example:${id}`, selected, flash.onScreen)}
                onSelect={content.selectExample}
              />
            ) : (
              <>
                <TryYourOwnSection onBrowse={openPicker} />
                <MyUploadsSection
                  phase={content.phase}
                  tiles={content.tiles}
                  selectedId={content.selectedId}
                  statusFor={(id) => itemStatus(`upload:${id}`, selected, flash.onScreen)}
                  saveError={content.saveError}
                  announcement={content.announcement}
                  announcementNonce={content.announcementNonce}
                  onOpenPicker={openPicker}
                  onSelect={content.selectUpload}
                  onDelete={content.removeUpload}
                />
                <input
                  ref={fileInputRef}
                  className="visually-hidden"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  tabIndex={-1}
                  aria-hidden="true"
                  onChange={onFileChange}
                />
              </>
            )}
          </div>
        </main>
        <Footer />
      </div>
      {editorOpen && current ? (
        <CropEditor
          key={`${current.url}:${screenId}`}
          screen={screen}
          media={{
            url: current.url,
            name: current.name,
            animated: current.animated,
            source: current.source,
          }}
          saved={current.crops[screenId] ?? null}
          onCancel={closeEditor}
          onApply={(crop) => {
            content.applyCrop(screenId, crop)
            closeEditor()
          }}
        />
      ) : null}
    </>
  )
}
