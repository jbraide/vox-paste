import { execFile } from 'node:child_process'
import type { InputBackend, RegistrationResult, ShortcutHandlers } from './types'

export const TOGGLE_DICTATION_FLAG = '--toggle'

export const CUSTOM_SHORTCUTS_SCHEMA = 'org.gnome.settings-daemon.plugins.media-keys'
export const CUSTOM_KEYBINDING_SCHEMA_PREFIX =
  'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding'
export const DESKTOP_SHORTCUT_PATH =
  '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/vox-paste/'
export const DESKTOP_SHORTCUT_NAME = 'VoxPaste: toggle dictation'

const MODIFIER_MAP: Readonly<Record<string, string>> = {
  commandorcontrol: '<Control>',
  control: '<Control>',
  ctrl: '<Control>',
  command: '<Control>',
  cmd: '<Control>',
  alt: '<Alt>',
  option: '<Alt>',
  altgr: '<Alt>',
  shift: '<Shift>',
  super: '<Super>',
  meta: '<Super>'
}

const NAMED_KEY_MAP: Readonly<Record<string, string>> = {
  space: 'space',
  tab: 'Tab',
  backspace: 'BackSpace',
  delete: 'Delete',
  insert: 'Insert',
  return: 'Return',
  enter: 'Return',
  esc: 'Escape',
  escape: 'Escape',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'Page_Up',
  pagedown: 'Page_Down',
  plus: 'plus',
  num0: 'KP_0',
  num1: 'KP_1',
  num2: 'KP_2',
  num3: 'KP_3',
  num4: 'KP_4',
  num5: 'KP_5',
  num6: 'KP_6',
  num7: 'KP_7',
  num8: 'KP_8',
  num9: 'KP_9',
  numdec: 'KP_Decimal',
  numadd: 'KP_Add',
  numsub: 'KP_Subtract',
  nummult: 'KP_Multiply',
  numdiv: 'KP_Divide'
}

const PUNCTUATION_KEY_MAP: Readonly<Record<string, string>> = {
  ',': 'comma',
  '.': 'period',
  '/': 'slash',
  ';': 'semicolon',
  "'": 'apostrophe',
  '\\': 'backslash',
  '-': 'minus',
  '=': 'equal',
  '[': 'bracketleft',
  ']': 'bracketright',
  '`': 'grave'
}

const CANNOT_CONVERT_REASON =
  'This shortcut cannot be used as a desktop shortcut. Use modifiers plus a letter, number, F-key, Space, or an arrow key.'

/**
 * Convert an Electron accelerator such as "CommandOrControl+Shift+Space" to
 * the GTK accelerator text used by desktop custom shortcuts, for example
 * "<Control><Shift>space". Returns null when the shortcut cannot be converted.
 */
export function acceleratorToGtkBinding(accelerator: string): string | null {
  const tokens = accelerator.split('+').map((token) => token.trim())
  if (tokens.length < 2 || tokens.some((token) => token.length === 0)) {
    return null
  }

  const keyToken = tokens[tokens.length - 1]!
  let modifiers = ''
  for (const token of tokens.slice(0, -1)) {
    const mapped = MODIFIER_MAP[token.toLowerCase()]
    if (mapped === undefined) {
      return null
    }
    modifiers += mapped
  }

  const lowerKey = keyToken.toLowerCase()
  let key: string | undefined
  if (/^[a-z0-9]$/i.test(keyToken)) {
    key = lowerKey
  } else if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(keyToken)) {
    key = keyToken.toUpperCase()
  } else if (lowerKey in NAMED_KEY_MAP) {
    key = NAMED_KEY_MAP[lowerKey]
  } else if (keyToken in PUNCTUATION_KEY_MAP) {
    key = PUNCTUATION_KEY_MAP[keyToken]
  }

  if (key === undefined) {
    return null
  }
  return `${modifiers}${key}`
}

/** Quote one argument for a shell command line (as parsed by g_shell_parse_argv). */
export function quoteShellArg(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) {
    return value
  }
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export interface ToggleCommandOptions {
  executablePath: string
  /** App directory for unpackaged dev runs. Omit for packaged builds. */
  appPath?: string | null
  args?: readonly string[]
}

/** Build the shell command that the desktop runs when the shortcut is pressed. */
export function buildToggleCommand(options: ToggleCommandOptions): string {
  const parts = [options.executablePath, ...(options.args ?? []), ...(options.appPath ? [options.appPath] : [])]
  return parts.map(quoteShellArg).join(' ')
}

export interface GsettingsResult {
  ok: boolean
  stdout: string
}

export type GsettingsRunner = (args: readonly string[]) => Promise<GsettingsResult>

const GSETTINGS_TIMEOUT_MS = 3000

export const runGsettings: GsettingsRunner = (args) =>
  new Promise((resolve) => {
    execFile(
      'gsettings',
      [...args],
      { encoding: 'utf8', timeout: GSETTINGS_TIMEOUT_MS, maxBuffer: 256 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve({ ok: false, stdout: '' })
          return
        }
        resolve({ ok: true, stdout: String(stdout) })
      }
    )
  })

