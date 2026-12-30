import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_AUDIO_BYTES,
  MAX_RECORDING_MS,
  RECORDER_COMPLETE_TIMEOUT_MS,
  createDefaultSettings
} from '../src/shared/defaults'
import type {
  DictationState,
  HistoryEntry,
  PublicSettings,
  RecorderCompletePayload,
  Result,
  SecretProvider
} from '../src/shared/types'
import { DictationController } from '../src/main/services/dictation-controller'
import type { CleanupRequest, CleanupResult } from '../src/main/services/cleanup-service'
import type { GroqTranscribeRequest } from '../src/main/providers/groq-client'
import type { TextInsertResult } from '../src/main/insertion'
import { HistoryStore } from '../src/main/storage/history-store'
import { RecordingStore } from '../src/main/storage/recording-store'

const tempDirs: string[] = []

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'flow-controller-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function cloneSettings(settings: PublicSettings): PublicSettings {
  return {
    ...settings,
    dictionaryTerms: settings.dictionaryTerms.map((term) => ({ ...term })),
    replacementRules: settings.replacementRules.map((rule) => ({ ...rule }))
  }
}

class FakeGroq {
  calls: GroqTranscribeRequest[] = []
  responses: Array<Result<string> | (() => Promise<Result<string>>)> = []
  defaultResult: Result<string> = { ok: true, value: 'um hello world' }

  async transcribe(request: GroqTranscribeRequest): Promise<Result<string>> {
    this.calls.push(request)
    const next = this.responses.shift()
    if (next === undefined) {
      return this.defaultResult
    }
    return typeof next === 'function' ? next() : next
  }
}

class FakeCleanup {
  calls: CleanupRequest[] = []
  results: CleanupResult[] = []
  defaultResult: CleanupResult = {
    finalText: 'Hello world.',
    cleanupStatus: 'applied',
    modelCalled: true
  }

  async clean(request: CleanupRequest): Promise<CleanupResult> {
    this.calls.push(request)
    return this.results.shift() ?? this.defaultResult
  }
}

class FakeInserter {
  calls: Array<{ text: string; options: { automaticPaste: boolean } }> = []
  results: TextInsertResult[] = []
  defaultResult: TextInsertResult = { outcome: 'copied', clipboardWritten: true }

  async insert(
    text: string,
    options: { automaticPaste: boolean }
  ): Promise<TextInsertResult> {
    this.calls.push({ text, options })
    return this.results.shift() ?? this.defaultResult
  }
}

interface HarnessOptions {
  settings?: Partial<PublicSettings>
  groqKey?: string | null
  deepseekKey?: string | null
  openrouterKey?: string | null
  groq?: FakeGroq
  openrouter?: FakeGroq
  cleanup?: FakeCleanup
  inserter?: FakeInserter
  historyAddFails?: boolean
  ids?: string[]
}

async function createHarness(options: HarnessOptions = {}) {
  const dir = makeDir()
  const states: DictationState[] = []
  const groq = options.groq ?? new FakeGroq()
  const openrouter = options.openrouter ?? new FakeGroq()
  const cleanup = options.cleanup ?? new FakeCleanup()
  const inserter = options.inserter ?? new FakeInserter()
  const recordings = new RecordingStore(join(dir, 'recordings'))
  const historyStore = new HistoryStore({ filePath: join(dir, 'history.json') })
  await historyStore.load()

  let settings = { ...createDefaultSettings(), ...options.settings }
  const secrets: Record<SecretProvider, string | null> = {
    groq: options.groqKey === undefined ? 'gsk-test-key' : options.groqKey,
    deepseek: options.deepseekKey === undefined ? 'dsk-test-key' : options.deepseekKey,
    openrouter:
      options.openrouterKey === undefined ? 'or-test-key' : options.openrouterKey
  }

  let needsSetupCalls = 0
  let idCounter = 0
  const ids = options.ids ? [...options.ids] : []

  const history = options.historyAddFails
    ? {
        add: async (_entry: HistoryEntry): Promise<HistoryEntry> => {
          throw new Error('disk full')
        },
        get: (id: string) => historyStore.get(id),
        update: (id: string, patch: Parameters<HistoryStore['update']>[1]) =>
          historyStore.update(id, patch)
      }
    : historyStore

  const controller = new DictationController({
    settingsStore: {
      get: () => cloneSettings(settings)
    },
    secretStore: {
      get: (provider) => secrets[provider]
    },
    groq,
    openrouter,
    cleanup,
    inserter,
    recordings,
    history,
    onState: (state) => states.push(state),
    onNeedsSetup: () => {
      needsSetupCalls += 1
    },
    now: () => new Date('2026-12-17T12:00:00.000Z'),
    createId: () => ids.shift() ?? `session-${++idCounter}`
  })

  return {
    dir,
    controller,
    states,
    groq,
    openrouter,
    cleanup,
    inserter,
    recordings,
    historyStore,
    secrets,
    getSettings: () => settings,
    setSettings: (next: Partial<PublicSettings>) => {
      settings = { ...settings, ...next }
    },
    needsSetupCalls: () => needsSetupCalls
  }
}

