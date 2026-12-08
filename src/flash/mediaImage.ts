import type { Size } from '../crop.ts'
import { MEDIA_HEADER_BYTES } from '../flashLayout.ts'

/**
 * The media image written into the screen's "media" partition: a 4 KB header, then the JPEG,
 * GIF or text design. Keep in step with firmware/main/media_format.h.
 *
 *   0x0000  "ESPM"
 *   0x0004  u16 version (1)
 *   0x0006  u16 kind (1 = JPEG, 2 = GIF, 3 = text design (src/text/sceneFormat.ts),
 *                     4 = shot counter (src/shots/shotsCore.ts), 5 = digital clock (src/clock/clockCore.ts),
 *                     6 = proximity screen (src/near/nearCore.ts), 7 = Forehead, the guessing game
 *                     (src/guess/guessCore.ts), 8 = Spin the Bottle (src/bottle/bottleCore.ts))
 *   0x0008  u16 screen width, u16 screen height
 *   0x000C  u32 payload length
 *   0x0010  u32 CRC-32 of the payload (as in zlib)
 *   0x0014  0xFF ×4 (the last of a playlist)
 *   0x0018  u8 backlight brightness, 1..100 percent; 0xFF leaves it to the payload (full, or a
 *           text design's own)
 *   0x0019  0xFF up to 0x1000, then the payload
 */
export const MEDIA_MAGIC = 'ESPM'
export const MEDIA_VERSION = 1

export type MediaKind = 'jpeg' | 'gif' | 'scene' | 'shots' | 'clock' | 'near' | 'guess' | 'bottle'

const KIND_CODE: Record<MediaKind, number> = { jpeg: 1, gif: 2, scene: 3, shots: 4, clock: 5, near: 6, guess: 7, bottle: 8 }
const KIND_OF: Record<number, MediaKind> = { 1: 'jpeg', 2: 'gif', 3: 'scene', 4: 'shots', 5: 'clock', 6: 'near', 7: 'guess', 8: 'bottle' }

/** The file type a text design travels as inside this site. */
export const SCENE_TYPE = 'application/x-esper-scene'

/** The file type the digital clock travels as inside this site. */
export const CLOCK_TYPE = 'application/x-esper-clock'

/** The file type the proximity screen travels as inside this site. */
export const NEAR_TYPE = 'application/x-esper-near'

/** The file type the guessing game travels as inside this site. */
export const GUESS_TYPE = 'application/x-esper-guess'

/** The file type Spin the Bottle travels as inside this site. */
export const BOTTLE_TYPE = 'application/x-esper-bottle'

/** The file type the shot counter travels as inside this site. */
export const SHOTS_TYPE = 'application/x-esper-shots'

let table: Uint32Array | null = null

/** CRC-32 as used by zlib and PNG. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  if (!table) {
    table = new Uint32Array(256)
    for (let i = 0; i < 256; i++) {
      let c = i
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      table[i] = c >>> 0
    }
  }
  let value = ~crc >>> 0
  for (let i = 0; i < bytes.length; i++) value = table[(value ^ bytes[i]!) & 0xff]! ^ (value >>> 8)
  return ~value >>> 0
}

/** `brightness` dims the backlight while it shows (1..100 percent); left out, it's up to the payload. */
export function packMediaImage(kind: MediaKind, payload: Uint8Array, screen: Size, brightness?: number): Uint8Array {
  const image = new Uint8Array(MEDIA_HEADER_BYTES + payload.length)
  image.fill(0xff, 0, MEDIA_HEADER_BYTES)
  image.set([...MEDIA_MAGIC].map((char) => char.charCodeAt(0)), 0)
  const view = new DataView(image.buffer)
  view.setUint16(4, MEDIA_VERSION, true)
  view.setUint16(6, KIND_CODE[kind], true)
  view.setUint16(8, screen.width, true)
  view.setUint16(10, screen.height, true)
  view.setUint32(12, payload.length, true)
  view.setUint32(16, crc32(payload), true)
  if (brightness !== undefined) image[0x18] = Math.max(1, Math.min(100, Math.round(brightness)))
  image.set(payload, MEDIA_HEADER_BYTES)
  return image
}

export type MediaHeader = {
  kind: MediaKind
  screen: Size
  length: number
  crc32: number
}

/** Reads a header back, for checks. Null when it isn't a media image. */
export function readMediaHeader(image: Uint8Array): MediaHeader | null {
  if (image.length < 20 || String.fromCharCode(...image.subarray(0, 4)) !== MEDIA_MAGIC) return null
  const view = new DataView(image.buffer, image.byteOffset, image.byteLength)
  if (view.getUint16(4, true) !== MEDIA_VERSION) return null
  const kind = KIND_OF[view.getUint16(6, true)]
  if (!kind) return null
  return {
    kind,
    screen: { width: view.getUint16(8, true), height: view.getUint16(10, true) },
    length: view.getUint32(12, true),
    crc32: view.getUint32(16, true),
  }
}
