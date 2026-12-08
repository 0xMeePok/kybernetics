import { HubError } from '../link/hub.ts'
import { TooBigError } from './deviceAsset.ts'
import { UsbError } from './usb.ts'

export const FLASH_COPY = {
  sendWifi: 'Send over Wi-Fi',
  sendUsb: 'Send over USB',
  helperUsb: 'Plug your screen in with a USB cable. The first time, Chrome asks you to pick it.',
  helperWifi: 'Sends go straight to your screen over its own Wi-Fi.',
  connectFirst: 'Join your screen’s Wi-Fi and tap Connect above to send to it.',
  ownWifi: 'Its own Wi-Fi (for the card in the box):',
  ownWifiPassword: 'password',
  usbSummary: 'Install over USB',
  usbSummaryHelper: 'Only needed for a screen without the Kybernetics firmware, or to repair one.',
  dismiss: 'Dismiss',
  nothing: 'Upload a picture or pick a saved one first.',
  nothingScreen: 'Pick a screen first.',
  preparing: 'Getting your picture ready…',
  installing: 'Installing on your screen…',
  sendingWifi: 'Sending over Wi-Fi…',
  restarting: 'Restarting your screen…',
  done: 'Done. Your screen is showing it now.',
  doneUsbOnly: 'To change it, plug it in again and send over USB.',
  boardHeading: 'Which board is your screen wired to?',
  boardHelper: 'Each board gets firmware made for its wiring. The wrong one leaves the screen dark.',
  pickBoard: 'Pick the board your screen is wired to first.',
  serialHeading: "Your screen's serial output",
  serialHelperUsbOnly: "Live from your screen over USB, from the very first line (with esptool's lines while installing).",
  serialChecksHeading: 'What the screen reported',
  serialChecksNote:
    "The board can only report what it sent: nothing is wired back from the screen, so it can't see the glass. If these are ticked but the screen stays dark, the problem is the wiring, power or the screen itself.",
  serialEmpty: 'Nothing received yet.',
  serialWatch: 'Show output over USB',
  serialRestart: 'Restart screen',
  serialStop: 'Stop',
  serialListening: 'Listening to your screen…',
  sendTo: 'Send to',
  sendToThis: 'This screen',
  sendToOff: 'not answering last time',
  sendLinked: (name: string) => `Send to ${name}`,
  linkedHelper: 'Goes straight to each one over your shared Wi-Fi network.',
  linkedSelfHelper: 'Goes straight to each one over your shared Wi-Fi network, this screen too.',
  doneBoth: 'Done. This screen and the others are showing it now.',
  sendingLinked: (name: string) => `Sending to ${name}…`,
  doneLinked: 'Done. Each screen got it over your Wi-Fi network.',
} as const

export type FlashProblem =
  | 'no-serial'
  | 'too-big'
  | 'busy'
  | 'no-response'
  | 'stalled'
  | 'wrong-chip'
  | 'unplugged'
  | 'verify-failed'
  | 'no-board'
  | 'no-port-list'
  | 'failed'
  | 'hub-old'
  | 'hub-radio-off'
  | 'hub-silent'
  | 'hub-child'
  | 'linked-off'
  | 'linked-busy'
  | 'linked-too-big'
  | 'linked-damaged'
  | 'linked-lost'
  | 'linked-flash'
  | 'linked-other-board'
  | 'no-network'

const MESSAGES: Record<FlashProblem, string> = {
  'no-serial': 'Sending to your screen needs Chrome, Edge or Brave on a computer, with the screen plugged in over USB.',
  'too-big': 'This is too big for your screen, even with strong compression.',
  busy: "Another app is using your screen's USB connection. Close it (for example a serial monitor), then try again.",
  stalled:
    "Your screen stopped answering part way through, so nothing changed. Close any other tab or app using the screen's USB, unplug it, plug it back in, and try again.",
  'no-response':
    "Your screen didn't answer. Unplug it, plug it back in, and try again. If that doesn't work, hold the BOOT button on the board while you click.",
  'wrong-chip': "That device isn't a Kybernetics screen. Pick your screen's board in the list.",
  unplugged: 'The screen was unplugged. Plug it back in and try again.',
  'verify-failed':
    "What's in your screen's memory doesn't match what was sent, so the install didn't take. Try again; if it keeps happening, try another USB cable.",
  'no-board': FLASH_COPY.pickBoard,
  'no-port-list':
    "Nothing was sent: this browser didn't show the list of USB devices to pick your screen from (the Claude app's built-in browser can't). Open this page in Chrome or Edge to send over USB.",
  failed: "The picture didn't reach your screen. Try again.",
  'hub-old':
    'Your main screen has firmware from before linking. Update it first on the Update page (over Wi-Fi, or with its USB cable), then try again.',
  'hub-radio-off': "The radio on the board plugged in didn't start. Restart it from the serial panel and try again.",
  'hub-silent': 'The board plugged in stopped answering. Unplug it, plug it back in, and try again.',
  'hub-child':
    'The board plugged in is itself linked to another board, so it can’t send to others. Make it leave on the Boards page first.',
  'linked-off': "That board didn't answer. Check it's switched on and near the board plugged in, then try again.",
  'linked-busy': 'That board is busy with another send. Try again in a moment.',
  'linked-too-big': "That's too big for the other board's memory.",
  'linked-damaged': 'It arrived damaged at the other board, so it kept what it had. Try again.',
  'linked-lost': 'The send was interrupted part way. Try again.',
  'linked-flash': "The other board couldn't save it. Try again; if it keeps happening, update that board over USB.",
  'linked-other-board':
    'That board is a different kind from the one plugged in, so it can’t take this board’s firmware. Plug it in and update it over USB.',
  'no-network':
    'Your other screens are on your shared Wi-Fi network. Put your phone on that network, then connect to one of them on the Boards page.',
}

export function problemMessage(problem: FlashProblem, detail?: string): string {
  if (problem === 'failed' && detail) return detail
  return MESSAGES[problem]
}

/** Why USB can't be used in this browser. */
export function needsChromeMessage(): string {
  return problemMessage('no-serial')
}

const HUB_PROBLEMS: Record<HubError['problem'], FlashProblem> = {
  'old-firmware': 'hub-old',
  'radio-off': 'hub-radio-off',
  'no-answer': 'hub-silent',
  child: 'hub-child',
  off: 'linked-off',
  busy: 'linked-busy',
  'too-big': 'linked-too-big',
  damaged: 'linked-damaged',
  lost: 'linked-lost',
  failed: 'linked-flash',
  'other-board': 'linked-other-board',
}

/** Turns anything thrown during a send into a plain problem. */
export function problemFor(error: unknown): { problem: FlashProblem; detail?: string } {
  if (error instanceof TooBigError) return { problem: 'too-big' }
  if (error instanceof HubError) return { problem: HUB_PROBLEMS[error.problem] }
  if (error instanceof UsbError) return { problem: error.problem }
  return { problem: 'failed', detail: error instanceof Error ? error.message : undefined }
}
