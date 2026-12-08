/**
 * The board plugged in over USB, or the screen reached over its own Wi-Fi: lines to send it and
 * the lines it prints. Proximity (near/nearBoard.ts) talks to its radio this way.
 */
export type HubPort = {
  sendLine(text: string): Promise<void>
  sendBytes(bytes: Uint8Array): Promise<void>
  /** Each whole line the board prints, as it arrives. Returns a function that stops listening. */
  onLine(listener: (line: string) => void): () => void
}

/** Why something asked of the board's radio didn't happen. */
export type HubProblem = 'no-answer' | 'old-firmware' | 'radio-off' | 'off' | 'failed'

export class HubError extends Error {
  readonly problem: HubProblem
  constructor(problem: HubProblem, detail?: string) {
    super(detail ?? problem)
    this.problem = problem
  }
}

/**
 * Sends a command to the board and waits for the first answer `pick` takes (anything but
 * undefined), reading its lines with `parse`. Listens before sending, so a quick answer isn't
 * missed. A board whose radio didn't start says so ("@off"), and one that says nothing in time
 * fails with "no-answer".
 */
export function askBoard<E extends { type: string }, T>(
  port: HubPort,
  parse: (line: string) => E | null,
  send: () => Promise<void>,
  pick: (event: E) => T | undefined,
  timeoutMs: number,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let finished = false
    const finish = (action: () => void) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      stop()
      action()
    }
    const stop = port.onLine((line) => {
      const event = parse(line)
      if (!event) return
      if (event.type === 'off') {
        finish(() => reject(new HubError('radio-off')))
        return
      }
      try {
        const answer = pick(event)
        if (answer !== undefined) finish(() => resolve(answer))
      } catch (error) {
        finish(() => reject(error))
      }
    })
    const timer = setTimeout(() => finish(() => reject(new HubError('no-answer'))), timeoutMs)
    send().catch((error: unknown) => finish(() => reject(error)))
  })
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * What a board says to "link ?" (firmware/main/link.h): `link: @me MAC ...` when its radio is up,
 * `link: @off` when it isn't. Null for any other line.
 */
export function parseLinkAnswer(line: string): { type: 'me' } | { type: 'off' } | null {
  const match = /\blink: @(me|off)\b/.exec(line)
  return match ? { type: match[1] as 'me' | 'off' } : null
}

/**
 * Waits for a board just opened over USB to take "link" commands, so nobody has to restart it by
 * hand. Opening the port restarts some boards (a DevKit's USB chip is wired to its EN pin): while
 * one starts it says nothing, then "@off" until its radio is up, about 1.5 s in. It's asked every
 * so often; if its radio still isn't on after a while, `restart` restarts it once and it's asked
 * again. A board that never answers (firmware from before linking) is left for the caller to find.
 */
export async function hubReady(port: HubPort, restart: () => Promise<void>, scale = 1): Promise<void> {
  for (let round = 0; round < 2; round++) {
    let off = false
    for (let tries = 0; tries < 8; tries++) {
      const answer = await askBoard(
        port,
        parseLinkAnswer,
        () => port.sendLine('link ?'),
        (event) => (event.type === 'me' ? 'ready' : undefined),
        1000 * scale,
      ).catch((error: unknown) => {
        if (error instanceof HubError) return error.problem
        throw error
      })
      if (answer === 'ready') return
      if (answer !== 'radio-off') continue // no answer yet: still starting, or old firmware
      off = true
      await pause(500 * scale)
    }
    if (!off) return
    await restart()
  }
}
