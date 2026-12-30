import type { PublicSettings } from './types'

export const APP_NAME = 'VoxPaste'
export const APP_ID = 'vox-paste'
export const DEFAULT_HOTKEY = 'CommandOrControl+Shift+Space'

export const MIN_RECORDING_MS = 300
export const MAX_RECORDING_SECONDS = 300
export const MAX_RECORDING_MS = MAX_RECORDING_SECONDS * 1000
export const MAX_RECORDER_REPORTED_MS = MAX_RECORDING_MS + 1000
export const MAX_AUDIO_BYTES = 24 * 1024 * 1024
/** How long the app waits for the overlay to return a stopped recording. */
export const RECORDER_COMPLETE_TIMEOUT_MS = 15_000

export const MAX_HISTORY_ENTRIES = 100
export const MAX_DICTIONARY_TERMS = 200
export const MAX_TERM_LENGTH = 64
export const MAX_REPLACEMENT_RULES = 200
export const MAX_RULE_FROM_LENGTH = 200
export const MAX_RULE_TO_LENGTH = 200
export const MAX_MODEL_LENGTH = 100
export const MAX_MODELS = 1000
export const MAX_MODEL_ID_LENGTH = 200
export const MAX_HOTKEY_LENGTH = 100
export const MAX_SESSION_ID_LENGTH = 100
export const MAX_MIME_TYPE_LENGTH = 100
export const MAX_COPY_TEXT_LENGTH = 100_000
export const MAX_API_KEY_LENGTH = 4096

export const GROQ_TIMEOUT_MS = 60_000
export const DEEPSEEK_TIMEOUT_MS = 20_000
export const OPENROUTER_TRANSCRIPTION_TIMEOUT_MS = 60_000
export const OPENROUTER_CHAT_TIMEOUT_MS = 30_000
export const MODEL_LIST_TIMEOUT_MS = 15_000
export const DEEPSEEK_MAX_ATTEMPTS = 2
export const DEEPSEEK_RETRY_DELAY_MS = 500
export const MAX_CLEANED_TEXT_MULTIPLIER = 2
export const MAX_CLEANED_TEXT_EXTRA_CHARS = 40

export const DEFAULT_GROQ_MODEL = 'whisper-large-v3-turbo'
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash'
export const DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL = 'openai/whisper-large-v3'
export const DEFAULT_OPENROUTER_CLEANUP_MODEL = 'openai/gpt-4o-mini'

const EMPTY_DICTIONARY_TERMS = Object.freeze([]) as unknown as PublicSettings['dictionaryTerms']
const EMPTY_REPLACEMENT_RULES = Object.freeze([]) as unknown as PublicSettings['replacementRules']
const EMPTY_MODELS = Object.freeze([]) as unknown as PublicSettings['models']

export const DEFAULT_SETTINGS: Readonly<PublicSettings> = Object.freeze({
  hotkey: DEFAULT_HOTKEY,
  activationMode: 'toggle',
  defaultCleanupMode: 'clean',
  language: 'auto',
  transcriptionProvider: 'groq',
  cleanupProvider: 'deepseek',
  groqModel: DEFAULT_GROQ_MODEL,
  deepseekModel: DEFAULT_DEEPSEEK_MODEL,
  openrouterTranscriptionModel: DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL,
  openrouterCleanupModel: DEFAULT_OPENROUTER_CLEANUP_MODEL,
  models: EMPTY_MODELS,
  automaticPaste: true,
  launchAtLogin: false,
  dictionaryTerms: EMPTY_DICTIONARY_TERMS,
  replacementRules: EMPTY_REPLACEMENT_RULES
})

export function createDefaultSettings(): PublicSettings {
  return {
    ...DEFAULT_SETTINGS,
    dictionaryTerms: [],
    replacementRules: [],
    models: []
  }
}
