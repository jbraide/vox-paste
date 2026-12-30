import { randomUUID } from 'node:crypto'
import {
  MAX_AUDIO_BYTES,
  MAX_RECORDING_MS,
  MAX_RECORDER_REPORTED_MS,
  MIN_RECORDING_MS,
  RECORDER_COMPLETE_TIMEOUT_MS
} from '../../shared/defaults'
import { isCleanupMode } from '../../shared/modes'
import type {
  AppError,
  CleanupMode,
  DictationCommand,
  DictationState,
  ErrorCode,
  HistoryEntry,
  PublicSettings,
  RecorderCompletePayload,
  RecorderFailedPayload,
  Result
} from '../../shared/types'
import {
  validateRecorderCompletePayload,
  validateRecorderFailedPayload
} from '../../shared/validation'
import type { FlowLogger } from '../logging/logger'
import { FAILED_CLEANUP_WARNING, type CleanupService, type CleanupResult } from './cleanup-service'
import type { GroqClient } from '../providers/groq-client'
import type { OpenRouterClient } from '../providers/openrouter-client'
import type { TranscriptionRequest } from '../providers/types'
import type { HistoryStore } from '../storage/history-store'
import type { SecretStore } from '../storage/secret-store'
import type { SettingsStore } from '../storage/settings-store'
import type { RecordingStore } from '../storage/recording-store'
import type { TextInserter, TextInsertResult } from '../insertion'

export interface DictationControllerOptions {
  settingsStore: Pick<SettingsStore, 'get'>
  secretStore: Pick<SecretStore, 'get'>
  groq: Pick<GroqClient, 'transcribe'>
  openrouter?: Pick<OpenRouterClient, 'transcribe'>
  cleanup: Pick<CleanupService, 'clean'>
  inserter: Pick<TextInserter, 'insert'>
  recordings: Pick<RecordingStore, 'save' | 'read' | 'delete'>
  history: Pick<HistoryStore, 'add' | 'get' | 'update'>
  logger?: FlowLogger
  onState?: (state: DictationState) => void
  onNeedsSetup?: () => void
  now?: () => Date
  createId?: () => string
}

interface PendingFailure {
  sessionId: string
  durationMs: number
  error: AppError
  settings: PublicSettings
  mode: CleanupMode
}

interface PipelineRequest {
  sessionId: string
  bytes: Uint8Array
  mimeType: string
  durationMs: number
  settings: PublicSettings
  mode: CleanupMode
  transcriptionApiKey: string
}

type RecorderFailedCode =
  | 'MIC_UNAVAILABLE'
  | 'MIC_DENIED'
  | 'CAPTURE_FAILED'
  | 'NO_AUDIO'
  | 'AUDIO_TOO_LARGE'

const RECORDER_FAILURE_MESSAGES: Record<RecorderFailedCode, string> = {
  MIC_UNAVAILABLE: 'No microphone was found. Connect a microphone and try again.',
  MIC_DENIED: 'Microphone permission was denied. Allow microphone access and try again.',
  CAPTURE_FAILED: 'Audio capture failed. Try again.',
  NO_AUDIO: 'No audio was captured. Try again.',
  AUDIO_TOO_LARGE: 'Audio is larger than the 24 MiB limit.'
}

function errorResult<T>(code: ErrorCode, message: string, retryable = false): Result<T> {
  return { ok: false, error: { code, message, retryable } }
}

function cloneState(state: DictationState): DictationState {
  if (!state.pending) {
    return { ...state }
  }
  return { ...state, pending: { durationMs: state.pending.durationMs, error: { ...state.pending.error } } }
}

function combineWarnings(...warnings: Array<string | undefined>): string | undefined {
  const cleaned = warnings
    .map((warning) => warning?.trim() ?? '')
    .filter((warning) => warning.length > 0)
  if (cleaned.length === 0) {
    return undefined
  }
  return cleaned.join(' ').slice(0, 1000)
}

/**
 * Owns one dictation session at a time. All provider calls happen in the
 * background after the overlay returns audio, and every async step checks the
 * active session ID before changing state, history, or the clipboard.
 */
