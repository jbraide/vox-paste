import type { ActivationMode } from '../../shared/types'
import type {
  InputBackend,
  InputCapabilities,
  InputServiceState,
  RegistrationResult,
  ShortcutHandlers
} from './types'

export interface InputServiceOptions extends ShortcutHandlers {
  toggleBackend: InputBackend
  /** Optional release-capable backend. Task 2.1 found none on this Wayland session. */
  holdBackend?: InputBackend | null
}

export interface InputConfiguration {
  hotkey: string
  activationMode: ActivationMode
}

const HOLD_UNAVAILABLE_DETAIL =
  'Hold-to-talk is not available on this desktop. Toggle mode is active instead.'
const NOT_REGISTERED_DETAIL =
  'Use the tray or dashboard controls to start dictation until a shortcut is available.'
const MAX_REASON_LENGTH = 240

function sentence(value: string, fallback: string): string {
  const cleaned = value.trim().slice(0, MAX_REASON_LENGTH)
  if (cleaned.length === 0) {
    return fallback
  }
  return /[.!?]$/.test(cleaned) ? cleaned : `${cleaned}.`
}

/**
 * Chooses and registers the input backend for the current settings.
 * Toggle mode is the guaranteed path. Hold mode is used only when a backend
 * reports release events and registers successfully; otherwise the service
 * falls back to toggle and explains why.
 */
export class InputService {
  private readonly toggleBackend: InputBackend
  private readonly holdBackend: InputBackend | null
  private readonly onToggle?: () => void
  private readonly onPress?: () => void
  private readonly onRelease?: () => void

  private registeredBackend: InputBackend | null = null
  private queue: Promise<void> = Promise.resolve()
  private state: InputServiceState

  constructor(options: InputServiceOptions) {
    this.toggleBackend = options.toggleBackend
    this.holdBackend = options.holdBackend ?? null
    this.onToggle = options.onToggle
    this.onPress = options.onPress
    this.onRelease = options.onRelease

    this.state = {
      hotkey: '',
      activationMode: 'toggle',
      requestedMode: 'toggle',
      hotkeyRegistered: false,
      holdToTalkAvailable: this.holdBackend?.supportsKeyRelease === true,
      hotkeyDetail: 'No shortcut has been registered yet.'
    }
  }

  getState(): InputServiceState {
    return { ...this.state }
  }

  getCapabilities(): InputCapabilities {
    return {
      hotkeyRegistered: this.state.hotkeyRegistered,
      hotkeyDetail: this.state.hotkeyDetail,
      holdToTalkAvailable: this.state.holdToTalkAvailable
    }
  }

  configure(configuration: InputConfiguration): Promise<InputServiceState> {
    return this.enqueue(() => this.configureNow(configuration))
  }

  unregister(): Promise<void> {
    return this.enqueue(async () => {
      this.releaseRegisteredBackend()
      this.state = {
        ...this.state,
        hotkeyRegistered: false,
        hotkeyDetail: `Shortcut is not registered. ${NOT_REGISTERED_DETAIL}`
      }
    })
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async configureNow(configuration: InputConfiguration): Promise<InputServiceState> {
    this.releaseRegisteredBackend()

    const hotkey = configuration.hotkey.trim()
    const requestedMode = configuration.activationMode
    const holdAvailable = this.holdBackend?.supportsKeyRelease === true

    let holdFailure: string | null = null

    if (requestedMode === 'hold' && holdAvailable && this.holdBackend !== null) {
      const holdResult = await this.tryRegister(this.holdBackend, hotkey, {
        onPress: () => {
          this.onPress?.()
        },
        onRelease: () => {
          this.onRelease?.()
        }
      })

      if (holdResult.ok) {
        this.state = {
          hotkey,
          activationMode: 'hold',
          requestedMode,
          hotkeyRegistered: true,
          holdToTalkAvailable: true,
          hotkeyDetail: 'Hold-to-talk shortcut registered.'
        }
        return this.getState()
      }

      holdFailure = holdResult.reason
    }

    const toggleResult = await this.tryRegister(this.toggleBackend, hotkey, {
      onToggle: () => {
        this.onToggle?.()
      }
    })

    if (toggleResult.ok) {
      let detail = 'Shortcut registered.'
      if (holdFailure !== null) {
        detail = `Hold-to-talk could not be registered: ${sentence(holdFailure, 'Unknown error.')} Toggle mode is active instead.`
      } else if (requestedMode === 'hold') {
        detail = HOLD_UNAVAILABLE_DETAIL
      }

      this.state = {
        hotkey,
        activationMode: 'toggle',
        requestedMode,
        hotkeyRegistered: true,
        holdToTalkAvailable: holdAvailable,
        hotkeyDetail: detail
      }
      return this.getState()
    }

    const toggleFailure = sentence(toggleResult.reason, 'Shortcut registration failed.')
    let detail: string

    if (holdFailure !== null) {
      detail = `Hold-to-talk could not be registered: ${sentence(holdFailure, 'Unknown error.')} Toggle shortcut also failed: ${toggleFailure} ${NOT_REGISTERED_DETAIL}`
    } else if (requestedMode === 'hold') {
      detail = `${HOLD_UNAVAILABLE_DETAIL} The toggle shortcut also failed: ${toggleFailure} ${NOT_REGISTERED_DETAIL}`
    } else {
      detail = `Shortcut could not be registered: ${toggleFailure} ${NOT_REGISTERED_DETAIL}`
    }

    this.state = {
      hotkey,
      activationMode: 'toggle',
      requestedMode,
      hotkeyRegistered: false,
      holdToTalkAvailable: holdAvailable,
      hotkeyDetail: detail
    }
    return this.getState()
  }

  private async tryRegister(
    backend: InputBackend,
    hotkey: string,
    handlers: ShortcutHandlers
  ): Promise<RegistrationResult> {
    try {
      const result = await backend.register(hotkey, handlers)
      if (!result.ok) {
        this.safeUnregister(backend)
        return {
          ok: false,
          reason: sentence(result.reason, 'The input backend refused the shortcut.')
        }
      }
      this.registeredBackend = backend
      return { ok: true }
    } catch {
      this.safeUnregister(backend)
      return { ok: false, reason: 'The input backend reported an error.' }
    }
  }

  private releaseRegisteredBackend(): void {
    if (this.registeredBackend === null) {
      return
    }
    this.safeUnregister(this.registeredBackend)
    this.registeredBackend = null
  }

  private safeUnregister(backend: InputBackend): void {
    try {
      backend.unregister()
    } catch {
      // Best effort. The service never crashes on backend cleanup.
    }
  }
}
