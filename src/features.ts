/**
 * Feature flags, read from Vite env vars at build time.
 *
 * VITE_FACTORY_APP: "true" turns on the factory app (ASH-33): a 640 KB Wi-Fi + OTA downloader
 * that holding BOOT goes back to (ASH-32). It is off for now, which gives pictures more room.
 * Turn it on in Vercel (Settings → Environment Variables) or in .env.local, then rebuild.
 */
export const FACTORY_APP_ENABLED = import.meta.env.VITE_FACTORY_APP === 'true'

/**
 * VITE_WIFI: "true" turns on the older home-network mode: setting up the screen to join your Wi-Fi
 * after a USB send, then sending to it, finding it by name and reading its log there. It is off.
 * The screen's own Wi-Fi (src/flash/screenWifi.ts) is always on and needs no flag. The firmware's
 * matching switch is ESPER_WIFI in firmware/main/Kconfig.projbuild: turn both on together. Read
 * when used (not once at load) so tests can turn it on and off.
 */
export function wifiEnabled(): boolean {
  return import.meta.env.VITE_WIFI === 'true'
}
