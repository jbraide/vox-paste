import {
  MAX_AUDIO_BYTES,
  MAX_DICTIONARY_TERMS,
  MAX_HOTKEY_LENGTH,
  MAX_MODEL_ID_LENGTH,
  MAX_MODEL_LENGTH,
  MAX_MODELS,
  MAX_RECORDER_REPORTED_MS,
  MAX_REPLACEMENT_RULES,
  MAX_RULE_FROM_LENGTH,
  MAX_RULE_TO_LENGTH,
  MAX_SESSION_ID_LENGTH,
  MAX_MIME_TYPE_LENGTH,
  MAX_TERM_LENGTH
} from './defaults'
import { CLEANUP_MODE_IDS, isCleanupMode } from './modes'
import type {
  ActivationMode,
  AIProvider,
  CleanupMode,
  CleanupProvider,
  DictionaryTerm,
  ErrorCode,
  ModelEntry,
  ModelTask,
  PublicSettings,
  TranscriptionProvider,
  RecorderCompletePayload,
  RecorderFailedPayload,
  ReplacementRule,
  SecretProvider,
  SettingsPatch
} from './types'

export interface ValidationIssue {
  field: string
  message: string
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: ValidationIssue[] }

/** ISO 639-1 codes accepted by the default Whisper-family language set. */
const SUPPORTED_LANGUAGE_CODES = [
  'af', 'am', 'ar', 'as', 'az', 'ba', 'be', 'bg', 'bn', 'bo', 'br', 'bs', 'ca', 'cs', 'cy',
  'da', 'de', 'el', 'en', 'es', 'et', 'eu', 'fa', 'fi', 'fo', 'fr', 'gl', 'gu', 'ha', 'haw',
  'he', 'hi', 'hr', 'ht', 'hu', 'hy', 'id', 'is', 'it', 'ja', 'jw', 'ka', 'kk', 'km', 'kn',
  'ko', 'la', 'lb', 'ln', 'lo', 'lt', 'lv', 'mg', 'mi', 'mk', 'ml', 'mn', 'mr', 'ms', 'mt',
  'my', 'ne', 'nl', 'nn', 'no', 'oc', 'pa', 'pl', 'ps', 'pt', 'ro', 'ru', 'sa', 'sd', 'si',
  'sk', 'sl', 'sn', 'so', 'sq', 'sr', 'su', 'sv', 'sw', 'ta', 'te', 'tg', 'th', 'tk', 'tl',
  'tr', 'tt', 'uk', 'ur', 'uz', 'vi', 'yi', 'yo', 'zh'
] as const

export const SUPPORTED_LANGUAGES: readonly string[] = Object.freeze([
  'auto',
  ...SUPPORTED_LANGUAGE_CODES
])

const SUPPORTED_LANGUAGE_SET: ReadonlySet<string> = new Set(SUPPORTED_LANGUAGES)

const SETTING_KEYS = [
  'hotkey',
  'activationMode',
  'defaultCleanupMode',
  'language',
  'transcriptionProvider',
  'cleanupProvider',
  'groqModel',
  'deepseekModel',
  'openrouterTranscriptionModel',
  'openrouterCleanupModel',
  'models',
  'automaticPaste',
  'launchAtLogin',
  'dictionaryTerms',
  'replacementRules'
] as const satisfies readonly (keyof PublicSettings)[]

const SETTING_KEY_SET: ReadonlySet<string> = new Set(SETTING_KEYS)

const MODIFIER_TOKENS: ReadonlySet<string> = new Set([
  'commandorcontrol', 'command', 'cmd', 'control', 'ctrl', 'alt', 'option', 'altgr',
  'shift', 'super', 'meta'
])

const NAMED_KEY_TOKENS: ReadonlySet<string> = new Set([
  'space', 'tab', 'backspace', 'delete', 'insert', 'return', 'enter', 'esc', 'escape',
  'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown', 'plus',
  'num0', 'num1', 'num2', 'num3', 'num4', 'num5', 'num6', 'num7', 'num8', 'num9',
  'numdec', 'numadd', 'numsub', 'nummult', 'numdiv'
])

