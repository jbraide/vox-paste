import { describe, expect, it } from 'vitest'
import { InputService } from '../src/main/input/input-service'
import {
  acceleratorToGtkBinding,
  buildToggleCommand,
  CUSTOM_KEYBINDING_SCHEMA_PREFIX,
  CUSTOM_SHORTCUTS_SCHEMA,
  DESKTOP_SHORTCUT_NAME,
  DESKTOP_SHORTCUT_PATH,
  DesktopShortcutBackend,
  FallbackInputBackend,
  parseStringListVariant,
  quoteShellArg,
  type GsettingsResult,
  type GsettingsRunner
} from '../src/main/input/desktop-shortcut'
import type { InputBackend, RegistrationResult } from '../src/main/input/types'

describe('acceleratorToGtkBinding', () => {
  it('converts Electron accelerators to GTK bindings', () => {
    expect(acceleratorToGtkBinding('CommandOrControl+Shift+Space')).toBe(
      '<Control><Shift>space'
    )
    expect(acceleratorToGtkBinding('Ctrl+Alt+T')).toBe('<Control><Alt>t')
    expect(acceleratorToGtkBinding('Super+F9')).toBe('<Super>F9')
    expect(acceleratorToGtkBinding('Alt+,')).toBe('<Alt>comma')
    expect(acceleratorToGtkBinding('Ctrl+Shift+.' )).toBe('<Control><Shift>period')
    expect(acceleratorToGtkBinding('Ctrl+Num5')).toBe('<Control>KP_5')
  })

  it('rejects shortcuts that need a modifier or an unknown key', () => {
    expect(acceleratorToGtkBinding('A')).toBeNull()
    expect(acceleratorToGtkBinding('Ctrl')).toBeNull()
    expect(acceleratorToGtkBinding('Ctrl+NoSuchKey')).toBeNull()
    expect(acceleratorToGtkBinding('Hyper+A')).toBeNull()
    expect(acceleratorToGtkBinding('Control+')).toBeNull()
  })
})

describe('toggle command', () => {
  it('quotes paths with spaces and single quotes', () => {
    expect(quoteShellArg('/home/joe/app')).toBe('/home/joe/app')
    expect(quoteShellArg('/home/joe/My Apps/app')).toBe("'/home/joe/My Apps/app'")
    expect(quoteShellArg("it's")).toBe("'it'\\''s'")
  })

  it('builds a command for packaged and unpackaged runs', () => {
    expect(
      buildToggleCommand({
        executablePath: '/home/joe/My Apps/vox-paste',
        args: ['--no-sandbox', '--toggle']
      })
    ).toBe("'/home/joe/My Apps/vox-paste' --no-sandbox --toggle")

    expect(
      buildToggleCommand({
        executablePath: '/usr/lib/electron/electron',
        appPath: '/home/joe/My Apps/app',
        args: ['--no-sandbox', '--toggle']
      })
    ).toBe("/usr/lib/electron/electron --no-sandbox --toggle '/home/joe/My Apps/app'")
  })
})

describe('parseStringListVariant', () => {
  it('reads empty and non-empty string lists', () => {
    expect(parseStringListVariant('@as []')).toEqual([])
    expect(parseStringListVariant("['/a/', '/b/c/']")).toEqual(['/a/', '/b/c/'])
    expect(parseStringListVariant("['it\\'s']")).toEqual(["it's"])
  })
})

class FakeGsettings {
  calls: string[][] = []
  list: string[] = []
  failOn: string | null = null

  run: GsettingsRunner = async (args): Promise<GsettingsResult> => {
    const call = [...args]
    this.calls.push(call)
    if (this.failOn !== null && call[0] === this.failOn) {
      return { ok: false, stdout: '' }
    }
    if (call[0] === 'get' && call[1] === CUSTOM_SHORTCUTS_SCHEMA && call[2] === 'custom-keybindings') {
      const value = `[${this.list.map((item) => `'${item}'`).join(', ')}]`
      return { ok: true, stdout: this.list.length === 0 ? '@as []' : value }
    }
    if (call[0] === 'set' && call[1] === CUSTOM_SHORTCUTS_SCHEMA && call[2] === 'custom-keybindings') {
      this.list = parseStringListVariant(call[3] ?? '')
    }
    return { ok: true, stdout: '' }
  }
}