export class DictationController {
  private readonly settingsStore: DictationControllerOptions['settingsStore']
  private readonly secretStore: DictationControllerOptions['secretStore']
  private readonly groq: DictationControllerOptions['groq']
  private readonly openrouter: DictationControllerOptions['openrouter']
  private readonly cleanup: DictationControllerOptions['cleanup']
  private readonly inserter: DictationControllerOptions['inserter']
  private readonly recordings: DictationControllerOptions['recordings']
  private readonly history: DictationControllerOptions['history']
  private readonly logger?: FlowLogger
  private readonly onState?: (state: DictationState) => void
  private readonly onNeedsSetup?: () => void
  private readonly now: () => Date
  private readonly createId: () => string

  private state: DictationState = { phase: 'idle' }
  private activeSessionId: string | null = null
  private activeSettings: PublicSettings | null = null
  private activeMode: CleanupMode | null = null
  private activeTranscriptionKey: string | null = null
  private pending: PendingFailure | null = null
  /** Session whose audio payload was already accepted from the overlay. */
  private audioAcceptedSessionId: string | null = null
  private autoStopTimer: ReturnType<typeof setTimeout> | null = null
  private completionTimer: ReturnType<typeof setTimeout> | null = null
  private cancelledSessions = new Set<string>()
  private shuttingDown = false

  constructor(options: DictationControllerOptions) {
    this.settingsStore = options.settingsStore
    this.secretStore = options.secretStore
    this.groq = options.groq
    this.openrouter = options.openrouter
    this.cleanup = options.cleanup
    this.inserter = options.inserter
    this.recordings = options.recordings
    this.history = options.history
    this.logger = options.logger
    this.onState = options.onState
    this.onNeedsSetup = options.onNeedsSetup
    this.now = options.now ?? ((): Date => new Date())
    this.createId = options.createId ?? ((): string => randomUUID().replace(/-/g, ''))
  }

  getState(): DictationState {
    return cloneState(this.state)
  }

  command(action: DictationCommand): Promise<Result<DictationState>> {
    switch (action) {
      case 'start':
        return this.start()
      case 'stop':
        return Promise.resolve(this.stop())
      case 'retry':
        return this.retry()
      case 'discard':
        return this.discard()
      default:
        return Promise.resolve(errorResult('IPC_INVALID', 'Unknown dictation command.'))
    }
  }

  /** Shortcut event handler: idle starts, recording stops, everything else is ignored. */
  toggle(): Promise<Result<DictationState>> {
    if (this.state.phase === 'recording') {
      return Promise.resolve(this.stop())
    }
    if (this.state.phase === 'idle') {
      return this.start()
    }
    return Promise.resolve({ ok: true, value: this.getState() })
  }

  start(): Promise<Result<DictationState>> {
    if (this.shuttingDown || this.state.phase !== 'idle') {
      return Promise.resolve({ ok: true, value: this.getState() })
    }

    const settings = this.settingsStore.get()
    const transcriptionProvider = settings.transcriptionProvider
    const transcriptionKey = this.secretStore.get(transcriptionProvider)?.trim() ?? ''
    if (transcriptionKey.length === 0) {
      const providerName = transcriptionProvider === 'openrouter' ? 'OpenRouter' : 'Groq'
      const article = transcriptionProvider === 'openrouter' ? 'an' : 'a'
      this.publish({
        phase: 'idle',
        message: `Add ${article} ${providerName} API key in Setup before dictating.`
      })
      try {
        this.onNeedsSetup?.()
      } catch {
        // Opening setup must not break the start check.
      }
      return Promise.resolve({ ok: true, value: this.getState() })
    }

    const sessionId = this.createId()
    this.clearCompletionWatchdog()
    this.activeSessionId = sessionId
    this.activeSettings = settings
    this.activeMode = settings.defaultCleanupMode
    this.activeTranscriptionKey = transcriptionKey
    this.audioAcceptedSessionId = null
    this.cancelledSessions.delete(sessionId)

    this.publish({
      phase: 'recording',
      sessionId,
      mode: settings.defaultCleanupMode,
      elapsedMs: 0
    })
    this.armAutoStop(sessionId)
    this.logger?.info('dictation_started')
    return Promise.resolve({ ok: true, value: this.getState() })
  }