const SINGLE_CHAR_KEYS: ReadonlySet<string> = new Set(
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789`-=[]\\;',./".split('')
)

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]+$/
const MIME_TYPE_PATTERN =
  /^audio\/[a-z0-9][a-z0-9.+-]*(?:\s*;\s*[a-z0-9-]+=[a-z0-9.+"-]+)*$/i

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail<T>(field: string, message: string): ValidationResult<T> {
  return { ok: false, errors: [{ field, message }] }
}

function isKeyToken(token: string): boolean {
  if (SINGLE_CHAR_KEYS.has(token)) {
    return true
  }
  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(token)) {
    return true
  }
  return NAMED_KEY_TOKENS.has(token.toLowerCase())
}

/**
 * Validate an Electron accelerator string. Modifiers must come first and be
 * unique. The final token must be a single key. Returns the normalized form.
 */
export function normalizeHotkey(value: string): string | null {
  const tokens = value.split('+').map((token) => token.trim())
  if (tokens.length === 0 || tokens.some((token) => token.length === 0)) {
    return null
  }

  const keyToken = tokens[tokens.length - 1]
  if (keyToken === undefined || !isKeyToken(keyToken)) {
    return null
  }

  const modifiers = tokens.slice(0, -1)
  const seenModifiers = new Set<string>()
  for (const modifier of modifiers) {
    const normalized = modifier.toLowerCase()
    if (!MODIFIER_TOKENS.has(normalized) || seenModifiers.has(normalized)) {
      return null
    }
    seenModifiers.add(normalized)
  }

  // A bare letter, digit, or named key would capture normal typing. Only
  // function keys may be used without a modifier.
  if (modifiers.length === 0 && !/^F([1-9]|1[0-9]|2[0-4])$/i.test(keyToken)) {
    return null
  }

  const normalized = [...modifiers, keyToken].join('+')
  return normalized.length <= MAX_HOTKEY_LENGTH ? normalized : null
}

function readModelName(value: unknown, field: string, errors: ValidationIssue[]): string | undefined {
  if (typeof value !== 'string') {
    errors.push({ field, message: 'Model name must be text.' })
    return undefined
  }
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_MODEL_LENGTH || CONTROL_CHAR_PATTERN.test(trimmed)) {
    errors.push({ field, message: `Model name must be 1 to ${MAX_MODEL_LENGTH} characters on one line.` })
    return undefined
  }
  return trimmed
}

const MODEL_PROVIDERS: readonly AIProvider[] = ['groq', 'deepseek', 'openrouter']
const MODEL_TASKS: readonly ModelTask[] = ['transcription', 'cleanup']

function validateModels(input: unknown): ValidationResult<ModelEntry[]> {
  if (!Array.isArray(input)) {
    return fail('models', 'Models must be a list.')
  }
  if (input.length > MAX_MODELS) {
    return fail('models', `Keep at most ${MAX_MODELS} models.`)
  }

  const errors: ValidationIssue[] = []
  const models: ModelEntry[] = []
  const seenIds = new Set<string>()

  input.forEach((raw, index) => {
    const field = `models[${index}]`
    if (!isPlainRecord(raw)) {
      errors.push({ field, message: 'Each model must be an object.' })
      return
    }

    const itemErrors: ValidationIssue[] = []
    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    if (
      id.length === 0 ||
      id.length > MAX_MODEL_ID_LENGTH ||
      CONTROL_CHAR_PATTERN.test(id)
    ) {
      itemErrors.push({
        field: `${field}.id`,
        message: `Model entry ID must be 1 to ${MAX_MODEL_ID_LENGTH} characters on one line.`
      })
    } else if (seenIds.has(id)) {
      itemErrors.push({ field: `${field}.id`, message: 'Model entry IDs must be unique.' })
    }

    const provider = raw.provider
    if (typeof provider !== 'string' || !MODEL_PROVIDERS.includes(provider as AIProvider)) {
      itemErrors.push({ field: `${field}.provider`, message: 'Model provider must be groq, deepseek, or openrouter.' })
    }

    const task = raw.task
    if (typeof task !== 'string' || !MODEL_TASKS.includes(task as ModelTask)) {
      itemErrors.push({ field: `${field}.task`, message: 'Model task must be transcription or cleanup.' })
    }

    let model = ''
    if (typeof raw.model !== 'string') {
      itemErrors.push({ field: `${field}.model`, message: 'Model name must be text.' })
    } else {
      model = raw.model.trim()
      if (
        model.length === 0 ||
        model.length > MAX_MODEL_LENGTH ||
        CONTROL_CHAR_PATTERN.test(model)
      ) {
        itemErrors.push({
          field: `${field}.model`,
          message: `Model name must be 1 to ${MAX_MODEL_LENGTH} characters on one line.`
        })
      }
    }

    if (typeof raw.enabled !== 'boolean') {
      itemErrors.push({ field: `${field}.enabled`, message: 'Model switch must be true or false.' })
    }

    if (itemErrors.length > 0) {
      errors.push(...itemErrors)
      return
    }

    seenIds.add(id)
    models.push({
      id,
      provider: provider as AIProvider,
      task: task as ModelTask,
      model,
      enabled: raw.enabled as boolean
    })
  })

  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: models }
}

export function validateDictionaryTerms(input: unknown): ValidationResult<DictionaryTerm[]> {
  if (!Array.isArray(input)) {
    return fail('dictionaryTerms', 'Dictionary terms must be a list.')
  }
  if (input.length > MAX_DICTIONARY_TERMS) {
    return fail('dictionaryTerms', `Keep at most ${MAX_DICTIONARY_TERMS} dictionary terms.`)
  }

  const errors: ValidationIssue[] = []
  const terms: DictionaryTerm[] = []
  const seenIds = new Set<string>()
  const seenValues = new Set<string>()

  input.forEach((raw, index) => {
    const field = `dictionaryTerms[${index}]`
    const itemErrors: ValidationIssue[] = []

    if (!isPlainRecord(raw)) {
      errors.push({ field, message: 'Each dictionary term must be an object.' })
      return
    }

    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    if (id.length === 0 || id.length > 100) {
      itemErrors.push({ field: `${field}.id`, message: 'Dictionary term ID must be 1 to 100 characters.' })
    } else if (seenIds.has(id)) {
      itemErrors.push({ field: `${field}.id`, message: 'Dictionary term IDs must be unique.' })
    }

    let value = ''
    if (typeof raw.value !== 'string') {
      itemErrors.push({ field: `${field}.value`, message: 'Dictionary term must be text.' })
    } else {
      value = raw.value.trim()
      if (value.length === 0 || value.length > MAX_TERM_LENGTH) {
        itemErrors.push({
          field: `${field}.value`,
          message: `Each dictionary term must be 1 to ${MAX_TERM_LENGTH} characters.`
        })
      } else if (CONTROL_CHAR_PATTERN.test(value)) {
        itemErrors.push({ field: `${field}.value`, message: 'Dictionary term must be on one line.' })
      } else if (seenValues.has(value.toLowerCase())) {
        itemErrors.push({ field: `${field}.value`, message: 'Dictionary terms must be unique.' })
      }
    }

    if (itemErrors.length > 0) {
      errors.push(...itemErrors)
      return
    }

    seenIds.add(id)
    seenValues.add(value.toLowerCase())
    terms.push({ id, value })
  })

  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: terms }
}

export function validateReplacementRules(input: unknown): ValidationResult<ReplacementRule[]> {
  if (!Array.isArray(input)) {
    return fail('replacementRules', 'Replacement rules must be a list.')
  }
  if (input.length > MAX_REPLACEMENT_RULES) {
    return fail('replacementRules', `Keep at most ${MAX_REPLACEMENT_RULES} replacement rules.`)
  }

  const errors: ValidationIssue[] = []
  const rules: ReplacementRule[] = []
  const seenIds = new Set<string>()

  input.forEach((raw, index) => {
    const field = `replacementRules[${index}]`
    const itemErrors: ValidationIssue[] = []

    if (!isPlainRecord(raw)) {
      errors.push({ field, message: 'Each replacement rule must be an object.' })
      return
    }

    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    if (id.length === 0 || id.length > 100) {
      itemErrors.push({ field: `${field}.id`, message: 'Replacement rule ID must be 1 to 100 characters.' })
    } else if (seenIds.has(id)) {
      itemErrors.push({ field: `${field}.id`, message: 'Replacement rule IDs must be unique.' })
    }

    let from = ''
    if (typeof raw.from !== 'string') {
      itemErrors.push({ field: `${field}.from`, message: 'Replacement target must be text.' })
    } else {
      from = raw.from.trim()
      if (from.length === 0 || from.length > MAX_RULE_FROM_LENGTH || CONTROL_CHAR_PATTERN.test(from)) {
        itemErrors.push({
          field: `${field}.from`,
          message: `Replacement target must be 1 to ${MAX_RULE_FROM_LENGTH} characters on one line.`
        })
      }
    }

    let to = ''
    if (typeof raw.to !== 'string') {
      itemErrors.push({ field: `${field}.to`, message: 'Replacement value must be text.' })
    } else {
      to = raw.to
      if (to.length > MAX_RULE_TO_LENGTH || CONTROL_CHAR_PATTERN.test(to)) {
        itemErrors.push({
          field: `${field}.to`,
          message: `Replacement value must be 0 to ${MAX_RULE_TO_LENGTH} characters on one line.`
        })
      }
    }

    if (itemErrors.length > 0) {
      errors.push(...itemErrors)
      return
    }

    seenIds.add(id)
    rules.push({ id, from, to })
  })

  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: rules }
}

function validateSettingsObject(
  input: Record<string, unknown>,
  requireAll: boolean,
  errorField: string
): ValidationResult<Partial<PublicSettings>> {
  const errors: ValidationIssue[] = []

  for (const key of Object.keys(input)) {
    if (!SETTING_KEY_SET.has(key)) {
      errors.push({ field: key, message: 'Unknown setting.' })
    }
  }
  if (requireAll) {
    for (const key of SETTING_KEYS) {
      if (!(key in input)) {
        errors.push({ field: key, message: 'This setting is required.' })
      }
    }
  }

  const normalized: Partial<PublicSettings> = {}

  if ('hotkey' in input) {
    const raw = input.hotkey
    if (typeof raw !== 'string') {
      errors.push({ field: 'hotkey', message: 'Shortcut must be text.' })
    } else {
      const hotkey = normalizeHotkey(raw)
      if (hotkey === null) {
        errors.push({
          field: 'hotkey',
          message:
            'Shortcut must list modifiers first and end with one key, and needs at least one modifier unless the key is a function key, for example Ctrl+Shift+Space or F8.'
        })
      } else {
        normalized.hotkey = hotkey
      }
    }
  }

  if ('activationMode' in input) {
    const value = input.activationMode
    if (value === 'toggle' || value === 'hold') {
      normalized.activationMode = value satisfies ActivationMode
    } else {
      errors.push({ field: 'activationMode', message: 'Input mode must be toggle or hold.' })
    }
  }

  if ('defaultCleanupMode' in input) {
    const value = input.defaultCleanupMode
    if (isCleanupMode(value)) {
      normalized.defaultCleanupMode = value satisfies CleanupMode
    } else {
      errors.push({
        field: 'defaultCleanupMode',
        message: `Cleanup mode must be one of: ${CLEANUP_MODE_IDS.join(', ')}.`
      })
    }
  }

  if ('language' in input) {
    const value = input.language
    if (typeof value === 'string' && SUPPORTED_LANGUAGE_SET.has(value)) {
      normalized.language = value
    } else {
      errors.push({ field: 'language', message: 'Language must be auto or a supported language code.' })
    }
  }

  if ('transcriptionProvider' in input) {
    const value = input.transcriptionProvider
    if (value === 'groq' || value === 'openrouter') {
      normalized.transcriptionProvider = value satisfies TranscriptionProvider
    } else {
      errors.push({ field: 'transcriptionProvider', message: 'Transcription provider must be groq or openrouter.' })
    }
  }

  if ('cleanupProvider' in input) {
    const value = input.cleanupProvider
    if (value === 'deepseek' || value === 'openrouter') {
      normalized.cleanupProvider = value satisfies CleanupProvider
    } else {
      errors.push({ field: 'cleanupProvider', message: 'Cleanup provider must be deepseek or openrouter.' })
    }
  }

  if ('groqModel' in input) {
    const model = readModelName(input.groqModel, 'groqModel', errors)
    if (model !== undefined) {
      normalized.groqModel = model
    }
  }

  if ('deepseekModel' in input) {
    const model = readModelName(input.deepseekModel, 'deepseekModel', errors)
    if (model !== undefined) {
      normalized.deepseekModel = model
    }
  }

  if ('openrouterTranscriptionModel' in input) {
    const model = readModelName(
      input.openrouterTranscriptionModel,
      'openrouterTranscriptionModel',
      errors
    )
    if (model !== undefined) {
      normalized.openrouterTranscriptionModel = model
    }
  }

  if ('openrouterCleanupModel' in input) {
    const model = readModelName(input.openrouterCleanupModel, 'openrouterCleanupModel', errors)
    if (model !== undefined) {
      normalized.openrouterCleanupModel = model
    }
  }

  if ('models' in input) {
    const result = validateModels(input.models)
    if (result.ok) {
      normalized.models = result.value
    } else {
      errors.push(...result.errors)
    }
  }

  if ('automaticPaste' in input) {
    const value = input.automaticPaste
    if (typeof value === 'boolean') {
      normalized.automaticPaste = value
    } else {
      errors.push({ field: 'automaticPaste', message: 'Automatic paste must be true or false.' })
    }
  }

  if ('launchAtLogin' in input) {
    const value = input.launchAtLogin
    if (typeof value === 'boolean') {
      normalized.launchAtLogin = value
    } else {
      errors.push({ field: 'launchAtLogin', message: 'Start on login must be true or false.' })
    }
  }

  if ('dictionaryTerms' in input) {
    const result = validateDictionaryTerms(input.dictionaryTerms)
    if (result.ok) {
      normalized.dictionaryTerms = result.value
    } else {
      errors.push(...result.errors)
    }
  }

  if ('replacementRules' in input) {
    const result = validateReplacementRules(input.replacementRules)
    if (result.ok) {
      normalized.replacementRules = result.value
    } else {
      errors.push(...result.errors)
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }

  if (requireAll && !SETTING_KEYS.every((key) => key in normalized)) {
    return fail(errorField, 'Settings are incomplete.')
  }

  return { ok: true, value: normalized }
}

export function validateSettings(input: unknown): ValidationResult<PublicSettings> {
  if (!isPlainRecord(input)) {
    return fail('settings', 'Settings must be an object.')
  }
  const result = validateSettingsObject(input, true, 'settings')
  if (!result.ok) {
    return result
  }
  return { ok: true, value: result.value as PublicSettings }
}

export function validateSettingsPatch(input: unknown): ValidationResult<SettingsPatch> {
  if (!isPlainRecord(input)) {
    return fail('settings', 'Settings changes must be an object.')
  }
  return validateSettingsObject(input, false, 'settings')
}

export function isSecretProvider(value: unknown): value is SecretProvider {
  return value === 'groq' || value === 'deepseek' || value === 'openrouter'
}

export function isAIProvider(value: unknown): value is AIProvider {
  return isSecretProvider(value)
}

const RECORDER_FAILED_CODES: ReadonlySet<ErrorCode> = new Set([
  'MIC_UNAVAILABLE',
  'MIC_DENIED',
  'CAPTURE_FAILED',
  'NO_AUDIO',
  'AUDIO_TOO_LARGE'
])

export function validateRecorderFailedPayload(
  payload: unknown
): ValidationResult<RecorderFailedPayload> {
  if (!isPlainRecord(payload)) {
    return fail('payload', 'Recorder failure payload must be an object.')
  }

  const errors: ValidationIssue[] = []

  const rawSessionId = payload.sessionId
  if (
    typeof rawSessionId !== 'string' ||
    rawSessionId.length === 0 ||
    rawSessionId.length > MAX_SESSION_ID_LENGTH ||
    !SESSION_ID_PATTERN.test(rawSessionId)
  ) {
    errors.push({ field: 'sessionId', message: 'Session ID is missing or has an invalid format.' })
  }

  const rawCode = payload.code
  if (typeof rawCode !== 'string' || !RECORDER_FAILED_CODES.has(rawCode as ErrorCode)) {
    errors.push({ field: 'code', message: 'Recorder failure code is invalid.' })
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    value: {
      sessionId: rawSessionId as string,
      code: rawCode as RecorderFailedPayload['code']
    }
  }
}

export function validateRecorderCompletePayload(
  payload: unknown
): ValidationResult<RecorderCompletePayload> {
  if (!isPlainRecord(payload)) {
    return fail('payload', 'Recorder payload must be an object.')
  }

  const errors: ValidationIssue[] = []

  let sessionId: string | null = null
  const rawSessionId = payload.sessionId
  if (
    typeof rawSessionId === 'string' &&
    rawSessionId.length > 0 &&
    rawSessionId.length <= MAX_SESSION_ID_LENGTH &&
    SESSION_ID_PATTERN.test(rawSessionId)
  ) {
    sessionId = rawSessionId
  } else {
    errors.push({ field: 'sessionId', message: 'Session ID is missing or has an invalid format.' })
  }

  let mimeType: string | null = null
  const rawMimeType = payload.mimeType
  if (
    typeof rawMimeType === 'string' &&
    rawMimeType.length <= MAX_MIME_TYPE_LENGTH &&
    MIME_TYPE_PATTERN.test(rawMimeType)
  ) {
    mimeType = rawMimeType
  } else {
    errors.push({ field: 'mimeType', message: 'Audio type is missing or not supported.' })
  }

  let durationMs: number | null = null
  const rawDuration = payload.durationMs
  if (
    typeof rawDuration === 'number' &&
    Number.isInteger(rawDuration) &&
    rawDuration >= 0 &&
    rawDuration <= MAX_RECORDER_REPORTED_MS
  ) {
    durationMs = rawDuration
  } else {
    errors.push({ field: 'durationMs', message: 'Recording duration is invalid.' })
  }

  let bytes: Uint8Array | null = null
  const rawBytes = payload.bytes
  if (!(rawBytes instanceof Uint8Array)) {
    errors.push({ field: 'bytes', message: 'Audio data must be a byte array.' })
  } else if (rawBytes.byteLength === 0) {
    errors.push({ field: 'bytes', message: 'No audio was captured.' })
  } else if (rawBytes.byteLength > MAX_AUDIO_BYTES) {
    errors.push({ field: 'bytes', message: 'Audio is larger than the 24 MiB upload limit.' })
  } else {
    bytes = rawBytes
  }

  if (
    errors.length > 0 ||
    sessionId === null ||
    mimeType === null ||
    durationMs === null ||
    bytes === null
  ) {
    return { ok: false, errors }
  }

  return { ok: true, value: { sessionId, bytes, mimeType, durationMs } }
}
