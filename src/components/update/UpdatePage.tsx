import { busy as flashBusy, useFlash } from '../../flash/useFlash.ts'
import { WIFI_UPDATE_VERSION } from '../../flash/wifiUpdate.ts'
import { mediaBudget } from '../../flashLayout.ts'
import { SCREEN, SCREEN_ID } from '../../screens.ts'
import Footer from '../Footer.tsx'
import Header from '../Header.tsx'
import SerialPanel from '../SerialPanel.tsx'
import UpdatePanel, { FallbackMethod, RadioSteps } from './UpdatePanel.tsx'
import './update.css'

/**
 * The Update page: new firmware for a screen, over its own Wi-Fi first, then USB, with the radio
 * link as the fallback at the end.
 */
export default function UpdatePage() {
  const flash = useFlash({
    screen: SCREEN,
    budget: mediaBudget(SCREEN_ID),
    source: async () => {
      throw new Error('Nothing to send from this page.')
    },
    identity: () => null,
  })

  return (
    <div className="page">
      <Header page="update" />
      <main className="page-main update-page">
        <UpdatePanel flash={flash} />

        <section className="panel update-panel" aria-labelledby="update-know-heading">
          <h2 id="update-know-heading">Good to know</h2>
          <ul className="update-list">
            <li>Updating keeps what your screen shows: your picture, sign or game stays on it.</li>
            <li>
              Your screen only takes updates made by Kybernetics, and never goes back to an older version.
            </li>
            <li>
              Screens with firmware older than {WIFI_UPDATE_VERSION} update once over USB first. After that, Wi-Fi works every time.
            </li>
            <li>Your screen’s own Wi-Fi has no internet, so the update is downloaded before you join it.</li>
          </ul>
        </section>

        {flash.usbAvailable ? (
          <SerialPanel
            log={flash.log}
            expected={null}
            monitoring={flash.monitoring}
            busy={flashBusy(flash.state)}
            onWatch={flash.watchSerial}
            onRestart={flash.restartScreen}
            onStop={flash.stopSerial}
            knownUrl={null}
            onUseScreen={flash.useScreen}
            usbAvailable={flash.usbAvailable}
            wifiLog={flash.wifiLog}
            onWatchWifi={flash.startWifiLog}
            onStopWifi={flash.stopWifiLog}
          />
        ) : null}

        <FallbackMethod>
          <RadioSteps />
        </FallbackMethod>
      </main>
      <Footer />
    </div>
  )
}