  stop(): Result<DictationState> {
    if (this.state.phase !== 'recording' || this.activeSessionId === null) {
      return { ok: true, value: this.getState() }
    }

    this.clearAutoStopTimer()
    this.logger?.info('dictation_stopped')
    this.publish({
      ...this.state,
      phase: 'transcribing',
      message: 'Transcribing...'
    })
    this.armCompletionWatchdog(this.activeSessionId)
    return { ok: true, value: this.getState() }
  }

  async handleRecorderComplete(payload: RecorderCompletePayload): Promise<Result<void>> {
    const sessionId = this.activeSessionId
    if (
      sessionId === null ||
      payload.sessionId !== sessionId ||
      (this.state.phase !== 'transcribing' && this.state.phase !== 'recording')
    ) {
      return { ok: true, value: undefined }
    }

    // If the recorder ended on its own without a stop command, treat it as stop.
    if (this.state.phase === 'recording') {
      this.clearAutoStopTimer()
      this.logger?.info('dictation_stopped')
      this.publish({ ...this.state, phase: 'transcribing', message: 'Transcribing...' })
    }

    this.clearAutoStopTimer()
    this.clearCompletionWatchdog()
    const validated = validateRecorderCompletePayload(payload)
    if (!validated.ok) {
      const isTooLarge = payload.bytes instanceof Uint8Array && payload.bytes.byteLength > MAX_AUDIO_BYTES
      const code: ErrorCode = isTooLarge ? 'AUDIO_TOO_LARGE' : 'CAPTURE_FAILED'
      const message = isTooLarge
        ? 'Audio is larger than the 24 MiB upload limit.'
        : 'The recording data was invalid. Try again.'
      this.abandonActive(sessionId, message)
      this.logger?.warn('recording_discarded', { errorCode: code, outcome: 'invalid' })
      return errorResult(code, message)
    }

    // From here on the overlay has delivered this session's audio, so a late
    // recorder failure for the same session must not cancel the pipeline.
    this.audioAcceptedSessionId = sessionId

    const complete = validated.value
    if (complete.durationMs < MIN_RECORDING_MS) {
      this.abandonActive(sessionId, 'Recording was too short. Try again.')
      this.logger?.info('recording_discarded', { outcome: 'too_short' })
      return { ok: true, value: undefined }
    }
    if (complete.bytes.byteLength > MAX_AUDIO_BYTES || complete.durationMs > MAX_RECORDER_REPORTED_MS) {
      const message =
        complete.bytes.byteLength > MAX_AUDIO_BYTES
          ? 'Audio is larger than the 24 MiB upload limit.'
          : 'The recording was too long. Try again.'
      this.abandonActive(sessionId, message)
      this.logger?.warn('recording_discarded', { errorCode: 'AUDIO_TOO_LARGE', outcome: 'too_large' })
      return errorResult('AUDIO_TOO_LARGE', message)
    }

    const settings = this.activeSettings
    const mode = this.activeMode
    const transcriptionKey = this.activeTranscriptionKey
    if (!settings || !mode || !transcriptionKey) {
      this.abandonActive(sessionId, 'The recording session was lost. Try again.')
      return errorResult('CAPTURE_FAILED', 'The recording session was lost. Try again.')
    }

    try {
      await this.recordings.save(sessionId, complete.bytes, complete.mimeType)
    } catch {
      this.abandonActive(sessionId, 'Could not save the recording. Try again.')
      this.logger?.warn('recording_discarded', { errorCode: 'CAPTURE_FAILED', outcome: 'save_failed' })
      return errorResult('CAPTURE_FAILED', 'Could not save the recording. Try again.')
    }

    // Quit or overlay failure may have cancelled the session while the file
    // was saving. In that case, remove the file and never call providers.
    if (!this.isSessionActive(sessionId)) {
      try {
        await this.recordings.delete(sessionId)
      } catch {
        // Best effort.
      }
      return { ok: true, value: undefined }
    }

    await this.runPipeline({
      sessionId,
      bytes: complete.bytes,
      mimeType: complete.mimeType,
      durationMs: complete.durationMs,
      settings,
      mode,
      transcriptionApiKey: transcriptionKey
    })
    return { ok: true, value: undefined }
  }