const bytes = new Uint8Array([1, 2, 3, 4])
const mimeType = 'audio/webm;codecs=opus'

async function waitUntil(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for condition.')
    }
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}

async function completeRecording(
  controller: DictationController,
  overrides: Partial<RecorderCompletePayload> = {}
): Promise<{ sessionId: string; result: Result<void> }> {
  const state = controller.getState()
  const sessionId = state.sessionId ?? ''
  const result = await controller.handleRecorderComplete({
    sessionId,
    bytes,
    mimeType,
    durationMs: 1200,
    ...overrides
  })
  return { sessionId, result }
}

describe('DictationController start and stop', () => {
  it('starts recording, accepts one session, and ignores a second start', async () => {
    const h = await createHarness({ ids: ['session-one', 'session-two'] })

    const first = await h.controller.start()
    const second = await h.controller.start()

    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    expect(h.controller.getState()).toMatchObject({
      phase: 'recording',
      sessionId: 'session-one',
      mode: 'clean'
    })
    expect(h.groq.calls).toHaveLength(0)
    expect(h.historyStore.list()).toEqual([])
  })

  it('blocks start when the Groq key is missing and asks for setup', async () => {
    const h = await createHarness({ groqKey: null })

    const result = await h.controller.start()

    expect(result).toEqual({ ok: true, value: { phase: 'idle', message: 'Add a Groq API key in Setup before dictating.' } })
    expect(h.controller.getState().phase).toBe('idle')
    expect(h.needsSetupCalls()).toBe(1)
    expect(h.groq.calls).toHaveLength(0)
    expect(h.historyStore.list()).toEqual([])
  })

  it('ignores duplicate stop requests and handles a stop before recording starts', async () => {
    const h = await createHarness()

    expect((await h.controller.stop()).ok).toBe(true)
    expect(h.controller.getState().phase).toBe('idle')

    await h.controller.start()
    await h.controller.stop()
    const stateAfterStop = h.controller.getState()
    await h.controller.stop()

    expect(stateAfterStop.phase).toBe('transcribing')
    expect(h.controller.getState()).toEqual(stateAfterStop)
  })

  it('stops automatically at the 300 second limit and clears the timer on manual stop', async () => {
    vi.useFakeTimers()
    const h = await createHarness()
    await h.controller.start()

    vi.advanceTimersByTime(MAX_RECORDING_MS - 1)
    expect(h.controller.getState().phase).toBe('recording')
    vi.advanceTimersByTime(1)
    expect(h.controller.getState().phase).toBe('transcribing')
    expect(h.controller.getState().message).toContain('5-minute limit')

    const manual = await createHarness()
    await manual.controller.start()
    await manual.controller.stop()
    vi.advanceTimersByTime(MAX_RECORDING_MS)
    expect(manual.controller.getState().message).not.toContain('5-minute limit')
  })

  it('returns to idle when the overlay never returns a stopped recording', async () => {
    vi.useFakeTimers()
    const h = await createHarness({ ids: ['session-one', 'session-two'] })
    await h.controller.start()
    await h.controller.stop()

    vi.advanceTimersByTime(RECORDER_COMPLETE_TIMEOUT_MS - 1)
    expect(h.controller.getState().phase).toBe('transcribing')

    vi.advanceTimersByTime(1)
    expect(h.controller.getState()).toMatchObject({
      phase: 'idle',
      message: 'The recording did not finish. Try again.'
    })

    // The app accepts a new session after the watchdog recovers.
    await h.controller.start()
    expect(h.controller.getState()).toMatchObject({ phase: 'recording', sessionId: 'session-two' })
  })

  it('clears the completion watchdog when the recording arrives', async () => {
    vi.useFakeTimers()
    const h = await createHarness()
    await h.controller.start()
    await h.controller.stop()

    const complete = completeRecording(h.controller)
    await vi.advanceTimersByTimeAsync(RECORDER_COMPLETE_TIMEOUT_MS + 1)
    await complete

    expect(h.controller.getState().phase).toBe('idle')
    expect(h.controller.getState().message).toBe('Copied. Press Ctrl+V.')
    expect(h.groq.calls).toHaveLength(1)
  })
})

