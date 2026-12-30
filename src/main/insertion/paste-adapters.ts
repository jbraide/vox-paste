import { accessSync, constants, existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import type { CommandRunner, PasteAdapter, PasteResult } from './types'

/**
 * Check whether a command name exists as an executable file on PATH.
 * Command names are fixed constants and must not contain path separators.
 */
export function isExecutableOnPath(
  command: string,
  pathValue: string | undefined
): boolean {
  if (
    pathValue === undefined ||
    command.length === 0 ||
    command.includes('/') ||
    command.includes('\\')
  ) {
    return false
  }

  for (const directory of pathValue.split(delimiter)) {
    if (directory.length === 0) {
      continue
    }
    try {
      accessSync(join(directory, command), constants.X_OK)
      return true
    } catch {
      // Try the next PATH entry.
    }
  }
  return false
}

/**
 * ydotool 0.1.8 writes to /dev/uinput directly when no ydotoold socket is set.
 * Require either a configured socket or write access to /dev/uinput.
 */
export function canUseUinput(env: NodeJS.ProcessEnv): boolean {
  const socket = env['YDOTOOL_SOCKET']?.trim() ?? ''
  if (socket.length > 0) {
    return existsSync(socket)
  }
  try {
    accessSync('/dev/uinput', constants.R_OK | constants.W_OK)
    return true
  } catch {
    return false
  }
}

class CommandPasteAdapter implements PasteAdapter {
  readonly id: PasteAdapter['id']

  private readonly binary: string
  private readonly args: readonly string[]
  private readonly fallbackArgs?: readonly string[]
  private readonly env: NodeJS.ProcessEnv
  private readonly runCommand: CommandRunner
  private readonly requiredEnvKey: 'WAYLAND_DISPLAY' | 'DISPLAY' | null
  private readonly extraProbe?: () => boolean

  constructor(options: {
    id: PasteAdapter['id']
    binary: string
    args: readonly string[]
    fallbackArgs?: readonly string[]
    env: NodeJS.ProcessEnv
    runCommand: CommandRunner
    requiredEnvKey: 'WAYLAND_DISPLAY' | 'DISPLAY' | null
    extraProbe?: () => boolean
  }) {
    this.id = options.id
    this.binary = options.binary
    this.args = options.args
    this.fallbackArgs = options.fallbackArgs
    this.env = options.env
    this.runCommand = options.runCommand
    this.requiredEnvKey = options.requiredEnvKey
    this.extraProbe = options.extraProbe
  }

  async probe(): Promise<boolean> {
    if (this.requiredEnvKey !== null && !this.env[this.requiredEnvKey]) {
      return false
    }
    if (!isExecutableOnPath(this.binary, this.env['PATH'])) {
      return false
    }
    return this.extraProbe ? this.extraProbe() : true
  }

  async paste(): Promise<PasteResult> {
    if (!(await this.probe())) {
      return { ok: false, reason: `${this.id} is not available.` }
    }

    const attempts = this.fallbackArgs ? [this.args, this.fallbackArgs] : [this.args]
    let lastReason = `${this.id} could not send the paste shortcut.`
    for (const args of attempts) {
      try {
        const result = await this.runCommand(this.binary, args)
        if (result.ok) {
          return { ok: true }
        }
        const reason = result.reason?.trim()
        if (reason && reason.length > 0) {
          lastReason = reason.slice(0, 200)
        }
      } catch {
        lastReason = `${this.id} could not send the paste shortcut.`
      }
    }
    return { ok: false, reason: lastReason }
  }
}

/**
 * Linux paste adapters in preference order. Probe only checks that the helper
 * is installed and its display environment exists. A helper can still fail at
 * paste time (for example, a compositor without virtual-keyboard support), and
 * TextInserter then falls back to the clipboard.
 */
export function createLinuxPasteAdapters(options: {
  env?: NodeJS.ProcessEnv
  runCommand: CommandRunner
  canUseUinput?: () => boolean
}): PasteAdapter[] {
  const env = options.env ?? process.env
  const uinputProbe = options.canUseUinput ?? (() => canUseUinput(env))

  return [
    new CommandPasteAdapter({
      id: 'ydotool',
      binary: 'ydotool',
      // ydotool 1.x uses key names. Older 0.1.8 builds take evdev key codes:
      // Left Ctrl = 29, V = 47, with 1 = press and 0 = release.
      args: ['key', 'ctrl+v'],
      fallbackArgs: ['key', '29:1', '47:1', '47:0', '29:0'],
      env,
      runCommand: options.runCommand,
      requiredEnvKey: null,
      extraProbe: uinputProbe
    }),
    new CommandPasteAdapter({
      id: 'wtype',
      binary: 'wtype',
      // wtype needs a compositor with zwp_virtual_keyboard_manager_v1.
      // -k sends a full key press and release for the named key while Ctrl is held.
      args: ['-M', 'ctrl', '-k', 'v', '-m', 'ctrl'],
      env,
      runCommand: options.runCommand,
      requiredEnvKey: 'WAYLAND_DISPLAY'
    }),
    new CommandPasteAdapter({
      id: 'xdotool',
      binary: 'xdotool',
      // Best effort for X11 and XWayland targets only.
      args: ['key', '--clearmodifiers', 'ctrl+v'],
      env,
      runCommand: options.runCommand,
      requiredEnvKey: 'DISPLAY'
    })
  ]
}