  async handleRecorderFailed(payload: RecorderFailedPayload): Promise<Result<void>> {
    const sessionId = this.activeSessionId
    if (
      sessionId === null ||
      payload.sessionId !== sessionId ||
      this.audioAcceptedSessionId === sessionId ||
      (this.state.phase !== 'recording' && this.state.phase !== 'transcribing')
    ) {
      return { ok: true, value: undefined }
    }

    const validated = validateRecorderFailedPayload(payload)
    if (!validated.ok) {
      return { ok: true, value: undefined }
    }

    const message =
      RECORDER_FAILURE_MESSAGES[validated.value.code as RecorderFailedCode] ??
      RECORDER_FAILURE_MESSAGES.CAPTURE_FAILED
    this.clearAutoStopTimer()
    this.clearCompletionWatchdog()
    this.activeSessionId = null
    this.activeSettings = null
    this.activeMode = null
    this.activeTranscriptionKey = null
    this.audioAcceptedSessionId = null
    this.publish({ phase: 'idle', message })
    this.logger?.warn('recording_discarded', { errorCode: validated.value.code, outcome: 'capture_failed' })
    return { ok: true, value: undefined }
  }

  async retry(): Promise<Result<DictationState>> {
    if (this.shuttingDown) {
      return { ok: true, value: this.getState() }
    }
    if (this.state.phase !== 'transcription_failed' || this.pending === null) {
      return { ok: true, value: this.getState() }
    }

    const pending = this.pending
    const transcriptionProvider = pending.settings.transcriptionProvider
    const transcriptionKey = this.secretStore.get(transcriptionProvider)?.trim() ?? ''
    if (transcriptionKey.length === 0) {
      const providerName = transcriptionProvider === 'openrouter' ? 'OpenRouter' : 'Groq'
      const article = transcriptionProvider === 'openrouter' ? 'an' : 'a'
      return errorResult(
        transcriptionProvider === 'openrouter' ? 'OPENROUTER_KEY_MISSING' : 'GROQ_KEY_MISSING',
        `Add ${article} ${providerName} API key in Setup before retrying.`
      )
    }
    this.clearCompletionWatchdog()

    // Claim the pending retry before any await so a double click on Retry
    // cannot start two pipelines for the same saved audio.
    this.pending = null
    this.activeSessionId = pending.sessionId
    this.activeSettings = pending.settings
    this.activeMode = pending.mode
    this.activeTranscriptionKey = transcriptionKey
    this.audioAcceptedSessionId = pending.sessionId
    this.cancelledSessions.delete(pending.sessionId)
    this.publish({
      phase: 'transcribing',
      sessionId: pending.sessionId,
      mode: pending.mode,
      message: 'Retrying transcription...'
    })

    let audio
    try {
      audio = await this.recordings.read(pending.sessionId)
    } catch {
      audio = null
    }
    if (audio === null) {
      if (this.activeSessionId === pending.sessionId) {
        this.clearAutoStopTimer()
        this.activeSessionId = null
        this.activeSettings = null
        this.activeMode = null
        this.activeTranscriptionKey = null
        this.audioAcceptedSessionId = null
        this.publish({ phase: 'idle', message: 'Recording is no longer available. Record again.' })
      }
      this.logger?.warn('recording_discarded', { errorCode: 'RECORDING_MISSING', outcome: 'retry_missing' })
      return errorResult('RECORDING_MISSING', 'Recording is no longer available. Record again.')
    }

    if (!this.isSessionActive(pending.sessionId)) {
      return { ok: true, value: this.getState() }
    }

    await this.runPipeline({
      sessionId: pending.sessionId,
      bytes: audio.bytes,
      mimeType: audio.mimeType,
      durationMs: pending.durationMs,
      settings: pending.settings,
      mode: pending.mode,
      transcriptionApiKey: transcriptionKey
    })
    return { ok: true, value: this.getState() }
  }

