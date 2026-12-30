import { IPC_CHANNELS } from '../shared/ipc'
import type {
  AIProvider,
  Bootstrap,
  CleanupMode,
  DashboardView,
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
} from '../shared/types'

export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown
  removeListener(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown
}

export interface FlowApi {
  getBootstrap(): Promise<Result<Bootstrap>>
  updateSettings(patch: SettingsPatch): Promise<Result<SettingsUpdateResult>>
  setSecret(provider: SecretProvider, key: string): Promise<Result<SecretStatus>>
  clearSecret(provider: SecretProvider): Promise<Result<SecretStatus>>
  listModels(provider: AIProvider): Promise<Result<ModelCatalogItem[]>>
  dictationCommand(action: DictationCommand): Promise<Result<DictationState>>
  syncDictationState(): Promise<Result<DictationState>>
  recorderComplete(payload: RecorderCompletePayload): Promise<Result<void>>
  recorderFailed(payload: RecorderFailedPayload): Promise<Result<void>>
  listHistory(): Promise<HistoryEntry[]>
  deleteHistoryEntry(id: string): Promise<Result<void>>
  clearHistory(): Promise<Result<void>>
  recleanHistoryEntry(id: string, mode: CleanupMode): Promise<Result<HistoryEntry>>
  copyText(text: string): Promise<Result<void>>
  onDictationState(listener: (state: DictationState) => void): () => void
  onBootstrapChanged(listener: (bootstrap: Bootstrap) => void): () => void
  onNavigate(listener: (view: DashboardView) => void): () => void
}

export const FLOW_API_METHOD_NAMES = [
  'getBootstrap',
  'updateSettings',
  'setSecret',
  'clearSecret',
  'listModels',
  'dictationCommand',
  'syncDictationState',
  'recorderComplete',
  'recorderFailed',
  'listHistory',
  'deleteHistoryEntry',
  'clearHistory',
  'recleanHistoryEntry',
  'copyText',
  'onDictationState',
  'onBootstrapChanged',
  'onNavigate'
] as const satisfies readonly (keyof FlowApi)[]

export function createFlowApi(ipc: IpcRendererLike): FlowApi {
  function invokeResult<T>(channel: string, ...args: unknown[]): Promise<Result<T>> {
    return ipc.invoke(channel, ...args) as Promise<Result<T>>
  }

  function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
    const wrapped = (_event: unknown, payload: unknown): void => {
      listener(payload as T)
    }
    ipc.on(channel, wrapped)
    return () => {
      ipc.removeListener(channel, wrapped)
    }
  }

  return {
    getBootstrap: () => invokeResult<Bootstrap>(IPC_CHANNELS.getBootstrap),
    updateSettings: (patch) => invokeResult<SettingsUpdateResult>(IPC_CHANNELS.updateSettings, patch),
    setSecret: (provider, key) => invokeResult<SecretStatus>(IPC_CHANNELS.setSecret, provider, key),
    clearSecret: (provider) => invokeResult<SecretStatus>(IPC_CHANNELS.clearSecret, provider),
    listModels: (provider) => invokeResult<ModelCatalogItem[]>(IPC_CHANNELS.listModels, provider),
    dictationCommand: (action) => invokeResult<DictationState>(IPC_CHANNELS.dictationCommand, action),
    syncDictationState: () => invokeResult<DictationState>(IPC_CHANNELS.syncDictationState),
    recorderComplete: (payload) => invokeResult<void>(IPC_CHANNELS.recorderComplete, payload),
    recorderFailed: (payload) => invokeResult<void>(IPC_CHANNELS.recorderFailed, payload),
    listHistory: () => ipc.invoke(IPC_CHANNELS.listHistory) as Promise<HistoryEntry[]>,
    deleteHistoryEntry: (id) => invokeResult<void>(IPC_CHANNELS.deleteHistoryEntry, id),
    clearHistory: () => invokeResult<void>(IPC_CHANNELS.clearHistory),
    recleanHistoryEntry: (id, mode) =>
      invokeResult<HistoryEntry>(IPC_CHANNELS.recleanHistoryEntry, id, mode),
    copyText: (text) => invokeResult<void>(IPC_CHANNELS.copyText, text),
    onDictationState: (listener) => subscribe(IPC_CHANNELS.dictationState, listener),
    onBootstrapChanged: (listener) => subscribe(IPC_CHANNELS.bootstrapChanged, listener),
    onNavigate: (listener) => subscribe(IPC_CHANNELS.navigate, listener)
  }
}
