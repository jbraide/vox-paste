import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ErrorCode, SecretProvider } from '../../shared/types'

export const LOG_MAX_BYTES = 1024 * 1024
export const LOG_FILE_NAME = 'app.log'
export const LOG_BACKUP_FILE_NAME = 'app.log.1'

export const FLOW_LOG_EVENTS = [
  'app_started',
  'app_quit',
  'window_load_failed',
  'settings_updated',
  'secret_stored',
  'secret_cleared',
  'dictation_started',
  'dictation_stopped',
  'groq_request',
  'groq_success',
  'groq_failure',
  'deepseek_request',
  'deepseek_success',
  'deepseek_failure',
  'transcription_request',
  'transcription_success',
  'transcription_failure',
  'cleanup_request',
  'cleanup_success',
  'cleanup_failure',
  'models_listed',
  'cleanup_fallback',
  'insertion_result',
  'paste_backend',
  'history_updated',
  'history_write_failed',
  'recording_discarded',
  'storage_recovered',
  'ipc_rejected',
  'shortcut_registration',
  'shortcut_triggered',
  'autostart_changed',
  'tray_failed',
  'unknown_event'
] as const

export type FlowLogEvent = (typeof FLOW_LOG_EVENTS)[number]
export type LogLevel = 'info' | 'warn' | 'error'

/**
 * The only metadata fields a log line may contain. Anything else passed at
 * runtime is dropped. Never add fields for prompts, text, audio, or headers.
 */
export interface LogFields {
  provider?: SecretProvider
  model?: string
  durationMs?: number
  errorCode?: ErrorCode
  outcome?: string
  attempt?: number
}

export interface FlowLogger {
  readonly logDir: string
  info(event: FlowLogEvent, fields?: LogFields): void
  warn(event: FlowLogEvent, fields?: LogFields): void
  error(event: FlowLogEvent, fields?: LogFields): void
}

export interface LoggerOptions {
  logDir: string
  maxBytes?: number
  now?: () => Date
}

const ALLOWED_EVENTS: ReadonlySet<string> = new Set(FLOW_LOG_EVENTS)
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/
const OUTCOME_PATTERN = /^[a-z][a-z0-9_]{0,31}$/
const MAX_LOGGED_MODEL_LENGTH = 100
const MAX_LOGGED_DURATION_MS = 86_400_000

function sanitizeEvent(event: unknown): FlowLogEvent {
  return typeof event === 'string' && ALLOWED_EVENTS.has(event)
    ? (event as FlowLogEvent)
    : 'unknown_event'
}

function sanitizeFields(fields: unknown): Record<string, string | number> {
  const safe: Record<string, string | number> = {}
  if (typeof fields !== 'object' || fields === null) {
    return safe
  }

  // Explicit allowlist. Never spread the input object.
  const input = fields as Record<string, unknown>

  if (
    input.provider === 'groq' ||
    input.provider === 'deepseek' ||
    input.provider === 'openrouter'
  ) {
    safe.provider = input.provider
  }

  if (typeof input.model === 'string') {
    const model = input.model.trim()
    if (model.length > 0 && model.length <= MAX_LOGGED_MODEL_LENGTH) {
      safe.model = model
    }
  }

  if (
    typeof input.durationMs === 'number' &&
    Number.isFinite(input.durationMs) &&
    input.durationMs >= 0 &&
    input.durationMs <= MAX_LOGGED_DURATION_MS
  ) {
    safe.durationMs = Math.round(input.durationMs)
  }

  if (typeof input.errorCode === 'string' && ERROR_CODE_PATTERN.test(input.errorCode)) {
    safe.errorCode = input.errorCode
  }

  if (typeof input.outcome === 'string' && OUTCOME_PATTERN.test(input.outcome)) {
    safe.outcome = input.outcome
  }

  if (
    typeof input.attempt === 'number' &&
    Number.isInteger(input.attempt) &&
    input.attempt >= 1 &&
    input.attempt <= 10
  ) {
    safe.attempt = input.attempt
  }

  return safe
}

export function createLogger(options: LoggerOptions): FlowLogger {
  const maxBytes = options.maxBytes ?? LOG_MAX_BYTES
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new Error('Logger maxBytes must be a positive integer.')
  }

  const now = options.now ?? ((): Date => new Date())
  const logPath = join(options.logDir, LOG_FILE_NAME)
  const backupPath = join(options.logDir, LOG_BACKUP_FILE_NAME)

  function write(level: LogLevel, event: FlowLogEvent, fields?: LogFields): void {
    try {
      const record: Record<string, string | number> = {
        ts: now().toISOString(),
        level,
        event: sanitizeEvent(event),
        ...sanitizeFields(fields)
      }
      const line = `${JSON.stringify(record)}\n`
      const lineBytes = Buffer.byteLength(line, 'utf8')

      mkdirSync(options.logDir, { recursive: true })

      let currentSize = 0
      try {
        currentSize = statSync(logPath).size
      } catch {
        currentSize = 0
      }

      if (currentSize > 0 && currentSize + lineBytes > maxBytes) {
        rmSync(backupPath, { force: true })
        renameSync(logPath, backupPath)
      }

      appendFileSync(logPath, line, { encoding: 'utf8' })
    } catch {
      // Logging must never break dictation or shutdown.
    }
  }

  return {
    logDir: options.logDir,
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields)
  }
}