  async discard(): Promise<Result<DictationState>> {
    if (this.pending === null) {
      return { ok: true, value: this.getState() }
    }

    const pending = this.pending
    this.pending = null
    this.clearAutoStopTimer()
    this.clearCompletionWatchdog()
    this.activeSessionId = null
    this.activeSettings = null
    this.activeMode = null
    this.activeTranscriptionKey = null
    try {
      await this.recordings.delete(pending.sessionId)
    } catch {
      // The file is best-effort cleanup; the pending state is still cleared.
    }
    this.logger?.info('recording_discarded', { outcome: 'discarded' })
    this.publish({ phase: 'idle', message: 'Recording discarded.' })
    return { ok: true, value: this.getState() }
  }

  async recleanHistoryEntry(id: string, mode: CleanupMode): Promise<Result<HistoryEntry>> {
    if (!isCleanupMode(mode)) {
      return errorResult('SETTINGS_INVALID', 'Cleanup mode is not supported.')
    }
    const entry = this.history.get(id)
    if (entry === null) {
      return errorResult('HISTORY_NOT_FOUND', 'History entry not found.')
    }

    if (mode === 'verbatim') {
      try {
        const updated = await this.history.update(id, {
          finalText: entry.rawTranscript,
          requestedMode: 'verbatim',
          cleanupStatus: 'skipped',
          warning: null
        })
        if (updated === null) {
          return errorResult('HISTORY_NOT_FOUND', 'History entry not found.')
        }
        this.logger?.info('history_updated', { outcome: 'recleaned_verbatim' })
        return { ok: true, value: updated }
      } catch {
        return errorResult(
          'HISTORY_WRITE_FAILED',
          'Could not save the updated history entry. The previous text was kept.'
        )
      }
    }

    const settings = this.settingsStore.get()
    const cleanupProvider = settings.cleanupProvider
    const cleanupKey = this.secretStore.get(cleanupProvider)?.trim() ?? ''
    if (cleanupKey.length === 0) {
      const providerName = cleanupProvider === 'openrouter' ? 'OpenRouter' : 'DeepSeek'
      const article = cleanupProvider === 'openrouter' ? 'an' : 'a'
      return errorResult(
        cleanupProvider === 'openrouter' ? 'OPENROUTER_KEY_MISSING' : 'DEEPSEEK_KEY_MISSING',
        `Add ${article} ${providerName} API key in Setup to rerun cleanup.`
      )
    }

    const cleanupModel =
      cleanupProvider === 'openrouter' ? settings.openrouterCleanupModel : settings.deepseekModel
    let result: CleanupResult
    try {
      result = await this.cleanup.clean({
        rawTranscript: entry.rawTranscript,
        mode,
        dictionaryTerms: settings.dictionaryTerms.map((term) => term.value),
        replacementRules: settings.replacementRules,
        provider: cleanupProvider,
        apiKey: cleanupKey,
        model: cleanupModel
      })
    } catch {
      return errorResult(
        cleanupProvider === 'openrouter' ? 'OPENROUTER_UNKNOWN' : 'DEEPSEEK_UNKNOWN',
        'Cleanup failed. The previous text was kept.',
        true
      )
    }

    if (result.cleanupStatus !== 'applied') {
      const code =
        result.errorCode ??
        (cleanupProvider === 'openrouter' ? 'OPENROUTER_UNKNOWN' : 'DEEPSEEK_UNKNOWN')
      this.logger?.warn('cleanup_fallback', { errorCode: code, provider: cleanupProvider })
      const missingKey =
        code === 'DEEPSEEK_KEY_MISSING' || code === 'OPENROUTER_KEY_MISSING'
      const providerName = cleanupProvider === 'openrouter' ? 'OpenRouter' : 'DeepSeek'
      const article = cleanupProvider === 'openrouter' ? 'an' : 'a'
      const message = missingKey
        ? `Add ${article} ${providerName} API key in Setup to rerun cleanup.`
        : 'Cleanup failed. The previous text was kept.'
      return errorResult(code, message, true)
    }

    try {
      const updated = await this.history.update(id, {
        finalText: result.finalText,
        requestedMode: mode,
        cleanupStatus: 'applied',
        warning: null
      })
      if (updated === null) {
        return errorResult('HISTORY_NOT_FOUND', 'History entry not found.')
      }
      this.logger?.info('history_updated', { outcome: 'recleaned' })
      return { ok: true, value: updated }
    } catch {
      return errorResult(
        'HISTORY_WRITE_FAILED',
        'Could not save the updated history entry. The previous text was kept.'
      )
    }
  }

