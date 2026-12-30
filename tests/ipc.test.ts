import { describe, expect, it, vi } from 'vitest'
import { IpcRouter, type IpcHandler, type IpcMainLike } from '../src/main/ipc'
import { IPC_CHANNELS } from '../src/shared/ipc'
import type {
  AIProvider,
  Bootstrap,
  CleanupMode,
  DictationCommand,
  DictationState,
  HistoryEntry,
  ModelCatalogItem,
  RecorderCompletePayload,
  RecorderFailedPayload,
  Result,
  SecretProvider,
  SecretStatus,
  SettingsPatch,
  SettingsUpdateResult
} from '../src/shared/types'

const DASHBOARD_ID = 11
const OVERLAY_ID = 22
const OTHER_ID = 99

const dashboardEvent = { sender: { id: DASHBOARD_ID } }
const overlayEvent = { sender: { id: OVERLAY_ID } }
const otherEvent = { sender: { id: OTHER_ID } }

function ok<T>(value: T): Result<T> {
  return { ok: true, value }
}

function makeBootstrap(): Bootstrap {
  return {
    settings: {
      hotkey: 'Ctrl+Shift+Space',
      activationMode: 'toggle',
      defaultCleanupMode: 'clean',
      language: 'auto',
      transcriptionProvider: 'groq',
      cleanupProvider: 'deepseek',
      groqModel: 'whisper-large-v3-turbo',
      deepseekModel: 'deepseek-flash',
      openrouterTranscriptionModel: 'openai/whisper-large-v3',
      openrouterCleanupModel: 'openai/gpt-4o-mini',
      models: [],
      automaticPaste: true,
      launchAtLogin: false,
      dictionaryTerms: [],
      replacementRules: []
    },
    secrets: {
      groqConfigured: true,
      deepseekConfigured: false,
      openrouterConfigured: false,
      storage: 'encrypted'
    },
    capabilities: {
      hotkeyRegistered: true,
      hotkeyDetail: 'Registered',
      holdToTalkAvailable: false,
      pasteBackend: 'wtype',
      automaticPasteAvailable: true
    },
    appVersion: '0.1.0',
    modes: ['clean', 'formal', 'concise', 'bullets', 'numbered', 'verbatim'],
    autostartState: false,
    notices: []
  }
}

function makeEntry(id: string): HistoryEntry {
  return {
    id,
    createdAt: '2026-12-17T10:00:00.000Z',
    durationMs: 1200,
    rawTranscript: 'raw text',
    finalText: 'final text',
    requestedMode: 'clean',
    cleanupStatus: 'applied',
    insertion: 'copied'
  }
}