/** Read the string items of a GVariant string-array value such as "['/a/', '/b/']". */
export function parseStringListVariant(stdout: string): string[] {
  const items: string[] = []
  const pattern = /'((?:[^'\\]|\\.)*)'/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(stdout)) !== null) {
    const raw = match[1] ?? ''
    items.push(raw.replace(/\\(.)/g, '$1'))
  }
  return items
}

function quoteVariantString(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

export interface DesktopShortcutBackendOptions {
  /** Shell command the desktop runs on each shortcut press. */
  command: string
  run?: GsettingsRunner
  path?: string
  name?: string
}

/**
 * Global shortcut backend for Linux desktops that do not offer the
 * GlobalShortcuts portal (for example Pantheon on Wayland). It registers a
 * desktop custom keyboard shortcut through gsettings. The shortcut runs the
 * app binary with the toggle flag, and the running app receives that request
 * through Electron's single-instance channel.
 */
export class DesktopShortcutBackend implements InputBackend {
  readonly id = 'desktop-custom-shortcut'
  readonly supportsKeyRelease = false

  private readonly command: string
  private readonly run: GsettingsRunner
  private readonly path: string
  private readonly name: string
  private registeredBinding: string | null = null
  private queue: Promise<void> = Promise.resolve()

  constructor(options: DesktopShortcutBackendOptions) {
    this.command = options.command
    this.run = options.run ?? runGsettings
    this.path = options.path ?? DESKTOP_SHORTCUT_PATH
    this.name = options.name ?? DESKTOP_SHORTCUT_NAME
  }

  async register(
    shortcut: string,
    _handlers: ShortcutHandlers = {}
  ): Promise<RegistrationResult> {
    await this.queue
    if (this.registeredBinding !== null) {
      this.unregister()
      await this.queue
    }

    const binding = acceleratorToGtkBinding(shortcut)
    if (binding === null) {
      return { ok: false, reason: CANNOT_CONVERT_REASON }
    }

    const entrySchema = `${CUSTOM_KEYBINDING_SCHEMA_PREFIX}:${this.path}`
    const sets: readonly (readonly [string, string])[] = [
      ['name', this.name],
      ['command', this.command],
      ['binding', binding]
    ]
    for (const [key, value] of sets) {
      // gsettings reads the value as a GVariant text, so quote it as a string.
      const result = await this.run(['set', entrySchema, key, quoteVariantString(value)])
      if (!result.ok) {
        return { ok: false, reason: 'The desktop shortcut settings could not be changed.' }
      }
    }

    const current = await this.run(['get', CUSTOM_SHORTCUTS_SCHEMA, 'custom-keybindings'])
    if (!current.ok) {
      return { ok: false, reason: 'The desktop shortcut list could not be read.' }
    }
    const list = parseStringListVariant(current.stdout)
    if (!list.includes(this.path)) {
      list.push(this.path)
    }
    const listValue = `[${list.map(quoteVariantString).join(', ')}]`
    const setList = await this.run([
      'set',
      CUSTOM_SHORTCUTS_SCHEMA,
      'custom-keybindings',
      listValue
    ])
    if (!setList.ok) {
      return { ok: false, reason: 'The desktop shortcut could not be added to the shortcut list.' }
    }

    this.registeredBinding = binding
    return { ok: true }
  }

  unregister(): void {
    if (this.registeredBinding === null) {
      return
    }
    this.registeredBinding = null
    this.queue = this.queue
      .then(() => this.removeFromList())
      .then(
        () => undefined,
        () => undefined
      )
  }

  private async removeFromList(): Promise<void> {
    const current = await this.run(['get', CUSTOM_SHORTCUTS_SCHEMA, 'custom-keybindings'])
    if (!current.ok) {
      return
    }
    const list = parseStringListVariant(current.stdout)
    if (!list.includes(this.path)) {
      return
    }
    const remaining = list.filter((item) => item !== this.path)
    const listValue = `[${remaining.map(quoteVariantString).join(', ')}]`
    await this.run(['set', CUSTOM_SHORTCUTS_SCHEMA, 'custom-keybindings', listValue])
  }
}

/** Try shortcut backends in order and keep the first one that registers. */
export class FallbackInputBackend implements InputBackend {
  readonly id: string
  readonly supportsKeyRelease: boolean

  constructor(private readonly backends: readonly InputBackend[]) {
    this.id = backends.map((backend) => backend.id).join('+')
    this.supportsKeyRelease = backends.some((backend) => backend.supportsKeyRelease)
  }

  async register(shortcut: string, handlers: ShortcutHandlers): Promise<RegistrationResult> {
    this.unregister()
    let lastReason = 'No shortcut backend is available.'
    for (const backend of this.backends) {
      const result = await backend.register(shortcut, handlers)
      if (result.ok) {
        return { ok: true }
      }
      lastReason = result.reason
    }
    return { ok: false, reason: lastReason }
  }

  unregister(): void {
    for (const backend of this.backends) {
      try {
        backend.unregister()
      } catch {
        // Best effort.
      }
    }
  }
}