  async cancelForOverlayFailure(): Promise<void> {
    if (this.pending !== null) {
      // Keep pending failures: a recreated overlay can still offer Retry/Discard.
      return
    }
    const sessionId = this.activeSessionId
    if (sessionId === null) {
      return
    }
    this.cancelledSessions.add(sessionId)
    this.clearAutoStopTimer()
    this.clearCompletionWatchdog()
    this.activeSessionId = null
    this.activeSettings = null
    this.activeMode = null
    this.activeTranscriptionKey = null
    this.audioAcceptedSessionId = null
    try {
      await this.recordings.delete(sessionId)
    } catch {
      // Best effort.
    }
    this.logger?.warn('recording_discarded', { outcome: 'overlay_failure' })
    this.publish({ phase: 'idle', message: 'Dictation stopped because the overlay closed.' })
  }

  /** Quit cleanup: stop timers, ignore late results, and delete temporary audio. */
  async shutdown(): Promise<void> {
    this.shuttingDown = true
    this.clearAutoStopTimer()
    this.clearCompletionWatchdog()
    const activeId = this.activeSessionId
    const pendingId = this.pending?.sessionId ?? null
    if (activeId !== null) {
      this.cancelledSessions.add(activeId)
    }
    if (pendingId !== null) {
      this.cancelledSessions.add(pendingId)
    }
    this.activeSessionId = null
    this.activeSettings = null
    this.activeMode = null
    this.activeTranscriptionKey = null
    this.audioAcceptedSessionId = null
    this.pending = null
    this.state = { phase: 'idle' }

    for (const id of new Set([activeId, pendingId])) {
      if (id !== null) {
        try {
          await this.recordings.delete(id)
        } catch {
          // Best effort during shutdown.
        }
      }
    }
  }