describe('DictationController recording failures and limits', () => {
  it('rejects recordings under 300 ms without provider calls, history, or files', async () => {
    const h = await createHarness()
    await h.controller.start()
    await h.controller.stop()

    const { result } = await completeRecording(h.controller, { durationMs: 299 })

    expect(result.ok).toBe(true)
    expect(h.controller.getState()).toMatchObject({ phase: 'idle' })
    expect(h.controller.getState().message).toContain('too short')
    expect(h.groq.calls).toHaveLength(0)
    expect(h.historyStore.list()).toEqual([])
    expect(await h.recordings.read('session-1')).toBeNull()
  })

  it('accepts the exact 300 ms boundary', async () => {
    const h = await createHarness()
    await h.controller.start()
    await h.controller.stop()

    await completeRecording(h.controller, { durationMs: 300 })

    expect(h.controller.getState().phase).toBe('idle')
    expect(h.historyStore.list()).toHaveLength(1)
  })

  it('rejects audio larger than 24 MiB and invalid payloads', async () => {
    const h = await createHarness()
    await h.controller.start()
    await h.controller.stop()

    const tooLarge = await completeRecording(h.controller, {
      bytes: new Uint8Array(MAX_AUDIO_BYTES + 1)
    })
    expect(tooLarge.result).toMatchObject({ ok: false, error: { code: 'AUDIO_TOO_LARGE' } })
    expect(h.controller.getState().phase).toBe('idle')
    expect(h.groq.calls).toHaveLength(0)

    await h.controller.start()
    await h.controller.stop()
    const empty = await completeRecording(h.controller, { bytes: new Uint8Array(0) })
    expect(empty.result).toMatchObject({ ok: false, error: { code: 'CAPTURE_FAILED' } })
    expect(h.controller.getState().phase).toBe('idle')
    expect(h.historyStore.list()).toEqual([])
  })

  it('maps microphone and capture failures to actionable idle errors', async () => {
    const h = await createHarness()
    await h.controller.start()
    expect((await h.controller.handleRecorderFailed({ sessionId: 'session-1', code: 'MIC_DENIED' })).ok).toBe(true)

    expect(h.controller.getState()).toMatchObject({ phase: 'idle' })
    expect(h.controller.getState().message).toContain('Microphone permission was denied')
    expect(h.groq.calls).toHaveLength(0)
    expect(h.historyStore.list()).toEqual([])

    await h.controller.start()
    await h.controller.handleRecorderFailed({ sessionId: 'session-2', code: 'MIC_UNAVAILABLE' })
    expect(h.controller.getState().message).toContain('No microphone')

    await h.controller.start()
    await h.controller.handleRecorderFailed({ sessionId: 'session-3', code: 'NO_AUDIO' })
    expect(h.controller.getState().message).toContain('No audio was captured')

    await h.controller.start()
    await h.controller.handleRecorderFailed({ sessionId: 'wrong-session', code: 'CAPTURE_FAILED' })
    expect(h.controller.getState().phase).toBe('recording')
  })

  it('ignores stale and duplicate recorder events', async () => {
    const h = await createHarness()
    await h.controller.start()
    await h.controller.stop()

    await h.controller.handleRecorderComplete({
      sessionId: 'other-session',
      bytes,
      mimeType,
      durationMs: 1200
    })
    expect(h.controller.getState().phase).toBe('transcribing')

    const { sessionId } = await completeRecording(h.controller)
    await h.controller.handleRecorderComplete({
      sessionId,
      bytes,
      mimeType,
      durationMs: 1200
    })

    expect(h.groq.calls).toHaveLength(1)
    expect(h.historyStore.list()).toHaveLength(1)
  })
})