function setup(overrides: Partial<ConstructorParameters<typeof IpcRouter>[0]> = {}) {
  const handlers = new Map<string, IpcHandler>()
  const ipcMain: IpcMainLike = {
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  }

  const updateSettings = vi.fn(async (_patch: SettingsPatch): Promise<Result<SettingsUpdateResult>> => {
    const bootstrap = makeBootstrap()
    return ok({ settings: bootstrap.settings, capabilities: bootstrap.capabilities })
  })
  const setSecret = vi.fn(
    async (_provider: SecretProvider, _key: string): Promise<Result<SecretStatus>> =>
      ok({
        groqConfigured: true,
        deepseekConfigured: false,
        openrouterConfigured: false,
        storage: 'encrypted'
      })
  )
  const clearSecret = vi.fn(async (_provider: SecretProvider): Promise<Result<SecretStatus>> =>
    ok({
      groqConfigured: false,
      deepseekConfigured: false,
      openrouterConfigured: false,
      storage: 'encrypted'
    })
  )
  const listModels = vi.fn(
    async (_provider: AIProvider): Promise<Result<ModelCatalogItem[]>> => ok([])
  )
  const command = vi.fn(async (_action: DictationCommand): Promise<Result<DictationState>> =>
    ok({ phase: 'idle' } satisfies DictationState)
  )
  const handleRecorderComplete = vi.fn(
    async (_payload: RecorderCompletePayload): Promise<Result<void>> => ok(undefined)
  )
  const handleRecorderFailed = vi.fn(
    async (_payload: RecorderFailedPayload): Promise<Result<void>> => ok(undefined)
  )
  const syncDictationState = vi.fn((_requester: 'dashboard' | 'overlay'): DictationState => ({
    phase: 'idle'
  }))
  const recleanHistoryEntry = vi.fn(
    async (id: string, mode: CleanupMode): Promise<Result<HistoryEntry>> =>
      ok({ ...makeEntry(id), requestedMode: mode, finalText: `recleaned:${mode}` })
  )
  const list = vi.fn(() => [makeEntry('one')])
  const deleteEntry = vi.fn(async (_id: string) => true)
  const clear = vi.fn(async () => undefined)
  const copyText = vi.fn(async (_text: string) => undefined)

  const options = {
    ipcMain,
    getBootstrap: () => makeBootstrap(),
    updateSettings,
    setSecret,
    clearSecret,
    listModels,
    controller: {
      command,
      handleRecorderComplete,
      handleRecorderFailed,
      recleanHistoryEntry
    },
    history: { list, delete: deleteEntry, clear },
    copyText,
    getDashboardContentsId: () => DASHBOARD_ID,
    getOverlayContentsId: () => OVERLAY_ID,
    syncDictationState,
    ...overrides
  }

  new IpcRouter(options).register()

  const invoke = async (channel: string, event: unknown, ...args: unknown[]): Promise<unknown> => {
    const handler = handlers.get(channel)
    if (!handler) {
      throw new Error(`No handler registered for ${channel}`)
    }
    return await handler(event, ...args)
  }

  return {
    handlers,
    invoke,
    mocks: {
      updateSettings,
      setSecret,
      clearSecret,
      listModels,
      command,
      handleRecorderComplete,
      handleRecorderFailed,
      recleanHistoryEntry,
      list,
      deleteEntry,
      clear,
      copyText,
      syncDictationState
    }
  }
}

