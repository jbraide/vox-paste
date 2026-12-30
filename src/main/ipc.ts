import type { FlowLogger } from './logging/logger'
import type { DictationController } from './services/dictation-controller'
import type { HistoryStore } from './storage/history-store'
import { IPC_CHANNELS } from '../shared/ipc'
import { isCleanupMode } from '../shared/modes'
import { MAX_API_KEY_LENGTH, MAX_COPY_TEXT_LENGTH } from '../shared/defaults'
import {
  isAIProvider,
  isSecretProvider,
  validateRecorderCompletePayload,
  validateRecorderFailedPayload,
  validateSettingsPatch
} from '../shared/validation'
import type {
  AIProvider,
  AppError,
  Bootstrap,
  CleanupMode,
  DictationCommand,
  DictationState,
  ErrorCode,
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

export type IpcHandler = (event: unknown, ...args: unknown[]) => unknown

export interface IpcMainLike {
  handle(channel: string, listener: IpcHandler): void
}

export interface IpcRouterOptions {
  ipcMain: IpcMainLike
  getBootstrap: () => Bootstrap
  updateSettings: (patch: SettingsPatch) => Promise<Result<SettingsUpdateResult>>
  setSecret: (provider: SecretProvider, key: string) => Promise<Result<SecretStatus>>
  clearSecret: (provider: SecretProvider) => Promise<Result<SecretStatus>>
  listModels: (provider: AIProvider) => Promise<Result<ModelCatalogItem[]>>
  controller: Pick<
    DictationController,
    | 'command'
    | 'handleRecorderComplete'
    | 'handleRecorderFailed'
    | 'recleanHistoryEntry'
  >
  history: Pick<HistoryStore, 'list' | 'delete' | 'clear'>
  copyText: (text: string) => Promise<void>
  getDashboardContentsId: () => number | null
  getOverlayContentsId: () => number | null
  syncDictationState: (requester: SenderKind) => DictationState
  logger?: FlowLogger
}

export type SenderKind = 'dashboard' | 'overlay'

const DICTATION_COMMANDS: readonly DictationCommand[] = ['start', 'stop', 'retry', 'discard']

function failure<T>(
  code: ErrorCode,
  message: string,
  retryable = false
): Result<T> {
  return { ok: false, error: { code, message, retryable } satisfies AppError }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function senderIdFromEvent(event: unknown): number | null {
  if (!isRecord(event)) {
    return null
  }
  const sender = event['sender']
  if (!isRecord(sender)) {
    return null
  }
  const id = sender['id']
  return typeof id === 'number' && Number.isInteger(id) ? id : null
}

function isValidHistoryId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 100 &&
    !/[\u0000-\u001f\u007f]/.test(value)
  )
}

/**
 * Registers all fixed IPC handlers. Each handler checks that the sender is the
 * expected window type and validates every payload before touching services.
 */
export class IpcRouter {
  private readonly options: IpcRouterOptions

  constructor(options: IpcRouterOptions) {
    this.options = options
  }