describe('DesktopShortcutBackend', () => {
  it('writes the custom shortcut entry and adds it to the shortcut list', async () => {
    const fake = new FakeGsettings()
    fake.list = ['/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/other/']
    const backend = new DesktopShortcutBackend({
      command: "'/opt/app' --no-sandbox --toggle",
      run: fake.run
    })

    const result = await backend.register('CommandOrControl+Shift+Space', {})

    expect(result).toEqual({ ok: true })
    const entrySchema = `${CUSTOM_KEYBINDING_SCHEMA_PREFIX}:${DESKTOP_SHORTCUT_PATH}`
    expect(fake.calls).toContainEqual(['set', entrySchema, 'name', `'${DESKTOP_SHORTCUT_NAME}'`])
    expect(fake.calls).toContainEqual([
      'set',
      entrySchema,
      'command',
      "'\\'/opt/app\\' --no-sandbox --toggle'"
    ])
    expect(fake.calls).toContainEqual(['set', entrySchema, 'binding', "'<Control><Shift>space'"])
    expect(fake.list).toEqual([
      '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/other/',
      DESKTOP_SHORTCUT_PATH
    ])
  })

  it('removes its entry from the list on unregister and keeps other entries', async () => {
    const fake = new FakeGsettings()
    const other = '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/other/'
    fake.list = [other]
    const backend = new DesktopShortcutBackend({ command: 'app --toggle', run: fake.run })
    await backend.register('Ctrl+Alt+Space', {})
    expect(fake.list).toContain(DESKTOP_SHORTCUT_PATH)

    backend.unregister()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(fake.list).toEqual([other])
  })

  it('does not add the entry twice when it is already in the list', async () => {
    const fake = new FakeGsettings()
    fake.list = [DESKTOP_SHORTCUT_PATH]
    const backend = new DesktopShortcutBackend({ command: 'app --toggle', run: fake.run })
    await backend.register('Ctrl+Alt+Space', {})
    expect(fake.list).toEqual([DESKTOP_SHORTCUT_PATH])
  })

  it('fails without changing the list when the shortcut cannot be converted', async () => {
    const fake = new FakeGsettings()
    const backend = new DesktopShortcutBackend({ command: 'app --toggle', run: fake.run })
    const result = await backend.register('Ctrl+NoSuchKey', {})
    expect(result.ok).toBe(false)
    expect(fake.calls).toHaveLength(0)
  })

  it('fails when gsettings cannot write the entry', async () => {
    const fake = new FakeGsettings()
    fake.failOn = 'set'
    const backend = new DesktopShortcutBackend({ command: 'app --toggle', run: fake.run })
    const result = await backend.register('Ctrl+Alt+Space', {})
    expect(result.ok).toBe(false)
    expect(fake.list).toEqual([])
  })
})

function fakeBackend(id: string, result: RegistrationResult): InputBackend & { unregistered: number } {
  return {
    id,
    supportsKeyRelease: false,
    unregistered: 0,
    async register() {
      return result
    },
    unregister() {
      this.unregistered += 1
    }
  }
}

describe('FallbackInputBackend', () => {
  it('uses the first backend that registers', async () => {
    const first = fakeBackend('first', { ok: false, reason: 'portal missing' })
    const second = fakeBackend('second', { ok: true })
    const fallback = new FallbackInputBackend([first, second])

    const result = await fallback.register('Ctrl+Alt+Space', {})

    expect(result).toEqual({ ok: true })
    expect(first.unregistered).toBeGreaterThanOrEqual(1)
  })

  it('reports the last reason when every backend fails', async () => {
    const first = fakeBackend('first', { ok: false, reason: 'portal missing' })
    const second = fakeBackend('second', { ok: false, reason: 'gsettings failed' })
    const fallback = new FallbackInputBackend([first, second])

    expect(await fallback.register('Ctrl+Alt+Space', {})).toEqual({
      ok: false,
      reason: 'gsettings failed'
    })
  })

  it('works inside InputService and reports the shortcut as registered', async () => {
    const electron = fakeBackend('electron', { ok: false, reason: 'portal missing' })
    const desktop = fakeBackend('desktop', { ok: true })
    const service = new InputService({
      toggleBackend: new FallbackInputBackend([electron, desktop])
    })

    const state = await service.configure({ hotkey: 'Ctrl+Alt+Space', activationMode: 'toggle' })

    expect(state.hotkeyRegistered).toBe(true)
    expect(state.hotkeyDetail).toBe('Shortcut registered.')
  })
})