describe('IpcRouter sender checks', () => {
  it('registers every fixed channel', () => {
    const { handlers } = setup()
    for (const channel of Object.values(IPC_CHANNELS)) {
      if (
        channel === IPC_CHANNELS.dictationState ||
        channel === IPC_CHANNELS.bootstrapChanged ||
        channel === IPC_CHANNELS.navigate
      ) {
        expect(handlers.has(channel)).toBe(false)
      } else {
        expect(handlers.has(channel), channel).toBe(true)
      }
    }
  })

  it('rejects a sender that is neither window', async () => {
    const { invoke, mocks } = setup()
    const result = await invoke(IPC_CHANNELS.getBootstrap, otherEvent)
    expect(result).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } })
    expect(mocks.updateSettings).not.toHaveBeenCalled()
    expect(mocks.command).not.toHaveBeenCalled()
    expect(await invoke(IPC_CHANNELS.listHistory, otherEvent)).toEqual([])
    expect(mocks.list).not.toHaveBeenCalled()
    expect(await invoke(IPC_CHANNELS.copyText, { sender: {} }, 'hello')).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' }
    })
  })

  it('allows only the dashboard on dashboard-only channels', async () => {
    const { invoke, mocks } = setup()
    expect(await invoke(IPC_CHANNELS.getBootstrap, overlayEvent)).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' }
    })
    expect(await invoke(IPC_CHANNELS.listHistory, overlayEvent)).toEqual([])
    expect(await invoke(IPC_CHANNELS.deleteHistoryEntry, overlayEvent, 'one')).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' }
    })
    expect(mocks.list).not.toHaveBeenCalled()
    expect(mocks.deleteEntry).not.toHaveBeenCalled()

    const result = await invoke(IPC_CHANNELS.getBootstrap, dashboardEvent)
    expect(result).toMatchObject({ ok: true })
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('allows only the overlay on recorder channels', async () => {
    const { invoke, mocks } = setup()
    const payload = {
      sessionId: 'session-1',
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: 'audio/webm',
      durationMs: 1200
    }
    expect(await invoke(IPC_CHANNELS.recorderComplete, dashboardEvent, payload)).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' }
    })
    expect(
      await invoke(IPC_CHANNELS.recorderFailed, dashboardEvent, {
        sessionId: 'session-1',
        code: 'MIC_DENIED'
      })
    ).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } })
    expect(mocks.handleRecorderComplete).not.toHaveBeenCalled()
    expect(mocks.handleRecorderFailed).not.toHaveBeenCalled()

    expect(await invoke(IPC_CHANNELS.recorderComplete, overlayEvent, payload)).toEqual(ok(undefined))
    expect(mocks.handleRecorderComplete).toHaveBeenCalledTimes(1)
    expect(mocks.handleRecorderComplete.mock.calls[0]?.[0].sessionId).toBe('session-1')
    expect(mocks.handleRecorderComplete.mock.calls[0]?.[0].bytes).toBeInstanceOf(Uint8Array)
  })

  it('allows both windows on shared dictation and copy channels', async () => {
    const { invoke, mocks } = setup()
    expect(await invoke(IPC_CHANNELS.dictationCommand, dashboardEvent, 'start')).toEqual(
      ok({ phase: 'idle' })
    )
    expect(await invoke(IPC_CHANNELS.dictationCommand, overlayEvent, 'stop')).toEqual(
      ok({ phase: 'idle' })
    )
    expect(await invoke(IPC_CHANNELS.copyText, dashboardEvent, 'hello')).toEqual(ok(undefined))
    expect(await invoke(IPC_CHANNELS.copyText, overlayEvent, 'world')).toEqual(ok(undefined))
    expect(mocks.command).toHaveBeenCalledTimes(2)
    expect(mocks.copyText).toHaveBeenCalledWith('hello')
    expect(mocks.copyText).toHaveBeenCalledWith('world')
  })

  it('syncs dictation state for the requesting window only', async () => {
    const { invoke, mocks } = setup()

    expect(await invoke(IPC_CHANNELS.syncDictationState, dashboardEvent)).toEqual(ok({ phase: 'idle' }))
    expect(mocks.syncDictationState).toHaveBeenLastCalledWith('dashboard')

    expect(await invoke(IPC_CHANNELS.syncDictationState, overlayEvent)).toEqual(ok({ phase: 'idle' }))
    expect(mocks.syncDictationState).toHaveBeenLastCalledWith('overlay')

    expect(await invoke(IPC_CHANNELS.syncDictationState, otherEvent)).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' }
    })
    expect(mocks.syncDictationState).toHaveBeenCalledTimes(2)
  })
})