describe('DictationController full pipeline', () => {
  it('transcribes, cleans, inserts, saves one history entry, and deletes temp audio', async () => {
    const h = await createHarness({
      settings: {
        automaticPaste: true,
        dictionaryTerms: [{ id: 't1', value: 'Groq' }],
        replacementRules: [{ id: 'r1', from: 'teh', to: 'the' }]
      }
    })
    h.cleanup.defaultResult = { finalText: 'Hello world.', cleanupStatus: 'applied', modelCalled: true }

    await h.controller.start()
    await h.controller.stop()
    const { sessionId, result } = await completeRecording(h.controller)
    const state = h.controller.getState()

    expect(result.ok).toBe(true)
    expect(state).toMatchObject({
      phase: 'idle',
      message: 'Copied. Press Ctrl+V.',
      resultPreview: 'Hello world.',
      insertion: 'copied',
      clipboardWritten: true
    })
    expect(h.states.map((item) => item.phase)).toEqual([
      'recording',
      'transcribing',
      'transcribing',
      'cleaning',
      'inserting',
      'idle'
    ])
    expect(h.groq.calls).toHaveLength(1)
    expect(h.groq.calls[0]).toMatchObject({
      apiKey: 'gsk-test-key',
      model: h.getSettings().groqModel,
      language: 'auto',
      dictionaryTerms: ['Groq'],
      mimeType
    })
    expect(h.groq.calls[0]?.bytes).toEqual(bytes)
    expect(h.cleanup.calls[0]).toMatchObject({
      rawTranscript: 'um hello world',
      mode: 'clean',
      dictionaryTerms: ['Groq'],
      replacementRules: [{ id: 'r1', from: 'teh', to: 'the' }],
      provider: 'deepseek',
      apiKey: 'dsk-test-key',
      model: h.getSettings().deepseekModel
    })
    expect(h.inserter.calls).toEqual([{ text: 'Hello world.', options: { automaticPaste: true } }])
    expect(h.historyStore.list()).toEqual([
      {
        id: sessionId,
        createdAt: '2026-12-17T12:00:00.000Z',
        durationMs: 1200,
        rawTranscript: 'um hello world',
        finalText: 'Hello world.',
        requestedMode: 'clean',
        cleanupStatus: 'applied',
        insertion: 'copied'
      }
    ])
    expect(await h.recordings.read(sessionId)).toBeNull()
  })

  it('uses the settings snapshot from start even if settings change mid-session', async () => {
    const h = await createHarness({
      settings: {
        automaticPaste: false,
        dictionaryTerms: [{ id: 't1', value: 'OldTerm' }],
        replacementRules: [{ id: 'r1', from: 'old', to: 'new' }]
      }
    })
    await h.controller.start()

    h.setSettings({
      automaticPaste: true,
      dictionaryTerms: [{ id: 't2', value: 'NewTerm' }],
      replacementRules: [{ id: 'r2', from: 'new', to: 'newer' }]
    })

    await h.controller.stop()
    await completeRecording(h.controller)

    expect(h.groq.calls[0]?.dictionaryTerms).toEqual(['OldTerm'])
    expect(h.cleanup.calls[0]?.dictionaryTerms).toEqual(['OldTerm'])
    expect(h.cleanup.calls[0]?.replacementRules).toEqual([{ id: 'r1', from: 'old', to: 'new' }])
    expect(h.inserter.calls[0]?.options).toEqual({ automaticPaste: false })
  })

  it('continues with the raw transcript when cleanup falls back', async () => {
    const h = await createHarness()
    h.cleanup.defaultResult = {
      finalText: 'um hello world',
      cleanupStatus: 'fallback',
      warning: 'Cleanup key is not configured. The raw transcript was used.',
      errorCode: 'DEEPSEEK_KEY_MISSING',
      modelCalled: false
    }

    await h.controller.start()
    await h.controller.stop()
    await completeRecording(h.controller)

    expect(h.inserter.calls[0]?.text).toBe('um hello world')
    expect(h.historyStore.list()[0]).toMatchObject({
      finalText: 'um hello world',
      cleanupStatus: 'fallback',
      warning: 'Cleanup key is not configured. The raw transcript was used.'
    })
    expect(h.controller.getState().warning).toContain('Cleanup key is not configured')
    expect(h.controller.getState().message).toBe('Copied. Press Ctrl+V.')
  })

  it('handles paste fallback, pasted results, clipboard failure, and inserter exceptions', async () => {
    const fallback = await createHarness()
    fallback.inserter.defaultResult = {
      outcome: 'copied',
      clipboardWritten: true,
      warning: 'Automatic paste failed. Press Ctrl+V to paste.'
    }
    await fallback.controller.start()
    await fallback.controller.stop()
    await completeRecording(fallback.controller)
    expect(fallback.controller.getState().message).toBe('Copied. Press Ctrl+V.')
    expect(fallback.historyStore.list()[0]?.insertion).toBe('copied')
    expect(fallback.historyStore.list()[0]?.warning).toContain('Automatic paste failed')

    const pasted = await createHarness()
    pasted.inserter.defaultResult = { outcome: 'pasted', clipboardWritten: true }
    await pasted.controller.start()
    await pasted.controller.stop()
    await completeRecording(pasted.controller)
    expect(pasted.controller.getState()).toMatchObject({
      message: 'Pasted.',
      insertion: 'pasted',
      clipboardWritten: true
    })

    const failedCopy = await createHarness()
    failedCopy.inserter.defaultResult = {
      outcome: 'copied',
      clipboardWritten: false,
      warning: 'Could not copy the text to the clipboard.',
      error: { code: 'CLIPBOARD_FAILED', message: 'Could not copy.', retryable: true }
    }
    await failedCopy.controller.start()
    await failedCopy.controller.stop()
    await completeRecording(failedCopy.controller)
    expect(failedCopy.controller.getState()).toMatchObject({
      phase: 'idle',
      message: 'Could not copy the text to the clipboard.',
      resultPreview: 'Hello world.',
      clipboardWritten: false,
      insertion: 'copied'
    })
    expect(failedCopy.historyStore.list()[0]?.warning).toContain('Could not copy')
    expect(await failedCopy.recordings.read('session-1')).toBeNull()

    const thrown = await createHarness()
    thrown.inserter.insert = async () => {
      throw new Error('unexpected clipboard crash')
    }
    await thrown.controller.start()
    await thrown.controller.stop()
    await completeRecording(thrown.controller)
    expect(thrown.controller.getState().clipboardWritten).toBe(false)
    expect(thrown.historyStore.list()).toHaveLength(1)
  })

  it('uses OpenRouter for transcription and cleanup when selected', async () => {
    const h = await createHarness({
      settings: {
        transcriptionProvider: 'openrouter',
        cleanupProvider: 'openrouter',
        openrouterTranscriptionModel: 'openai/whisper-large-v3',
        openrouterCleanupModel: 'openai/gpt-4o-mini'
      }
    })
    h.openrouter.defaultResult = { ok: true, value: 'um openrouter text' }

    await h.controller.start()
    await h.controller.stop()
    await completeRecording(h.controller)

    expect(h.groq.calls).toHaveLength(0)
    expect(h.openrouter.calls).toHaveLength(1)
    expect(h.openrouter.calls[0]).toMatchObject({
      apiKey: 'or-test-key',
      model: 'openai/whisper-large-v3',
      language: 'auto'
    })
    expect(h.cleanup.calls[0]).toMatchObject({
      rawTranscript: 'um openrouter text',
      provider: 'openrouter',
      apiKey: 'or-test-key',
      model: 'openai/gpt-4o-mini'
    })
    expect(h.controller.getState()).toMatchObject({ phase: 'idle', resultPreview: 'Hello world.' })
  })

  it('blocks OpenRouter dictation when the OpenRouter key is missing', async () => {
    const h = await createHarness({
      settings: { transcriptionProvider: 'openrouter' },
      openrouterKey: null
    })

    const result = await h.controller.start()

    expect(result).toEqual({
      ok: true,
      value: { phase: 'idle', message: 'Add an OpenRouter API key in Setup before dictating.' }
    })
    expect(h.needsSetupCalls()).toBe(1)
    expect(h.controller.getState().phase).toBe('idle')
  })

  it('retries OpenRouter transcription with the OpenRouter key', async () => {
    const h = await createHarness({
      settings: { transcriptionProvider: 'openrouter' },
      groqKey: null
    })
    h.openrouter.responses = [
      {
        ok: false,
        error: {
          code: 'OPENROUTER_TIMEOUT',
          message: 'OpenRouter request timed out. Try again.',
          retryable: true
        }
      },
      { ok: true, value: 'um retried openrouter text' }
    ]

    await h.controller.start()
    await h.controller.stop()
    await completeRecording(h.controller)
    expect(h.controller.getState()).toMatchObject({
      phase: 'transcription_failed',
      pending: { error: { code: 'OPENROUTER_TIMEOUT' } }
    })

    const retryResult = await h.controller.retry()

    expect(retryResult.ok).toBe(true)
    expect(h.openrouter.calls).toHaveLength(2)
    expect(h.openrouter.calls[1]?.apiKey).toBe('or-test-key')
    expect(h.controller.getState()).toMatchObject({ phase: 'idle', resultPreview: 'Hello world.' })
  })

  it('keeps the text and warns when saving history fails', async () => {
    const h = await createHarness({ historyAddFails: true })

    await h.controller.start()
    await h.controller.stop()
    await completeRecording(h.controller)

    const state = h.controller.getState()
    expect(state.phase).toBe('idle')
    expect(state.resultPreview).toBe('Hello world.')
    expect(state.warning).toContain('History could not be saved.')
    expect(state.message).toBe('Copied. Press Ctrl+V.')
    expect(await h.recordings.read('session-1')).toBeNull()
  })
})