  register(): void {
    const ipc = this.options.ipcMain

    ipc.handle(IPC_CHANNELS.getBootstrap, this.wrap('dashboard', () => {
      return { ok: true, value: this.options.getBootstrap() } satisfies Result<Bootstrap>
    }))

    ipc.handle(IPC_CHANNELS.updateSettings, this.wrap('dashboard', async (_event, ...args) => {
      const validated = validateSettingsPatch(args[0])
      if (!validated.ok) {
        this.options.logger?.warn('ipc_rejected', { outcome: 'invalid_settings' })
        return failure<SettingsUpdateResult>(
          'SETTINGS_INVALID',
          validated.errors[0]?.message ?? 'Settings are invalid.'
        )
      }
      return this.options.updateSettings(validated.value)
    }))

    ipc.handle(IPC_CHANNELS.setSecret, this.wrap('dashboard', async (_event, ...args) => {
      const provider = args[0]
      const key = args[1]
      if (!isSecretProvider(provider)) {
        this.options.logger?.warn('ipc_rejected', { outcome: 'invalid_provider' })
        return failure<SecretStatus>('IPC_INVALID', 'Unknown API key provider.')
      }
      if (
        typeof key !== 'string' ||
        key.trim().length === 0 ||
        key.trim().length > MAX_API_KEY_LENGTH ||
        /[\u0000-\u001f\u007f]/.test(key.trim())
      ) {
        this.options.logger?.warn('ipc_rejected', { outcome: 'invalid_key' })
        return failure<SecretStatus>('IPC_INVALID', 'API key is empty or invalid.')
      }
      return this.options.setSecret(provider, key)
    }))

    ipc.handle(IPC_CHANNELS.clearSecret, this.wrap('dashboard', async (_event, ...args) => {
      const provider = args[0]
      if (!isSecretProvider(provider)) {
        return failure<SecretStatus>('IPC_INVALID', 'Unknown API key provider.')
      }
      return this.options.clearSecret(provider)
    }))

    ipc.handle(IPC_CHANNELS.listModels, this.wrap('dashboard', async (_event, ...args) => {
      const provider = args[0]
      if (!isAIProvider(provider)) {
        this.options.logger?.warn('ipc_rejected', { outcome: 'invalid_provider' })
        return failure<ModelCatalogItem[]>('IPC_INVALID', 'Unknown model provider.')
      }
      return this.options.listModels(provider)
    }))

    ipc.handle(
      IPC_CHANNELS.dictationCommand,
      this.wrap(['dashboard', 'overlay'], async (_event, ...args) => {
        const action = args[0]
        if (typeof action !== 'string' || !DICTATION_COMMANDS.includes(action as DictationCommand)) {
          return failure('IPC_INVALID', 'Unknown dictation command.')
        }
        return this.options.controller.command(action as DictationCommand)
      })
    )

    ipc.handle(
      IPC_CHANNELS.syncDictationState,
      this.wrap(['dashboard', 'overlay'], (event) => {
        const requester = this.senderKind(event)
        if (requester === null) {
          return failure<DictationState>('IPC_INVALID', 'Request is not allowed.')
        }
        return {
          ok: true,
          value: this.options.syncDictationState(requester)
        } satisfies Result<DictationState>
      })
    )

    ipc.handle(
      IPC_CHANNELS.recorderComplete,
      this.wrap('overlay', async (_event, ...args) => {
        const validated = validateRecorderCompletePayload(args[0])
        if (!validated.ok) {
          this.options.logger?.warn('ipc_rejected', { outcome: 'invalid_recorder_complete' })
          return failure<void>(
            'IPC_INVALID',
            validated.errors[0]?.message ?? 'Recording payload is invalid.'
          )
        }
        return this.options.controller.handleRecorderComplete(
          validated.value satisfies RecorderCompletePayload
        )
      })
    )

    ipc.handle(
      IPC_CHANNELS.recorderFailed,
      this.wrap('overlay', async (_event, ...args) => {
        const validated = validateRecorderFailedPayload(args[0])
        if (!validated.ok) {
          this.options.logger?.warn('ipc_rejected', { outcome: 'invalid_recorder_failed' })
          return failure<void>(
            'IPC_INVALID',
            validated.errors[0]?.message ?? 'Recording failure payload is invalid.'
          )
        }
        return this.options.controller.handleRecorderFailed(
          validated.value satisfies RecorderFailedPayload
        )
      })
    )

    ipc.handle(
      IPC_CHANNELS.listHistory,
      this.wrapList('dashboard', () => this.options.history.list())
    )

    ipc.handle(IPC_CHANNELS.deleteHistoryEntry, this.wrap('dashboard', async (_event, ...args) => {
      const id = args[0]
      if (!isValidHistoryId(id)) {
        return failure<void>('IPC_INVALID', 'History entry ID is invalid.')
      }
      try {
        const deleted = await this.options.history.delete(id)
        if (!deleted) {
          return failure<void>('HISTORY_NOT_FOUND', 'History entry not found.')
        }
        this.options.logger?.info('history_updated', { outcome: 'deleted' })
        return { ok: true, value: undefined } satisfies Result<void>
      } catch {
        return failure<void>('HISTORY_WRITE_FAILED', 'Could not update history. Try again.', true)
      }
    }))

    ipc.handle(IPC_CHANNELS.clearHistory, this.wrap('dashboard', async () => {
      try {
        await this.options.history.clear()
        this.options.logger?.info('history_updated', { outcome: 'cleared' })
        return { ok: true, value: undefined } satisfies Result<void>
      } catch {
        return failure<void>('HISTORY_WRITE_FAILED', 'Could not clear history. Try again.', true)
      }
    }))

    ipc.handle(
      IPC_CHANNELS.recleanHistoryEntry,
      this.wrap('dashboard', async (_event, ...args) => {
        const id = args[0]
        const mode = args[1]
        if (!isValidHistoryId(id)) {
          return failure<HistoryEntry>('IPC_INVALID', 'History entry ID is invalid.')
        }
        if (!isCleanupMode(mode)) {
          return failure<HistoryEntry>('IPC_INVALID', 'Cleanup mode is not supported.')
        }
        return this.options.controller.recleanHistoryEntry(id, mode as CleanupMode)
      })
    )

    ipc.handle(
      IPC_CHANNELS.copyText,
      this.wrap(['dashboard', 'overlay'], async (_event, ...args) => {
        const text = args[0]
        if (typeof text !== 'string' || text.length > MAX_COPY_TEXT_LENGTH) {
          return failure<void>('IPC_INVALID', 'Text to copy is invalid or too long.')
        }
        try {
          await this.options.copyText(text)
          return { ok: true, value: undefined } satisfies Result<void>
        } catch {
          return failure<void>(
            'CLIPBOARD_FAILED',
            'Could not copy the text to the clipboard. Try again.',
            true
          )
        }
      })
    )
  }