describe('IpcRouter payload validation', () => {
  it('keeps allowlisted channel names only and ignores extra channels', () => {
    const { handlers } = setup()
    expect(handlers.has('flow:unknown')).toBe(false)
  })

  it('rejects invalid dictation commands', async () => {
    const { invoke, mocks } = setup()
    expect(await invoke(IPC_CHANNELS.dictationCommand, dashboardEvent, 'explode')).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' }
    })
    expect(await invoke(IPC_CHANNELS.dictationCommand, dashboardEvent)).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' }
    })
    expect(mocks.command).not.toHaveBeenCalled()
  })

  it('rejects invalid recorder payloads before calling the controller', async () => {
    const { invoke, mocks } = setup()
    expect(
      await invoke(IPC_CHANNELS.recorderComplete, overlayEvent, {
        sessionId: 'bad session!',
        bytes: new Uint8Array([1]),
        mimeType: 'audio/webm',
        durationMs: 1200
      })
    ).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } })

    expect(
      await invoke(IPC_CHANNELS.recorderComplete, overlayEvent, {
        sessionId: 'session-1',
        bytes: new Uint8Array([]),
        mimeType: 'audio/webm',
        durationMs: 1200
      })
    ).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } })

    expect(
      await invoke(IPC_CHANNELS.recorderComplete, overlayEvent, {
        sessionId: 'session-1',
        bytes: 'not bytes',
        mimeType: 'audio/webm',
        durationMs: 1200
      })
    ).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } })

    expect(
      await invoke(IPC_CHANNELS.recorderFailed, overlayEvent, {
        sessionId: 'session-1',
        code: 'GROQ_AUTH'
      })
    ).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } })
    expect(
      await invoke(IPC_CHANNELS.recorderFailed, overlayEvent, {
        sessionId: 'session-1',
        code: 'MIC_DENIED'
      })
    ).toEqual(ok(undefined))
    expect(mocks.handleRecorderComplete).not.toHaveBeenCalled()
    expect(mocks.handleRecorderFailed).toHaveBeenCalledTimes(1)
  })

  it('validates settings patches before calling updateSettings', async () => {
    const { invoke, mocks } = setup()
    expect(
      await invoke(IPC_CHANNELS.updateSettings, dashboardEvent, { hotkey: 'Space+Ctrl' })
    ).toMatchObject({ ok: false, error: { code: 'SETTINGS_INVALID' } })
    expect(
      await invoke(IPC_CHANNELS.updateSettings, dashboardEvent, { unknownKey: true })
    ).toMatchObject({ ok: false, error: { code: 'SETTINGS_INVALID' } })
    expect(mocks.updateSettings).not.toHaveBeenCalled()

    expect(
      await invoke(IPC_CHANNELS.updateSettings, dashboardEvent, { hotkey: 'Ctrl+Shift+K' })
    ).toMatchObject({ ok: true })
    expect(mocks.updateSettings).toHaveBeenCalledWith({ hotkey: 'Ctrl+Shift+K' })
  })

  it('validates secret provider and key before calling secret handlers', async () => {
    const { invoke, mocks } = setup()
    expect(await invoke(IPC_CHANNELS.setSecret, dashboardEvent, 'other', 'key')).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' }
    })
    expect(await invoke(IPC_CHANNELS.setSecret, dashboardEvent, 'groq', '   ')).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' }
    })
    expect(await invoke(IPC_CHANNELS.setSecret, dashboardEvent, 'groq', 123)).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' }
    })
    expect(await invoke(IPC_CHANNELS.clearSecret, dashboardEvent, 'other')).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' }
    })
    expect(mocks.setSecret).not.toHaveBeenCalled()
    expect(mocks.clearSecret).not.toHaveBeenCalled()

    await invoke(IPC_CHANNELS.setSecret, dashboardEvent, 'groq', 'gsk_test_key')
    await invoke(IPC_CHANNELS.clearSecret, dashboardEvent, 'deepseek')
    await invoke(IPC_CHANNELS.setSecret, dashboardEvent, 'openrouter', 'or_test_key')
    expect(mocks.setSecret).toHaveBeenCalledWith('groq', 'gsk_test_key')
    expect(mocks.setSecret).toHaveBeenCalledWith('openrouter', 'or_test_key')
    expect(mocks.clearSecret).toHaveBeenCalledWith('deepseek')
  })

  it('validates model pull requests and allows only the dashboard', async () => {
    const { invoke, mocks } = setup()
    expect(await invoke(IPC_CHANNELS.listModels, overlayEvent, 'openrouter')).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' }
    })
    expect(await invoke(IPC_CHANNELS.listModels, otherEvent, 'openrouter')).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' }
    })
    expect(await invoke(IPC_CHANNELS.listModels, dashboardEvent, 'other')).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' }
    })
    expect(mocks.listModels).not.toHaveBeenCalled()

    expect(await invoke(IPC_CHANNELS.listModels, dashboardEvent, 'openrouter')).toEqual(ok([]))
    expect(mocks.listModels).toHaveBeenCalledWith('openrouter')
  })

  it('validates history ids and modes', async () => {
    const { invoke, mocks } = setup()
    expect(await invoke(IPC_CHANNELS.deleteHistoryEntry, dashboardEvent, '')).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' }
    })
    expect(
      await invoke(IPC_CHANNELS.deleteHistoryEntry, dashboardEvent, 'bad\u0000id')
    ).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } })
    expect(
      await invoke(IPC_CHANNELS.recleanHistoryEntry, dashboardEvent, 'one', 'wild')
    ).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } })
    expect(await invoke(IPC_CHANNELS.recleanHistoryEntry, dashboardEvent, '', 'clean')).toMatchObject(
      { ok: false, error: { code: 'IPC_INVALID' } }
    )
    expect(mocks.deleteEntry).not.toHaveBeenCalled()
    expect(mocks.recleanHistoryEntry).not.toHaveBeenCalled()

    expect(await invoke(IPC_CHANNELS.deleteHistoryEntry, dashboardEvent, 'one')).toEqual(
      ok(undefined)
    )
    expect(await invoke(IPC_CHANNELS.recleanHistoryEntry, dashboardEvent, 'one', 'formal')).toEqual(
      ok({ ...makeEntry('one'), requestedMode: 'formal', finalText: 'recleaned:formal' })
    )
    expect(mocks.deleteEntry).toHaveBeenCalledWith('one')
    expect(mocks.recleanHistoryEntry).toHaveBeenCalledWith('one', 'formal')
  })

  it('rejects invalid copy text and maps clipboard failures', async () => {
    const failing = setup({
      copyText: vi.fn(async () => {
        throw new Error('clipboard busy')
      })
    })
    expect(
      await failing.invoke(IPC_CHANNELS.copyText, dashboardEvent, { text: 'nope' })
    ).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } })
    expect(
      await failing.invoke(IPC_CHANNELS.copyText, overlayEvent, 'x'.repeat(1_000_001))
    ).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } })
    expect(await failing.invoke(IPC_CHANNELS.copyText, overlayEvent, 'hello')).toMatchObject({
      ok: false,
      error: { code: 'CLIPBOARD_FAILED', retryable: true }
    })
  })
})