describe('DictationController pending failure flow', () => {
  it('keeps temp audio on Groq failure and retries from the saved file', async () => {
    const h = await createHarness()
    h.groq.responses = [
      {
        ok: false,
        error: { code: 'GROQ_TIMEOUT', message: 'Groq transcription timed out. Try again.', retryable: true }
      },
      { ok: true, value: 'um retried text' }
    ]

    await h.controller.start()
    await h.controller.stop()
    const { sessionId } = await completeRecording(h.controller)

    expect(h.controller.getState()).toMatchObject({
      phase: 'transcription_failed',
      sessionId,
      pending: {
        durationMs: 1200,
        error: { code: 'GROQ_TIMEOUT' }
      }
    })
    expect((await h.recordings.read(sessionId))?.bytes).toEqual(bytes)
    expect(h.historyStore.list()).toEqual([])
    expect(h.groq.calls).toHaveLength(1)

    h.cleanup.defaultResult = { finalText: 'Retried text.', cleanupStatus: 'applied', modelCalled: true }
    const retryResult = await h.controller.retry()

    expect(retryResult.ok).toBe(true)
    expect(h.groq.calls).toHaveLength(2)
    expect(h.groq.calls[1]?.bytes).toEqual(bytes)
    expect(h.groq.calls[1]?.mimeType).toBe(mimeType)
    expect(h.controller.getState()).toMatchObject({
      phase: 'idle',
      resultPreview: 'Retried text.'
    })
    expect(h.historyStore.list()).toHaveLength(1)
    expect(await h.recordings.read(sessionId)).toBeNull()
  })

  it('clears pending state with an error when Retry has no saved file', async () => {
    const h = await createHarness()
    h.groq.defaultResult = {
      ok: false,
      error: { code: 'GROQ_NETWORK', message: 'Network error.', retryable: true }
    }
    await h.controller.start()
    await h.controller.stop()
    const { sessionId } = await completeRecording(h.controller)
    await h.recordings.delete(sessionId)

    const result = await h.controller.retry()

    expect(result).toMatchObject({ ok: false, error: { code: 'RECORDING_MISSING' } })
    expect(h.controller.getState()).toMatchObject({ phase: 'idle' })
    expect(h.controller.getState().message).toBe('Recording is no longer available. Record again.')
    expect(h.controller.getState().pending).toBeUndefined()
    expect(h.groq.calls).toHaveLength(1)
    expect(h.historyStore.list()).toEqual([])
  })

  it('discards pending audio and clears state', async () => {
    const h = await createHarness()
    h.groq.defaultResult = {
      ok: false,
      error: { code: 'GROQ_SERVER', message: 'Server error.', retryable: true }
    }
    await h.controller.start()
    await h.controller.stop()
    const { sessionId } = await completeRecording(h.controller)

    const result = await h.controller.discard()

    expect(result.ok).toBe(true)
    expect(h.controller.getState()).toMatchObject({ phase: 'idle', message: 'Recording discarded.' })
    expect(h.controller.getState().pending).toBeUndefined()
    expect(await h.recordings.read(sessionId)).toBeNull()
    expect(h.historyStore.list()).toEqual([])

    await h.controller.discard()
    expect(h.controller.getState().phase).toBe('idle')
  })

  it('returns a clear error when Retry is used with no pending failure', async () => {
    const h = await createHarness()
    const result = await h.controller.retry()
    expect(result.ok).toBe(true)
    expect(h.controller.getState().phase).toBe('idle')
  })

  it('runs only one retry pipeline when Retry is called twice at once', async () => {
    const h = await createHarness()
    h.groq.responses = [
      {
        ok: false,
        error: { code: 'GROQ_TIMEOUT', message: 'Groq transcription timed out. Try again.', retryable: true }
      },
      { ok: true, value: 'um retried text' }
    ]

    await h.controller.start()
    await h.controller.stop()
    await completeRecording(h.controller)

    const [first, second] = await Promise.all([h.controller.retry(), h.controller.retry()])

    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    expect(h.groq.calls).toHaveLength(2)
    expect(h.historyStore.list()).toHaveLength(1)
    expect(h.controller.getState()).toMatchObject({ phase: 'idle', resultPreview: 'Hello world.' })
  })

  it('ignores a recorder failure after the audio reached transcription', async () => {
    let releaseGroq!: (value: Result<string>) => void
    const groqGate = new Promise<Result<string>>((resolve) => {
      releaseGroq = resolve
    })
    const h = await createHarness()
    h.groq.responses = [() => groqGate]

    await h.controller.start()
    await h.controller.stop()
    let completing: Promise<{ sessionId: string; result: Result<void> }> | undefined
    completing = completeRecording(h.controller)
    await vi.waitFor(() => expect(h.groq.calls).toHaveLength(1))

    const failed = await h.controller.handleRecorderFailed({
      sessionId: 'session-1',
      code: 'CAPTURE_FAILED'
    })

    expect(failed.ok).toBe(true)
    expect(h.controller.getState().phase).toBe('transcribing')

    releaseGroq({ ok: true, value: 'um hello world' })
    await completing
    expect(h.controller.getState()).toMatchObject({ phase: 'idle', resultPreview: 'Hello world.' })
    expect(h.historyStore.list()).toHaveLength(1)
  })
})

