// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parseHubLine } from './hubLines.ts'

const HUB = '24:6f:28:00:00:01'
const BAR = '24:6f:28:aa:bb:cc'
const DOOR = '24:6f:28:11:22:33'

describe('reading what the hub says', () => {
  it('reads each kind of answer, names and notes with spaces included', () => {
    expect(parseHubLine(`I (99) link: @me ${DOOR} child devkit-38 1.9.0 ${HUB} Bar hub`)).toEqual({
      type: 'me',
      me: { mac: DOOR, role: 'child', board: 'devkit-38', version: '1.9.0', hubMac: HUB, hubName: 'Bar hub' },
    })
    expect(parseHubLine(`I (99) link: @me ${HUB} free devkit-30 1.9.0 - -`)).toMatchObject({ me: { role: 'free', hubMac: null, hubName: null } })
    expect(parseHubLine(`I (99) link: @child ${BAR} on -41 devkit-30 1.9.0 2 0a0b0c0d 5420 Bar left`)).toEqual({
      type: 'child',
      child: { mac: BAR, name: 'Bar left', on: true, rssi: -41, board: 'devkit-30', version: '1.9.0', kind: 2, crc32: 0x0a0b0c0d, length: 5420 },
    })
    expect(parseHubLine(`I (99) link: @child ${DOOR} off - - - - - - ESPER-2233`)).toEqual({
      type: 'child',
      child: { mac: DOOR, name: 'ESPER-2233', on: false, rssi: null, board: null, version: null, kind: null, crc32: null, length: null },
    })
    expect(parseHubLine(`I (99) link: @added ${BAR} devkit-30 1.9.0 ESPER-BBCC`)).toEqual({
      type: 'added',
      mac: BAR,
      board: 'devkit-30',
      version: '1.9.0',
      name: 'ESPER-BBCC',
    })
    expect(parseHubLine(`I (99) link: @note ${BAR} shots: count 4 (tilt)`)).toEqual({ type: 'note', mac: BAR, text: 'shots: count 4 (tilt)' })
    expect(parseHubLine(`I (99) link: @fail ${BAR} other-board`)).toEqual({ type: 'fail', mac: BAR, why: 'other-board' })
    expect(parseHubLine('I (99) link: @fail - child')).toEqual({ type: 'fail', mac: null, why: 'child' })
    expect(parseHubLine(`I (99) link: @fail ${BAR} something-new`)).toEqual({ type: 'fail', mac: BAR, why: 'failed' })
    expect(parseHubLine(`I (99) link: @again ${BAR} 2048`)).toEqual({ type: 'again', mac: BAR, sent: 2048 })
    expect(parseHubLine('I (99) link: @adding 60')).toEqual({ type: 'adding', seconds: 60 })
    expect(parseHubLine('I (99) link: @list')).toEqual({ type: 'list' })
  })

  it("ignores the board's other lines, and damaged ones", () => {
    expect(parseHubLine('I (99) shots: count 4')).toBeNull()
    expect(parseHubLine('I (99) link: answering ESPER-0001, which is adding boards (-38 dBm)')).toBeNull()
    expect(parseHubLine('I (99) link: @child not-a-mac on')).toBeNull()
    expect(parseHubLine('I (99) link: @ack 24:6f:28:aa:bb:cc')).toBeNull()
    expect(parseHubLine('I (99) link: @mystery')).toBeNull()
  })
})
