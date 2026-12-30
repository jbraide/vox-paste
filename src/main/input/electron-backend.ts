import type { ShortcutPreflightResult } from './portal-preflight'
import type { InputBackend, RegistrationResult, ShortcutHandlers } from './types'

export interface GlobalShortcutLike {
  register(accelerator: string, callback: () => void): boolean
  isRegistered(accelerator: string): boolean
  unregister(accelerator: string): void
}

const REGISTRATION_REFUSED =
  'The desktop did not accept the shortcut. It may be in use, or global shortcuts are not available on this Wayland session.'

export type ShortcutPreflight = () =>
  | ShortcutPreflightResult
  | Promise<ShortcutPreflightResult>

/**
 * Toggle-only backend for Electron's globalShortcut. On native Wayland this
 * goes through the XDG GlobalShortcuts portal when the desktop supports it.
 * Electron's API never exposes key-release events, so this backend cannot
 * provide hold-to-talk.
 */
export class ElectronGlobalShortcutBackend implements InputBackend {
  readonly id = 'electron-global-shortcut'
  readonly supportsKeyRelease = false

  private registeredAccelerator: string | null = null

  constructor(
    private readonly shortcuts: GlobalShortcutLike,
    private readonly preflight?: ShortcutPreflight
  ) {}

  async register(shortcut: string, handlers: ShortcutHandlers): Promise<RegistrationResult> {
    try {
      if (this.registeredAccelerator !== null) {
        this.unregister()
      }

      if (this.preflight) {
        let check: ShortcutPreflightResult
        try {
          check = await this.preflight()
        } catch {
          check = { supported: null }
        }

        if (check.supported === false) {
          return {
            ok: false,
            reason: check.reason?.trim() || 'Global shortcuts are not available on this desktop.'
          }
        }
      }

      const accepted = this.shortcuts.register(shortcut, () => {
        handlers.onToggle?.()
      })

      if (!accepted) {
        return { ok: false, reason: REGISTRATION_REFUSED }
      }

      if (!this.shortcuts.isRegistered(shortcut)) {
        this.shortcuts.unregister(shortcut)
        return { ok: false, reason: REGISTRATION_REFUSED }
      }

      this.registeredAccelerator = shortcut
      return { ok: true }
    } catch {
      return { ok: false, reason: 'Shortcut registration failed in the desktop input service.' }
    }
  }

  unregister(): void {
    if (this.registeredAccelerator === null) {
      return
    }

    try {
      this.shortcuts.unregister(this.registeredAccelerator)
    } catch {
      // Best effort. The backend is treated as unregistered either way.
    }
    this.registeredAccelerator = null
  }
}
