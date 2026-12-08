// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parseLinkAnswer } from './hub.ts'

describe('what a board says to "link ?"', () => {
  it('reads that its radio is up, or off', () => {
    expect(parseLinkAnswer('I (6191) link: @me e0:72:a1:11:8a:c0 free c3-mini 1.27.0 - -')).toEqual({ type: 'me' })
    expect(parseLinkAnswer('I (99) link: @off')).toEqual({ type: 'off' })
  })

  it("ignores the board's other lines", () => {
    expect(parseLinkAnswer('I (99) link: @list')).toBeNull()
    expect(parseLinkAnswer('I (99) wifi: @me')).toBeNull()
    expect(parseLinkAnswer('I (99) link: @meow')).toBeNull()
  })
})