  private async runPipeline(request: PipelineRequest): Promise<void> {
    const { sessionId, settings, mode } = request

    if (!this.isSessionActive(sessionId)) {
      return
    }

    this.publish({ phase: 'transcribing', sessionId, mode, message: 'Transcribing...' })
    const transcriptionProvider = settings.transcriptionProvider
    const transcriptionModel =
      transcriptionProvider === 'openrouter'
        ? settings.openrouterTranscriptionModel
        : settings.groqModel
    const transcriptionClient: { transcribe(request: TranscriptionRequest): Promise<Result<string>> } | undefined =
      transcriptionProvider === 'openrouter' ? this.openrouter : this.groq
    const transcriptionStartedAt = Date.now()
    this.logger?.info('transcription_request', {
      provider: transcriptionProvider,
      model: transcriptionModel,
      durationMs: request.durationMs,
      attempt: 1,
      outcome: 'request_sent'
    })

    let transcriptionResult: Result<string>
    if (transcriptionClient === undefined) {
      transcriptionResult = errorResult(
        transcriptionProvider === 'openrouter' ? 'OPENROUTER_UNKNOWN' : 'GROQ_UNKNOWN',
        'Transcription is not ready. Try again.',
        true
      )
    } else {
      try {
        transcriptionResult = await transcriptionClient.transcribe({
          apiKey: request.transcriptionApiKey,
          model: transcriptionModel,
          language: settings.language,
          dictionaryTerms: settings.dictionaryTerms.map((term) => term.value),
          bytes: request.bytes,
          mimeType: request.mimeType
        })
      } catch {
        const providerName = transcriptionProvider === 'openrouter' ? 'OpenRouter' : 'Groq'
        transcriptionResult = errorResult(
          transcriptionProvider === 'openrouter' ? 'OPENROUTER_UNKNOWN' : 'GROQ_UNKNOWN',
          `${providerName} request failed. Try again.`,
          true
        )
      }
    }

    if (!this.isSessionActive(sessionId)) {
      return
    }

    if (!transcriptionResult.ok) {
      this.logger?.warn('transcription_failure', {
        provider: transcriptionProvider,
        model: transcriptionModel,
        errorCode: transcriptionResult.error.code
      })
      this.enterPendingFailure(sessionId, request.durationMs, transcriptionResult.error, settings, mode)
      return
    }

    const rawTranscript = transcriptionResult.value
    this.logger?.info('transcription_success', {
      provider: transcriptionProvider,
      model: transcriptionModel,
      durationMs: Date.now() - transcriptionStartedAt
    })

    this.publish({
      phase: 'cleaning',
      sessionId,
      mode,
      message: mode === 'verbatim' ? 'Preparing text...' : 'Cleaning up...'
    })

    const cleanupProvider = settings.cleanupProvider
    const cleanupModel =
      cleanupProvider === 'openrouter' ? settings.openrouterCleanupModel : settings.deepseekModel
    const cleanupKey = this.secretStore.get(cleanupProvider)
    const cleanupUnknownCode =
      cleanupProvider === 'openrouter' ? ('OPENROUTER_UNKNOWN' as const) : ('DEEPSEEK_UNKNOWN' as const)
    this.logger?.info('cleanup_request', {
      provider: cleanupProvider,
      model: cleanupModel,
      outcome: 'request_sent'
    })
    let cleanupResult: CleanupResult
    try {
      cleanupResult = await this.cleanup.clean({
        rawTranscript,
        mode,
        dictionaryTerms: settings.dictionaryTerms.map((term) => term.value),
        replacementRules: settings.replacementRules,
        provider: cleanupProvider,
        apiKey: cleanupKey,
        model: cleanupModel
      })
    } catch {
      cleanupResult = {
        finalText: rawTranscript,
        cleanupStatus: 'fallback',
        warning: FAILED_CLEANUP_WARNING,
        errorCode: cleanupUnknownCode,
        modelCalled: true
      }
    }

    if (!this.isSessionActive(sessionId)) {
      return
    }

    if (cleanupResult.modelCalled) {
      if (cleanupResult.cleanupStatus === 'applied') {
        this.logger?.info('cleanup_success', {
          provider: cleanupProvider,
          model: cleanupModel
        })
      } else {
        this.logger?.warn('cleanup_failure', {
          provider: cleanupProvider,
          model: cleanupModel,
          errorCode: cleanupResult.errorCode ?? cleanupUnknownCode
        })
      }
    }
    if (cleanupResult.cleanupStatus === 'fallback') {
      this.logger?.warn('cleanup_fallback', {
        errorCode: cleanupResult.errorCode ?? cleanupUnknownCode,
        provider: cleanupProvider
      })
    }

    const finalText = cleanupResult.finalText
    this.publish({
      phase: 'inserting',
      sessionId,
      mode,
      message: 'Inserting text...'
    })

    let insertion: TextInsertResult
    try {
      insertion = await this.inserter.insert(finalText, {
        automaticPaste: settings.automaticPaste
      })
    } catch {
      insertion = {
        outcome: 'copied',
        clipboardWritten: false,
        warning: 'Could not copy the text to the clipboard.',
        error: {
          code: 'CLIPBOARD_FAILED',
          message: 'Could not copy the text to the clipboard. Use the copy action to try again.',
          retryable: true
        }
      }
    }

    if (!this.isSessionActive(sessionId)) {
      return
    }

    this.logger?.info('insertion_result', { outcome: insertion.outcome })

    const historyWarning = combineWarnings(cleanupResult.warning, insertion.warning)
    const historyEntry: HistoryEntry = {
      id: sessionId,
      createdAt: this.now().toISOString(),
      durationMs: request.durationMs,
      rawTranscript,
      finalText,
      requestedMode: mode,
      cleanupStatus: cleanupResult.cleanupStatus,
      insertion: insertion.outcome
    }
    if (historyWarning !== undefined) {
      historyEntry.warning = historyWarning
    }

    let historySaved = true
    try {
      await this.history.add(historyEntry)
    } catch {
      historySaved = false
      this.logger?.error('history_write_failed', { outcome: 'save_failed' })
    }

    try {
      await this.recordings.delete(sessionId)
    } catch {
      // Best-effort temp cleanup.
    }

    if (!this.isSessionActive(sessionId)) {
      return
    }

    this.clearActiveSession(sessionId)

    let message: string
    if (insertion.clipboardWritten === false) {
      message = insertion.warning ?? 'Could not copy the text to the clipboard.'
    } else if (insertion.outcome === 'copied') {
      message = 'Copied. Press Ctrl+V.'
    } else {
      message = 'Pasted.'
    }

    const warnings = combineWarnings(
      cleanupResult.warning,
      insertion.warning,
      historySaved ? undefined : 'History could not be saved.'
    )
    const finalState: DictationState = {
      phase: 'idle',
      message,
      resultPreview: finalText,
      insertion: insertion.outcome,
      clipboardWritten: insertion.clipboardWritten
    }
    if (mode) {
      finalState.mode = mode
    }
    if (warnings !== undefined) {
      finalState.warning = warnings
    }
    this.publish(finalState)
    this.cancelledSessions.delete(sessionId)
  }

