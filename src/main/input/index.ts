import { globalShortcut } from 'electron'
import {
  DesktopShortcutBackend,
  FallbackInputBackend,
  TOGGLE_DICTATION_FLAG
} from './desktop-shortcut'
import { ElectronGlobalShortcutBackend } from './electron-backend'
import { InputService } from './input-service'
import { createWaylandPortalPreflight } from './portal-preflight'
import type { InputBackend } from './types'

export {
  acceleratorToGtkBinding,
  buildToggleCommand,
  DesktopShortcutBackend,
  DESKTOP_SHORTCUT_NAME,
  DESKTOP_SHORTCUT_PATH,
  FallbackInputBackend,
  parseStringListVariant,
  quoteShellArg,
  TOGGLE_DICTATION_FLAG
} from './desktop-shortcut'
export { ElectronGlobalShortcutBackend } from './electron-backend'
export { InputService } from './input-service'
export { DUPLICATE_TOGGLE_WINDOW_MS, ToggleDedupe } from './toggle-dedupe'
export {
  createWaylandPortalPreflight,
  GDBUS_INTROSPECT_ARGS,
  runGdbusIntrospect
} from './portal-preflight'
export type { InputConfiguration, InputServiceOptions } from './input-service'
export type {
  DesktopShortcutBackendOptions,
  GsettingsResult,
  GsettingsRunner,
  ToggleCommandOptions
} from './desktop-shortcut'
export type {
  PreflightCommandResult,
  PreflightCommandRunner,
  ShortcutPreflightResult
} from './portal-preflight'
export type {
  InputBackend,
  InputCapabilities,
  InputServiceState,
  RegistrationResult,
  ShortcutHandlers
} from './types'

export interface InputServiceCallbacks {
  onToggle?: () => void
  onPress?: () => void
  onRelease?: () => void
  /**
   * Shell command for a desktop custom shortcut on Linux. When set on Linux,
   * the desktop shortcut is used as a fallback when Electron's global shortcut
   * registration is unavailable (for example without the GlobalShortcuts portal).
   */
  desktopShortcutCommand?: string | null
}

/**
 * Production factory. No release-capable backend exists on this Wayland
 * session after the Task 2.1 probe, so hold mode always falls back to toggle.
 * The portal preflight stops a false "registered" state when the Wayland
 * desktop does not expose GlobalShortcuts. On Linux, a desktop custom
 * shortcut that activates the running app is tried before reporting failure.
 */
export function createInputService(callbacks: InputServiceCallbacks = {}): InputService {
  const { desktopShortcutCommand, ...handlers } = callbacks
  const backends: InputBackend[] = [
    new ElectronGlobalShortcutBackend(globalShortcut, createWaylandPortalPreflight())
  ]
  if (process.platform === 'linux' && desktopShortcutCommand) {
    backends.push(new DesktopShortcutBackend({ command: desktopShortcutCommand }))
  }
  const toggleBackend = backends.length === 1 ? backends[0]! : new FallbackInputBackend(backends)
  return new InputService({
    toggleBackend,
    holdBackend: null,
    ...handlers
  })
}