describe('IpcRouter history results and errors', () => {
  it('returns history list from the store', async () => {
    const { invoke } = setup()
    expect(await invoke(IPC_CHANNELS.listHistory, dashboardEvent)).toEqual([makeEntry('one')])
  })

  it('maps missing history entries and write failures', async () => {
    const missing = setup({
      history: {
        list: vi.fn(() => []),
        delete: vi.fn(async () => false),
        clear: vi.fn(async () => undefined)
      }
    })
    expect(await missing.invoke(IPC_CHANNELS.deleteHistoryEntry, dashboardEvent, 'missing')).toMatchObject(
      { ok: false, error: { code: 'HISTORY_NOT_FOUND' } }
    )

    const failing = setup({
      history: {
        list: vi.fn(() => []),
        delete: vi.fn(async () => {
          throw new Error('disk full')
        }),
        clear: vi.fn(async () => {
          throw new Error('disk full')
        })
      }
    })
    expect(await failing.invoke(IPC_CHANNELS.deleteHistoryEntry, dashboardEvent, 'one')).toMatchObject(
      { ok: false, error: { code: 'HISTORY_WRITE_FAILED', retryable: true } }
    )
    expect(await failing.invoke(IPC_CHANNELS.clearHistory, dashboardEvent)).toMatchObject({
      ok: false,
      error: { code: 'HISTORY_WRITE_FAILED', retryable: true }
    })
  })

  it('feeds reclean failures back as results without throwing', async () => {
    const failing = setup({
      controller: {
        command: vi.fn(async () => ok({ phase: 'idle' } satisfies DictationState)),
        handleRecorderComplete: vi.fn(async () => ok(undefined)),
        handleRecorderFailed: vi.fn(async () => ok(undefined)),
        recleanHistoryEntry: vi.fn(async () => ({
          ok: false as const,
          error: { code: 'DEEPSEEK_KEY_MISSING' as const, message: 'Add a DeepSeek API key.', retryable: false }
        }))
      }
    })
    expect(
      await failing.invoke(IPC_CHANNELS.recleanHistoryEntry, dashboardEvent, 'one', 'clean')
    ).toEqual({
      ok: false,
      error: { code: 'DEEPSEEK_KEY_MISSING', message: 'Add a DeepSeek API key.', retryable: false }
    })
  })

  it('maps thrown handler errors to a safe UNKNOWN failure', async () => {
    const failing = setup({
      getBootstrap: () => {
        throw new Error('secret gsk_live_value should not leak')
      }
    })
    const result = await failing.invoke(IPC_CHANNELS.getBootstrap, dashboardEvent)
    expect(result).toMatchObject({ ok: false, error: { code: 'UNKNOWN', retryable: true } })
    expect(JSON.stringify(result)).not.toContain('gsk_live_value')
  })
})
