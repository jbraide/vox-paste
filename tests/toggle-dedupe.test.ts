import { describe, expect, it } from 'vitest'
import {
  DUPLICATE_TOGGLE_WINDOW_MS,
  ToggleDedupe
} from '../src/main/input/toggle-dedupe'

describe('ToggleDedupe', () => {
  it('accepts the first toggle and drops another inside the window', () => {
    const gate = new ToggleDedupe()
    expect(gate.accept(1_000)).toBe(true)
    expect(gate.accept(1_006)).toBe(false)
    expect(gate.accept(1_000 + DUPLICATE_TOGGLE_WINDOW_MS - 1)).toBe(false)
  })

  it('accepts a toggle after the window has passed', () => {
    const gate = new ToggleDedupe()
    expect(gate.accept(1_000)).toBe(true)
    expect(gate.accept(1_000 + DUPLICATE_TOGGLE_WINDOW_MS)).toBe(true)
  })

  it('does not extend the window when a duplicate is dropped', () => {
    const gate = new ToggleDedupe()
    expect(gate.accept(0)).toBe(true)
    expect(gate.accept(400)).toBe(false)
    expect(gate.accept(500)).toBe(true)
  })

  it('supports a custom window', () => {
    const gate = new ToggleDedupe(100)
    expect(gate.accept(0)).toBe(true)
    expect(gate.accept(99)).toBe(false)
    expect(gate.accept(100)).toBe(true)
  })
})
