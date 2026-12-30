import type { DictationState } from '../shared/types'

export interface OverlayDisplay {
  visible: boolean
  width: number
  height: number
  /** null means keep the overlay visible until the next state change. */
  hideDelayMs: number | null
}

export const CLIPBOARD_HINT_MIN_MS = 3000
const COPIED_HINT_HIDE_MS = 4000
const CLIPBOARD_FAILURE_HIDE_MS = 10000
const ERROR_HIDE_MS = 3000

/**
 * Decides overlay size, visibility, and hide delay for each state.
 * A clipboard fallback hint stays visible for at least 3 seconds.
 */
export function computeOverlayDisplay(state: DictationState): OverlayDisplay {
  switch (state.phase) {
    case 'recording':
    case 'transcribing':
    case 'cleaning':
    case 'inserting': {
      // The overlay stays visible through clipboard write so the app keeps
      // focus on Wayland; it is hidden by the pre-paste hook before Ctrl+V.
      return { visible: true, width: 360, height: 64, hideDelayMs: null }
    }
    case 'transcription_failed':
      return { visible: true, width: 400, height: 132, hideDelayMs: null }
    case 'idle': {
      const hasResult = typeof state.resultPreview === 'string' && state.resultPreview.length > 0
      if (hasResult) {
        if (state.clipboardWritten === false) {
          return { visible: true, width: 360, height: 120, hideDelayMs: CLIPBOARD_FAILURE_HIDE_MS }
        }
        if (state.insertion === 'copied') {
          return { visible: true, width: 360, height: 96, hideDelayMs: COPIED_HINT_HIDE_MS }
        }
        // The text was pasted into the target field; keep the overlay hidden so
        // it does not take focus away from where the user is typing.
        return { visible: false, width: 360, height: 96, hideDelayMs: null }
      }
      if (state.message || state.warning) {
        return { visible: true, width: 340, height: 64, hideDelayMs: ERROR_HIDE_MS }
      }
      return { visible: false, width: 320, height: 64, hideDelayMs: null }
    }
  }
}