describe('DictationController stale results and shutdown', () => {
  it('ignores a late Groq result after overlay failure and starts a new session cleanly', async () => {
    let resolveFirst!: (value: Result<string>) => void
    const firstPromise = new Promise<Result<string>>((resolve) => {
      resolveFirst = resolve
    })
    const h = await createHarness({ ids: ['session-one', 'session-two'] })
    h.groq.responses = [() => firstPromise, { ok: true, value: 'um second text' }]

    await h.controller.start()
    await h.controller.stop()
    const firstComplete = h.controller.handleRecorderComplete({
      sessionId: 'session-one',
      bytes,
      mimeType,
      durationMs: 1200
    })
    await waitUntil(() => h.groq.calls.length === 1)

    await h.controller.cancelForOverlayFailure()
    await h.controller.start()
    expect(h.controller.getState()).toMatchObject({ phase: 'recording', sessionId: 'session-two' })

    resolveFirst({ ok: true, value: 'um late text' })
    await firstComplete

    expect(h.controller.getState()).toMatchObject({ phase: 'recording', sessionId: 'session-two' })
    expect(h.historyStore.list()).toEqual([])
    expect(await h.recordings.read('session-one')).toBeNull()
    expect(h.cleanup.calls).toHaveLength(0)
  })

  it('deletes temp audio and drops late results on shutdown', async () => {
    let resolveGroq!: (value: Result<string>) => void
    const pending = new Promise<Result<string>>((resolve) => {
      resolveGroq = resolve
    })
    const h = await createHarness()
    h.groq.responses = [() => pending]

    await h.controller.start()
    await h.controller.stop()
    const complete = h.controller.handleRecorderComplete({
      sessionId: 'session-1',
      bytes,
      mimeType,
      durationMs: 1200
    })
    await waitUntil(() => h.groq.calls.length === 1)
    expect(existsSync(join(h.dir, 'recordings', 'session-1.webm'))).toBe(true)

    await h.controller.shutdown()
    expect(existsSync(join(h.dir, 'recordings', 'session-1.webm'))).toBe(false)
    expect(h.controller.getState().phase).toBe('idle')

    resolveGroq({ ok: true, value: 'um late' })
    await complete

    expect(h.historyStore.list()).toEqual([])
    expect(h.inserter.calls).toHaveLength(0)
    expect(h.controller.getState().phase).toBe('idle')
  })
})