  private senderKind(event: unknown): SenderKind | null {
    const id = senderIdFromEvent(event)
    if (id === null) {
      return null
    }
    if (id === this.options.getDashboardContentsId()) {
      return 'dashboard'
    }
    if (id === this.options.getOverlayContentsId()) {
      return 'overlay'
    }
    return null
  }

  private isAllowed(kind: SenderKind | readonly SenderKind[], event: unknown): boolean {
    const allowed = Array.isArray(kind) ? kind : [kind as SenderKind]
    const sender = this.senderKind(event)
    return sender !== null && allowed.includes(sender)
  }

  private wrap(
    allowed: SenderKind | readonly SenderKind[],
    handler: (event: unknown, ...args: unknown[]) => unknown
  ): IpcHandler {
    return async (event, ...args) => {
      if (!this.isAllowed(allowed, event)) {
        this.options.logger?.warn('ipc_rejected', { outcome: 'unauthorized_sender' })
        return failure<unknown>('IPC_INVALID', 'Request is not allowed.')
      }
      try {
        return await handler(event, ...args)
      } catch {
        this.options.logger?.warn('ipc_rejected', { outcome: 'handler_error' })
        return failure<unknown>('UNKNOWN', 'The request failed. Try again.', true)
      }
    }
  }

  private wrapList<R>(
    allowed: SenderKind | readonly SenderKind[],
    handler: (event: unknown, ...args: unknown[]) => R
  ): IpcHandler {
    return (event, ...args) => {
      if (!this.isAllowed(allowed, event)) {
        this.options.logger?.warn('ipc_rejected', { outcome: 'unauthorized_sender' })
        return [] as unknown as R
      }
      try {
        return handler(event, ...args)
      } catch {
        this.options.logger?.warn('ipc_rejected', { outcome: 'handler_error' })
        return [] as unknown as R
      }
    }
  }
}

