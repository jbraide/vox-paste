import { getCleanupModeInfo } from '../../shared/modes'
import type {
  AIProvider,
  CleanupMode,
  DictationPhase,
  InsertionOutcome
} from '../../shared/types'

export const DASHBOARD_VIEWS = [
  { id: 'setup', label: 'Setup' },
  { id: 'dictation', label: 'Dictation' },
  { id: 'history', label: 'History' },
  { id: 'settings', label: 'Settings' }
] as const

export function modeLabel(mode: CleanupMode): string {
  return getCleanupModeInfo(mode).label
}

export function modeDescription(mode: CleanupMode): string {
  return getCleanupModeInfo(mode).description
}

export function providerLabel(provider: AIProvider): string {
  if (provider === 'groq') return 'Groq'
  if (provider === 'deepseek') return 'DeepSeek'
  return 'OpenRouter'
}

export const PHASE_LABELS: Record<DictationPhase, string> = {
  idle: 'Idle',
  recording: 'Recording',
  transcribing: 'Transcribing...',
  cleaning: 'Cleaning up...',
  inserting: 'Inserting...',
  transcription_failed: 'Transcription failed'
}

export const INSERTION_LABELS: Record<InsertionOutcome, string> = {
  pasted: 'Pasted',
  copied: 'Copied'
}

export function formatDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    return iso
  }
  return date.toLocaleString()
}

let idCounter = 0
export function makeId(prefix: string): string {
  idCounter += 1
  const random =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${idCounter}`
  return `${prefix}-${random}`
}
