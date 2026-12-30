export type Result<T> = { ok: true; value: T } | { ok: false; error: AppError }

export type ErrorCode =
  | 'GROQ_KEY_MISSING'
  | 'GROQ_AUTH'
  | 'GROQ_RATE_LIMIT'
  | 'GROQ_SERVER'
  | 'GROQ_TIMEOUT'
  | 'GROQ_EMPTY'
  | 'GROQ_BAD_RESPONSE'
  | 'GROQ_NETWORK'
  | 'GROQ_UNKNOWN'
  | 'DEEPSEEK_KEY_MISSING'
  | 'DEEPSEEK_AUTH'
  | 'DEEPSEEK_RATE_LIMIT'
  | 'DEEPSEEK_SERVER'
  | 'DEEPSEEK_TIMEOUT'
  | 'DEEPSEEK_BAD_RESPONSE'
  | 'DEEPSEEK_NETWORK'
  | 'DEEPSEEK_UNKNOWN'
  | 'OPENROUTER_KEY_MISSING'
  | 'OPENROUTER_AUTH'
  | 'OPENROUTER_RATE_LIMIT'
  | 'OPENROUTER_SERVER'
  | 'OPENROUTER_TIMEOUT'
  | 'OPENROUTER_EMPTY'
  | 'OPENROUTER_BAD_RESPONSE'
  | 'OPENROUTER_NETWORK'
  | 'OPENROUTER_UNKNOWN'
  | 'MIC_UNAVAILABLE'
  | 'MIC_DENIED'
  | 'CAPTURE_FAILED'
  | 'NO_AUDIO'
  | 'TOO_SHORT'
  | 'AUDIO_TOO_LARGE'
  | 'RECORDING_MISSING'
  | 'CLIPBOARD_FAILED'
  | 'PASTE_FAILED'
  | 'HISTORY_NOT_FOUND'
  | 'HISTORY_WRITE_FAILED'
  | 'SETTINGS_INVALID'
  | 'SETTINGS_SAVE_FAILED'
  | 'SECRET_STORAGE_FAILED'
  | 'HOTKEY_INVALID'
  | 'SHORTCUT_UNAVAILABLE'
  | 'AUTOSTART_FAILED'
  | 'IPC_INVALID'
  | 'STORE_CORRUPT'
  | 'UNKNOWN'

export interface AppError {
  /** Stable code such as GROQ_AUTH, DEEPSEEK_TIMEOUT, or MIC_DENIED. */
  code: ErrorCode
  /** Safe text for the user. Never includes an API key or transcript. */
  message: string
  retryable: boolean
}

export type CleanupMode = 'clean' | 'formal' | 'concise' | 'bullets' | 'numbered' | 'verbatim'
export type ActivationMode = 'toggle' | 'hold'
export type CleanupStatus = 'applied' | 'skipped' | 'fallback'
export type InsertionOutcome = 'pasted' | 'copied'
export type SecretProvider = 'groq' | 'deepseek' | 'openrouter'
export type AIProvider = SecretProvider
export type TranscriptionProvider = 'groq' | 'openrouter'
export type CleanupProvider = 'deepseek' | 'openrouter'
export type ModelTask = 'transcription' | 'cleanup'
export type DashboardView = 'setup' | 'dictation' | 'history' | 'settings'
export type SecretStorageMode = 'encrypted' | 'memory-only'

export type DictationPhase =
  | 'idle'
  | 'recording'
  | 'transcribing'
  | 'cleaning'
  | 'inserting'
  | 'transcription_failed'

export type DictationCommand = 'start' | 'stop' | 'retry' | 'discard'

export interface DictionaryTerm {
  id: string
  value: string
}

export interface ReplacementRule {
  id: string
  from: string
  to: string
}

/** A model the user pulled from a provider. `enabled` switches it on for use. */
export interface ModelEntry {
  id: string
  provider: AIProvider
  task: ModelTask
  model: string
  enabled: boolean
}

/** One model returned by a provider model list. */
export interface ModelCatalogItem {
  provider: AIProvider
  task: ModelTask
  model: string
  name: string
}

export interface PublicSettings {
  hotkey: string
  activationMode: ActivationMode
  defaultCleanupMode: CleanupMode
  /** 'auto' or a supported spoken-language code. */
  language: string
  transcriptionProvider: TranscriptionProvider
  cleanupProvider: CleanupProvider
  groqModel: string
  deepseekModel: string
  openrouterTranscriptionModel: string
  openrouterCleanupModel: string
  /** Pulled models with a per-model on/off switch. */
  models: ModelEntry[]
  automaticPaste: boolean
  launchAtLogin: boolean
  dictionaryTerms: DictionaryTerm[]
  replacementRules: ReplacementRule[]
}

export type SettingsPatch = Partial<PublicSettings>

export interface HistoryEntry {
  id: string
  /** ISO 8601 UTC timestamp. */
  createdAt: string
  durationMs: number
  rawTranscript: string
  finalText: string
  requestedMode: CleanupMode
  cleanupStatus: CleanupStatus
  warning?: string
  insertion: InsertionOutcome
}

export interface SecretStatus {
  groqConfigured: boolean
  deepseekConfigured: boolean
  openrouterConfigured: boolean
  storage: SecretStorageMode
}

export interface Capabilities {
  hotkeyRegistered: boolean
  hotkeyDetail: string
  holdToTalkAvailable: boolean
  pasteBackend: string
  automaticPasteAvailable: boolean
}

export interface Bootstrap {
  settings: PublicSettings
  secrets: SecretStatus
  capabilities: Capabilities
  appVersion: string
  modes: CleanupMode[]
  autostartState: boolean
  /** Safe, user-facing recovery notices from startup. */
  notices: string[]
}

export interface SettingsUpdateResult {
  settings: PublicSettings
  capabilities: Capabilities
}

export interface DictationState {
  phase: DictationPhase
  sessionId?: string
  elapsedMs?: number
  mode?: CleanupMode
  message?: string
  warning?: string
  resultPreview?: string
  /** Set on the idle result state after insertion. */
  insertion?: InsertionOutcome
  /** False when clipboard writing failed; the overlay offers a copy action. */
  clipboardWritten?: boolean
  pending?: {
    durationMs: number
    error: AppError
  }
}

export interface RecorderCompletePayload {
  sessionId: string
  bytes: Uint8Array
  mimeType: string
  durationMs: number
}

export interface RecorderFailedPayload {
  sessionId: string
  code: ErrorCode
}
