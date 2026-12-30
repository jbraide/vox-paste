import { execFile } from 'node:child_process'

export interface ShortcutPreflightResult {
  /** true = let Electron try, false = definitely unavailable, null = could not check. */
  supported: boolean | null
  reason?: string
}

export interface PreflightCommandResult {
  ok: boolean
  stdout: string
}

export type PreflightCommandRunner = (
  command: string,
  args: readonly string[]
) => Promise<PreflightCommandResult>

export const GDBUS_INTROSPECT_ARGS = [
  'introspect',
  '--session',
  '--dest',
  'org.freedesktop.portal.Desktop',
  '--object-path',
  '/org/freedesktop/portal/desktop'
] as const

const GLOBAL_SHORTCUTS_INTERFACE = 'interface org.freedesktop.portal.GlobalShortcuts'
const GDBUS_TIMEOUT_MS = 1500

const PORTAL_MISSING_REASON =
  'This Wayland desktop does not offer the GlobalShortcuts portal, so Electron cannot bind a global shortcut there.'

export const runGdbusIntrospect: PreflightCommandRunner = (command, args) =>
  new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { encoding: 'utf8', timeout: GDBUS_TIMEOUT_MS, maxBuffer: 256 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve({ ok: false, stdout: '' })
          return
        }
        resolve({ ok: true, stdout: String(stdout) })
      }
    )
  })

/**
 * Electron 45 can return true from globalShortcut.register() on Wayland before
 * the asynchronous portal bind resolves. When the GlobalShortcuts frontend is
 * missing, the bind can never succeed, so this preflight rejects the shortcut
 * instead of reporting a false success.
 *
 * If the check itself cannot run (for example, gdbus is missing), the result is
 * "unknown" and Electron's own return value decides.
 */
export function createWaylandPortalPreflight(options?: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  runCommand?: PreflightCommandRunner
}): () => Promise<ShortcutPreflightResult> {
  const platform = options?.platform ?? process.platform
  const env = options?.env ?? process.env
  const runCommand = options?.runCommand ?? runGdbusIntrospect

  return async () => {
    if (platform !== 'linux') {
      return { supported: true }
    }

    const isWayland =
      env['XDG_SESSION_TYPE']?.toLowerCase() === 'wayland' || Boolean(env['WAYLAND_DISPLAY'])
    if (!isWayland) {
      return { supported: true }
    }

    let result: PreflightCommandResult
    try {
      result = await runCommand('gdbus', GDBUS_INTROSPECT_ARGS)
    } catch {
      return { supported: null }
    }

    if (!result.ok) {
      return { supported: null }
    }

    if (result.stdout.includes(GLOBAL_SHORTCUTS_INTERFACE)) {
      return { supported: true }
    }

    return { supported: false, reason: PORTAL_MISSING_REASON }
  }
}