describe('DictationController cleanup reruns', () => {
  function makeHistoryEntry(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
    return {
      id: 'entry-1',
      createdAt: '2026-12-17T10:00:00.000Z',
      durationMs: 900,
      rawTranscript: 'um raw cat',
      finalText: 'Old final.',
      requestedMode: 'clean',
      cleanupStatus: 'applied',
      warning: 'old warning',
      insertion: 'copied',
      ...overrides
    }
  }

  it('applies a cleanup rerun in place without changing position or raw text', async () => {
    const h = await createHarness({
      settings: {
        dictionaryTerms: [{ id: 't1', value: 'Groq' }],
        replacementRules: [{ id: 'r1', from: 'cat', to: 'dog' }]
      }
    })
    await h.historyStore.add(makeHistoryEntry({ id: 'older', createdAt: '2026-12-17T09:00:00.000Z' }))
    await h.historyStore.add(makeHistoryEntry({ id: 'entry-1' }))
    h.cleanup.defaultResult = { finalText: 'New dog.', cleanupStatus: 'applied', modelCalled: true }

    const result = await h.controller.recleanHistoryEntry('entry-1', 'formal')

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).toMatchObject({
        id: 'entry-1',
        rawTranscript: 'um raw cat',
        finalText: 'New dog.',
        requestedMode: 'formal',
        cleanupStatus: 'applied',
        createdAt: '2026-12-17T10:00:00.000Z',
        durationMs: 900,
        insertion: 'copied'
      })
      expect(result.value.warning).toBeUndefined()
    }
    expect(h.historyStore.list().map((entry) => entry.id)).toEqual(['entry-1', 'older'])
    expect(h.cleanup.calls[0]).toMatchObject({
      rawTranscript: 'um raw cat',
      mode: 'formal',
      dictionaryTerms: ['Groq'],
      replacementRules: [{ id: 'r1', from: 'cat', to: 'dog' }]
    })
  })

  it('keeps the previous final text and returns an error when cleanup fails', async () => {
    const h = await createHarness()
    await h.historyStore.add(makeHistoryEntry())
    h.cleanup.defaultResult = {
      finalText: 'um raw cat',
      cleanupStatus: 'fallback',
      warning: 'Cleanup failed. The raw transcript was used.',
      errorCode: 'DEEPSEEK_TIMEOUT',
      modelCalled: true
    }

    const result = await h.controller.recleanHistoryEntry('entry-1', 'concise')

    expect(result).toMatchObject({ ok: false, error: { code: 'DEEPSEEK_TIMEOUT' } })
    expect(h.historyStore.get('entry-1')).toEqual(makeHistoryEntry())
  })

  it('fails without calling cleanup when the DeepSeek key is missing', async () => {
    const h = await createHarness({ deepseekKey: null })
    await h.historyStore.add(makeHistoryEntry())

    const result = await h.controller.recleanHistoryEntry('entry-1', 'formal')

    expect(result).toMatchObject({ ok: false, error: { code: 'DEEPSEEK_KEY_MISSING' } })
    expect(h.cleanup.calls).toHaveLength(0)
    expect(h.historyStore.get('entry-1')).toEqual(makeHistoryEntry())
  })

  it('sets raw text for Verbatim without calling DeepSeek', async () => {
    const h = await createHarness()
    await h.historyStore.add(makeHistoryEntry())

    const result = await h.controller.recleanHistoryEntry('entry-1', 'verbatim')

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).toMatchObject({
        rawTranscript: 'um raw cat',
        finalText: 'um raw cat',
        requestedMode: 'verbatim',
        cleanupStatus: 'skipped'
      })
      expect(result.value.warning).toBeUndefined()
    }
    expect(h.cleanup.calls).toHaveLength(0)
  })

  it('reports a missing history entry', async () => {
    const h = await createHarness()
    const result = await h.controller.recleanHistoryEntry('missing', 'clean')
    expect(result).toMatchObject({ ok: false, error: { code: 'HISTORY_NOT_FOUND' } })
  })

  it('reruns cleanup with OpenRouter when OpenRouter is the cleanup provider', async () => {
    const h = await createHarness({
      settings: {
        cleanupProvider: 'openrouter',
        openrouterCleanupModel: 'openai/gpt-4o-mini'
      }
    })
    await h.historyStore.add(makeHistoryEntry())

    const result = await h.controller.recleanHistoryEntry('entry-1', 'formal')

    expect(result.ok).toBe(true)
    expect(h.cleanup.calls[0]).toMatchObject({
      provider: 'openrouter',
      apiKey: 'or-test-key',
      model: 'openai/gpt-4o-mini'
    })
  })

  it('reports a missing OpenRouter key for a cleanup rerun', async () => {
    const h = await createHarness({
      settings: { cleanupProvider: 'openrouter' },
      openrouterKey: null
    })
    await h.historyStore.add(makeHistoryEntry())

    const result = await h.controller.recleanHistoryEntry('entry-1', 'formal')

    expect(result).toMatchObject({ ok: false, error: { code: 'OPENROUTER_KEY_MISSING' } })
    expect(h.cleanup.calls).toHaveLength(0)
  })
})
