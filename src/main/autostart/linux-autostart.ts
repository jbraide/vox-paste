import { mkdir, open, rename, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const AUTOSTART_FILE_NAME = 'vox-paste.desktop'

export interface LinuxAutostartOptions {
  executablePath: string
  args?: readonly string[]
  configHome?: string
  env?: NodeJS.ProcessEnv
  fileName?: string
}

/**
 * Quote one argument for the Exec key of a freedesktop desktop entry.
 * Field codes (%) are escaped first. Reserved characters are backslash-escaped
 * inside double quotes.
 */
export function quoteDesktopExecArg(arg: string): string {
  const percentEscaped = arg.replace(/%/g, '%%')
  if (/^[A-Za-z0-9_@+=:,./%-]+$/.test(percentEscaped)) {
    return percentEscaped
  }
  const escaped = percentEscaped.replace(/([\\"`$])/g, '\\$1')
  return `"${escaped}"`
}

export function buildAutostartDesktopEntry(options: {
  executablePath: string
  args?: readonly string[]
}): string {
  const execLine = [options.executablePath, ...(options.args ?? [])]
    .map(quoteDesktopExecArg)
    .join(' ')

  return [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=VoxPaste',
    'Comment=Local desktop dictation',
    `Exec=${execLine}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    'StartupNotify=false',
    ''
  ].join('\n')
}

/**
 * Manages ~/.config/autostart/vox-paste.desktop on Linux.
 * apply(true) creates or updates the entry atomically; apply(false) removes it.
 */
export class LinuxAutostart {
  readonly filePath: string
  private readonly executablePath: string
  private readonly args: readonly string[]

  constructor(options: LinuxAutostartOptions) {
    this.executablePath = options.executablePath
    this.args = options.args ?? []
    const configHome =
      options.configHome ??
      options.env?.['XDG_CONFIG_HOME'] ??
      join(homedir(), '.config')
    this.filePath = join(configHome, 'autostart', options.fileName ?? AUTOSTART_FILE_NAME)
  }

  async isEnabled(): Promise<boolean> {
    try {
      await stat(this.filePath)
      return true
    } catch {
      return false
    }
  }

  async apply(enabled: boolean): Promise<void> {
    if (!enabled) {
      try {
        await rm(this.filePath, { force: true })
      } catch {
        throw new Error('Could not remove the start-on-login entry.')
      }
      return
    }

    const directory = dirname(this.filePath)
    const tempPath = `${this.filePath}.tmp`
    const content = buildAutostartDesktopEntry({
      executablePath: this.executablePath,
      args: this.args
    })

    let handle: Awaited<ReturnType<typeof open>> | null = null
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      handle = await open(tempPath, 'w', 0o600)
      await handle.writeFile(content, 'utf8')
      await handle.sync()
      await handle.close()
      handle = null
      await rename(tempPath, this.filePath)
    } catch {
      if (handle) {
        try {
          await handle.close()
        } catch {
          // Ignore close errors.
        }
      }
      try {
        await rm(tempPath, { force: true })
      } catch {
        // Ignore temp cleanup errors.
      }
      throw new Error('Could not write the start-on-login entry.')
    }
  }
}
