import { describe, expect, it } from 'vitest'
import {
  CLIPBOARD_HINT_MIN_MS,
  computeOverlayDisplay
} from '../src/main/overlay-visibility'

describe('overlay visibility', () => {
  it('keeps active recording and processing states visible with no hide timer', () => {
    for (const phase of ['recording', 'transcribing', 'cleaning', 'inserting'] as const) {
      const display = computeOverlayDisplay({ phase })
      expect(display.visible).toBe(true)
      expect(display.hideDelayMs).toBeNull()
      expect(display.width).toBeLessThanOrEqual(400)
      expect(display.height).toBeLessThanOrEqual(96)
    }
  })

  it('keeps every overlay state in a small widget size', () => {
    const states = [
      { phase: 'idle' as const },
      { phase: 'idle' as const, message: 'Recording was too short.' },
      {
        phase: 'idle' as const,
        resultPreview: 'Final text.',
        insertion: 'copied' as const,
        clipboardWritten: true
      },
      {
        phase: 'idle' as const,
        resultPreview: 'Final text.',
        insertion: 'copied' as const,
        clipboardWritten: false
      },
      { phase: 'transcription_failed' as const, message: 'Groq timed out.' }
    ]
    for (const state of states) {
      const display = computeOverlayDisplay(state)
      expect(display.width).toBeLessThanOrEqual(420)
      expect(display.height).toBeLessThanOrEqual(140)
    }
  })

  it('stays hidden after a successful paste so it does not take focus', () => {
    const pasted = computeOverlayDisplay({
      phase: 'idle',
      message: 'Pasted.',
      resultPreview: 'Final text.',
      insertion: 'pasted',
      clipboardWritten: true
    })
    expect(pasted.visible).toBe(false)
    expect(pasted.hideDelayMs).toBeNull()
  })

  it('keeps the pending failure overlay visible until the user acts', () => {
    const display = computeOverlayDisplay({
      phase: 'transcription_failed',
      message: 'Groq timed out.',
      pending: {
        durationMs: 1200,
        error: { code: 'GROQ_TIMEOUT', message: 'Groq timed out.', retryable: true }
      }
    })
    expect(display.visible).toBe(true)
    expect(display.hideDelayMs).toBeNull()
    expect(display.height).toBeGreaterThan(96)
  })

  it('shows the clipboard hint for at least 3 seconds', () => {
    const copied = computeOverlayDisplay({
      phase: 'idle',
      message: 'Copied. Press Ctrl+V.',
      resultPreview: 'Final text.',
      insertion: 'copied',
      clipboardWritten: true
    })
    expect(copied.visible).toBe(true)
    expect(copied.hideDelayMs).not.toBeNull()
    expect(copied.hideDelayMs!).toBeGreaterThanOrEqual(CLIPBOARD_HINT_MIN_MS)
    expect(CLIPBOARD_HINT_MIN_MS).toBe(3000)
  })

  it('keeps the copy action visible longer after a clipboard failure', () => {
    const failed = computeOverlayDisplay({
      phase: 'idle',
      message: 'Could not copy the text to the clipboard.',
      resultPreview: 'Final text.',
      insertion: 'copied',
      clipboardWritten: false
    })
    expect(failed.visible).toBe(true)
    expect(failed.hideDelayMs!).toBeGreaterThanOrEqual(5000)
  })

  it('shows a short notice for idle messages and hides a plain idle state', () => {
    const notice = computeOverlayDisplay({ phase: 'idle', message: 'Recording was too short.' })
    expect(notice.visible).toBe(true)
    expect(notice.hideDelayMs).toBe(3000)
    expect(computeOverlayDisplay({ phase: 'idle' }).visible).toBe(false)
  })
})
