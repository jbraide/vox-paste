import { vi } from 'vitest'
import type { FlowApi } from '../../src/preload/api'
import type {
  AIProvider,
  Bootstrap,
  CleanupMode,
  DashboardView,
  DictationState,
  HistoryEntry,
  ModelCatalogItem,
  PublicSettings,
  Result,
  SecretStatus,
  SettingsUpdateResult
} from '../../src/shared/types'

export function makeSettings(overrides: Partial<PublicSettings> = {}): PublicSettings {
  return {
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
    replacementRules: [],
    ...overrides
  }
}

export function makeBootstrap(overrides: Partial<Bootstrap> = {}): Bootstrap {
  return {
    settings: makeSettings(),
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
    notices: [],
    ...overrides
  }
}

export function makeHistoryEntry(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    id: 'entry-1',
    createdAt: '2026-12-17T10:00:00.000Z',
    durationMs: 1500,
    rawTranscript: 'raw transcript one',
    finalText: 'Final text one.',
    requestedMode: 'clean',
    cleanupStatus: 'applied',
    insertion: 'copied',
    ...overrides
  }
}

function ok<T>(value: T): Result<T> {
  return { ok: true, value }
}

export interface FakeFlowApi extends FlowApi {
  emitDictationState(state: DictationState): void
  emitBootstrap(bootstrap: Bootstrap): void
  emitNavigate(view: DashboardView): void
  historyEntries: HistoryEntry[]
}

export function createFakeFlowApi(
  initialBootstrap: Bootstrap = makeBootstrap(),
  initialHistory: HistoryEntry[] = []
): FakeFlowApi {
  const bootstrap = initialBootstrap
  const historyEntries = [...initialHistory]
  let currentState: DictationState = { phase: 'idle' }
  const stateListeners = new Set<(state: DictationState) => void>()
  const bootstrapListeners = new Set<(bootstrap: Bootstrap) => void>()
  const navigateListeners = new Set<(view: DashboardView) => void>()

  const api: FakeFlowApi = {
    getBootstrap: vi.fn(async () => ok(bootstrap)),
    updateSettings: vi.fn(async (patch): Promise<Result<SettingsUpdateResult>> => {
      bootstrap.settings = { ...bootstrap.settings, ...patch }
      return ok({ settings: bootstrap.settings, capabilities: bootstrap.capabilities })
    }),
    setSecret: vi.fn(async (provider, _key): Promise<Result<SecretStatus>> => {
      bootstrap.secrets = {
        ...bootstrap.secrets,
        groqConfigured: provider === 'groq' ? true : bootstrap.secrets.groqConfigured,
        deepseekConfigured: provider === 'deepseek' ? true : bootstrap.secrets.deepseekConfigured,
        openrouterConfigured:
          provider === 'openrouter' ? true : bootstrap.secrets.openrouterConfigured
      }
      return ok({ ...bootstrap.secrets })
    }),
    clearSecret: vi.fn(async (provider): Promise<Result<SecretStatus>> => {
      bootstrap.secrets = {
        ...bootstrap.secrets,
        groqConfigured: provider === 'groq' ? false : bootstrap.secrets.groqConfigured,
        deepseekConfigured: provider === 'deepseek' ? false : bootstrap.secrets.deepseekConfigured,
        openrouterConfigured:
          provider === 'openrouter' ? false : bootstrap.secrets.openrouterConfigured
      }
      return ok({ ...bootstrap.secrets })
    }),
    listModels: vi.fn(
      async (_provider: AIProvider): Promise<Result<ModelCatalogItem[]>> => ok([])
    ),
    dictationCommand: vi.fn(async () => ok({ phase: 'idle' }) as Result<DictationState>),
    syncDictationState: vi.fn(async () => ok(currentState) as Result<DictationState>),
    recorderComplete: vi.fn(async () => ok(undefined)),
    recorderFailed: vi.fn(async () => ok(undefined)),
    listHistory: vi.fn(async () => [...historyEntries]),
    deleteHistoryEntry: vi.fn(async (id) => {
      const index = historyEntries.findIndex((entry) => entry.id === id)
      if (index >= 0) {
        historyEntries.splice(index, 1)
      }
      return ok(undefined)
    }),
    clearHistory: vi.fn(async () => {
      historyEntries.splice(0, historyEntries.length)
      return ok(undefined)
    }),
    recleanHistoryEntry: vi.fn(async (id, mode: CleanupMode) => {
      const index = historyEntries.findIndex((entry) => entry.id === id)
      if (index < 0) {
        return {
          ok: false as const,
          error: { code: 'HISTORY_NOT_FOUND' as const, message: 'Entry not found.', retryable: false }
        }
      }
      const previous = historyEntries[index]!
      const updated: HistoryEntry = {
        ...previous,
        requestedMode: mode,
        finalText: `Recleaned (${mode}): ${previous.rawTranscript}`
      }
      historyEntries[index] = updated
      return ok(updated)
    }),
    copyText: vi.fn(async () => ok(undefined)),
    onDictationState: (listener) => {
      stateListeners.add(listener)
      return () => stateListeners.delete(listener)
    },
    onBootstrapChanged: (listener) => {
      bootstrapListeners.add(listener)
      return () => bootstrapListeners.delete(listener)
    },
    onNavigate: (listener) => {
      navigateListeners.add(listener)
      return () => navigateListeners.delete(listener)
    },
    emitDictationState: (state) => {
      currentState = state
      for (const listener of stateListeners) {
        listener(state)
      }
    },
    emitBootstrap: (next) => {
      for (const listener of bootstrapListeners) {
        listener(next)
      }
    },
    emitNavigate: (view) => {
      for (const listener of navigateListeners) {
        listener(view)
      }
    },
    historyEntries
  }

  return api
}
