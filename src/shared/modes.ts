import type { CleanupMode } from './types'

export interface CleanupModeInfo {
  id: CleanupMode
  label: string
  description: string
  callsDeepSeek: boolean
}

export const CLEANUP_MODES: readonly CleanupModeInfo[] = Object.freeze([
  {
    id: 'clean',
    label: 'Clean',
    description: 'Remove filler and false starts, then fix grammar and punctuation.',
    callsDeepSeek: true
  },
  {
    id: 'formal',
    label: 'Formal',
    description: 'Clean the text and use a professional, polite tone.',
    callsDeepSeek: true
  },
  {
    id: 'concise',
    label: 'Concise',
    description: 'Clean and shorten the text without losing facts or requests.',
    callsDeepSeek: true
  },
  {
    id: 'bullets',
    label: 'Bullets',
    description: 'Clean the text and format multiple points as a bullet list.',
    callsDeepSeek: true
  },
  {
    id: 'numbered',
    label: 'Numbered',
    description: 'Clean the text and format multiple points as a numbered list (1., 2., 3.).',
    callsDeepSeek: true
  },
  {
    id: 'verbatim',
    label: 'Verbatim',
    description: 'Use the raw transcript unchanged. No DeepSeek call.',
    callsDeepSeek: false
  }
])

export const CLEANUP_MODE_IDS: readonly CleanupMode[] = Object.freeze(
  CLEANUP_MODES.map((mode) => mode.id)
)

const CLEANUP_MODE_SET: ReadonlySet<string> = new Set(CLEANUP_MODE_IDS)

export function isCleanupMode(value: unknown): value is CleanupMode {
  return typeof value === 'string' && CLEANUP_MODE_SET.has(value)
}

export function getCleanupModeInfo(mode: CleanupMode): CleanupModeInfo {
  const info = CLEANUP_MODES.find((item) => item.id === mode)
  if (!info) {
    throw new Error(`Unknown cleanup mode: ${mode}`)
  }
  return info
}
