import type { ActivationMode } from '../../shared/types'

export interface ShortcutHandlers {
  onToggle?: () => void
  onPress?: () => void
  onRelease?: () => void
}

export type RegistrationResult = { ok: true } | { ok: false; reason: string }

export interface InputBackend {
  readonly id: string
  readonly supportsKeyRelease: boolean
  register(
    shortcut: string,
    handlers: ShortcutHandlers
  ): RegistrationResult | Promise<RegistrationResult>
  unregister(): void
}

export interface InputServiceState {
  hotkey: string
  /** Effective input mode. Falls back to toggle when hold mode is not usable. */
  activationMode: ActivationMode
  requestedMode: ActivationMode
  hotkeyRegistered: boolean
  holdToTalkAvailable: boolean
  /** Short user-facing status. Explains hold fallback and registration failures. */
  hotkeyDetail: string
}

export interface InputCapabilities {
  hotkeyRegistered: boolean
  hotkeyDetail: string
  holdToTalkAvailable: boolean
}