  private enterPendingFailure(
    sessionId: string,
    durationMs: number,
    error: AppError,
    settings: PublicSettings,
    mode: CleanupMode
  ): void {
    this.pending = { sessionId, durationMs, error, settings, mode }
    this.activeSessionId = null
    this.activeSettings = null
    this.activeMode = null
    this.activeTranscriptionKey = null
    this.audioAcceptedSessionId = null
    this.publish({
      phase: 'transcription_failed',
      sessionId,
      mode,
      message: error.message,
      pending: { durationMs, error: { ...error } }
    })
  }

  private abandonActive(sessionId: string, message: string): void {
    if (this.activeSessionId === sessionId) {
      this.clearActiveSession(sessionId)
    } else {
      this.clearCompletionWatchdog()
    }
    this.publish({ phase: 'idle', message })
  }

  private clearActiveSession(sessionId: string): void {
    this.clearAutoStopTimer()
    this.clearCompletionWatchdog()
    if (this.activeSessionId === sessionId) {
      this.activeSessionId = null
      this.activeSettings = null
      this.activeMode = null
      this.activeTranscriptionKey = null
      this.audioAcceptedSessionId = null
    }
  }

  private isSessionActive(sessionId: string): boolean {
    return (
      !this.shuttingDown &&
      this.activeSessionId === sessionId &&
      !this.cancelledSessions.has(sessionId)
    )
  }

  private armAutoStop(sessionId: string): void {
    this.clearAutoStopTimer()
    this.autoStopTimer = setTimeout(() => {
      this.autoStopTimer = null
      if (this.activeSessionId === sessionId && this.state.phase === 'recording') {
        this.logger?.info('dictation_stopped', { outcome: 'auto_limit' })
        this.publish({
          ...this.state,
          phase: 'transcribing',
          message: 'Recording reached the 5-minute limit. Processing...'
        })
        this.armCompletionWatchdog(sessionId)
      }
    }, MAX_RECORDING_MS)
  }

  private clearAutoStopTimer(): void {
    if (this.autoStopTimer !== null) {
      clearTimeout(this.autoStopTimer)
      this.autoStopTimer = null
    }
  }

  /**
   * After a stop command the overlay must return the recording shortly. If it
   * cannot (for example its renderer is unresponsive), return to idle so the
   * shortcut does not stay wedged in the processing phase.
   */
  private armCompletionWatchdog(sessionId: string): void {
    this.clearCompletionWatchdog()
    this.completionTimer = setTimeout(() => {
      this.completionTimer = null
      if (this.activeSessionId !== sessionId || this.state.phase !== 'transcribing') {
        return
      }
      this.logger?.warn('recording_discarded', { outcome: 'completion_timeout' })
      this.abandonActive(sessionId, 'The recording did not finish. Try again.')
    }, RECORDER_COMPLETE_TIMEOUT_MS)
  }

  private clearCompletionWatchdog(): void {
    if (this.completionTimer !== null) {
      clearTimeout(this.completionTimer)
      this.completionTimer = null
    }
  }

  private publish(state: DictationState): void {
    this.state = cloneState(state)
    try {
      this.onState?.(this.getState())
    } catch {
      // A window update must not break the dictation pipeline.
    }
  }
}

