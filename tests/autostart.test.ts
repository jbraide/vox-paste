import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AUTOSTART_FILE_NAME,
  LinuxAutostart,
  buildAutostartDesktopEntry,
  quoteDesktopExecArg
} from '../src/main/autostart/linux-autostart'

const tempDirs: string[] = []

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'flow-autostart-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('desktop entry quoting', () => {
  it('keeps safe arguments plain and escapes field codes', () => {
    expect(quoteDesktopExecArg('/usr/bin/vox-paste')).toBe('/usr/bin/vox-paste')
    expect(quoteDesktopExecArg('--hidden')).toBe('--hidden')
    expect(quoteDesktopExecArg('/home/me/100%')).toBe('/home/me/100%%')
  })

  it('quotes spaces and escapes reserved characters', () => {
    expect(quoteDesktopExecArg('/home/me/My App/app')).toBe('"/home/me/My App/app"')
    expect(quoteDesktopExecArg('a"b')).toBe('"a\\"b"')
    expect(quoteDesktopExecArg('a$b`c\\d')).toBe('"a\\$b\\`c\\\\d"')
    expect(quoteDesktopExecArg('50% off')).toBe('"50%% off"')
    expect(quoteDesktopExecArg('')).toBe('""')
  })
})

describe('autostart entry content', () => {
  it('builds a valid desktop entry with a quoted executable path', () => {
    const content = buildAutostartDesktopEntry({
      executablePath: '/home/joseph/My Apps/VoxPaste.AppImage',
      args: ['--hidden']
    })

    expect(content).toContain('[Desktop Entry]')
    expect(content).toContain('Type=Application')
    expect(content).toContain('Name=VoxPaste')
    expect(content).toContain('Exec="/home/joseph/My Apps/VoxPaste.AppImage" --hidden')
    expect(content).toContain('X-GNOME-Autostart-enabled=true')
    expect(content.endsWith('\n')).toBe(true)
  })
})

describe('LinuxAutostart', () => {
  it('creates, updates, and removes the XDG autostart file', async () => {
    const configHome = makeDir()
    const autostart = new LinuxAutostart({
      executablePath: '/opt/My App/vox-paste',
      args: ['--hidden'],
      configHome
    })

    expect(autostart.filePath).toBe(join(configHome, 'autostart', AUTOSTART_FILE_NAME))
    expect(await autostart.isEnabled()).toBe(false)

    await autostart.apply(true)
    expect(await autostart.isEnabled()).toBe(true)
    expect(readFileSync(autostart.filePath, 'utf8')).toContain(
      'Exec="/opt/My App/vox-paste" --hidden'
    )
    expect(readdirSync(join(configHome, 'autostart'))).toEqual([AUTOSTART_FILE_NAME])

    const updated = new LinuxAutostart({
      executablePath: '/opt/New App/vox-paste',
      args: ['--hidden', '--quiet'],
      configHome
    })
    await updated.apply(true)
    const content = readFileSync(autostart.filePath, 'utf8')
    expect(content).toContain('Exec="/opt/New App/vox-paste" --hidden --quiet')
    expect(content).not.toContain('/opt/My App')

    await updated.apply(false)
    expect(await autostart.isEnabled()).toBe(false)
    expect(existsSync(autostart.filePath)).toBe(false)
  })

  it('uses XDG_CONFIG_HOME when configHome is not given', async () => {
    const configHome = makeDir()
    const autostart = new LinuxAutostart({
      executablePath: '/usr/bin/app',
      env: { XDG_CONFIG_HOME: configHome }
    })
    expect(autostart.filePath).toBe(join(configHome, 'autostart', AUTOSTART_FILE_NAME))
  })

  it('reports a write failure instead of claiming success', async () => {
    const dir = makeDir()
    const blocker = join(dir, 'not-a-directory')
    writeFileSync(blocker, 'file', 'utf8')
    const autostart = new LinuxAutostart({
      executablePath: '/usr/bin/app',
      configHome: blocker
    })

    await expect(autostart.apply(true)).rejects.toThrow('Could not write the start-on-login entry')
    expect(await autostart.isEnabled()).toBe(false)
  })
})
