import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createDefaultSettings } from '../src/shared/defaults'
import type { PublicSettings } from '../src/shared/types'
import { SettingsStore, SettingsStoreError, type SettingsSideEffects } from '../src/main/storage/settings-store'

const tempDirs: string[] = []

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'flow-settings-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      chmodSync(dir, 0o700)
    } catch {
      // Ignore.
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeEffects(failApply = false): SettingsSideEffects & {
  applied: Array<{ prev: PublicSettings; next: PublicSettings }>
  rolledBack: Array<{ prev: PublicSettings; next: PublicSettings }>
} {
  const applied: Array<{ prev: PublicSettings; next: PublicSettings }> = []
  const rolledBack: Array<{ prev: PublicSettings; next: PublicSettings }> = []
  return {
    applied,
    rolledBack,
    apply: async (prev, next) => {
      applied.push({ prev, next })
      if (failApply) {
        throw new SettingsStoreError('SHORTCUT_UNAVAILABLE', 'Shortcut was refused by the desktop.')
      }
    },
    rollback: async (prev, next) => {
      rolledBack.push({ prev, next })
    }
  }
}

describe('SettingsStore', () => {
  it('loads defaults when no file exists and persists valid patches across restarts', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'settings.json')
    const store = new SettingsStore({ filePath })

    const loaded = await store.load()
    expect(loaded).toEqual({ settings: createDefaultSettings(), recovered: false })

    const saved = await store.update({
      defaultCleanupMode: 'formal',
      automaticPaste: false,
      language: 'en',
      dictionaryTerms: [{ id: 't1', value: ' Kubernetes ' }]
    })
    expect(saved.defaultCleanupMode).toBe('formal')
    expect(saved.dictionaryTerms).toEqual([{ id: 't1', value: 'Kubernetes' }])

    const reloaded = new SettingsStore({ filePath })
    const result = await reloaded.load()
    expect(result.settings).toEqual(saved)
    expect(JSON.parse(readFileSync(filePath, 'utf8')).defaultCleanupMode).toBe('formal')
  })

  it('rejects invalid patches and keeps the previous value', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'settings.json')
    const store = new SettingsStore({ filePath })
    await store.load()
    await store.update({ groqModel: 'whisper-large-v3' })

    await expect(store.update({ hotkey: 'Ctrl+Shift' })).rejects.toMatchObject({
      code: 'SETTINGS_INVALID'
    })
    await expect(store.update({ language: 'xx' })).rejects.toBeInstanceOf(SettingsStoreError)
    await expect(store.update({ unknown: true } as never)).rejects.toMatchObject({
      code: 'SETTINGS_INVALID'
    })

    expect(store.get().hotkey).toBe('CommandOrControl+Shift+Space')
    expect(store.get().groqModel).toBe('whisper-large-v3')
    expect(JSON.parse(readFileSync(filePath, 'utf8')).groqModel).toBe('whisper-large-v3')
  })

  it('runs side effects before persisting and notifies listeners after commit', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'settings.json')
    const store = new SettingsStore({ filePath })
    await store.load()
    const effects = makeEffects()
    const events: Array<{ next: string; prev: string }> = []
    store.subscribe((next, prev) => events.push({ next: next.hotkey, prev: prev.hotkey }))

    await store.update({ hotkey: 'Ctrl+Alt+D' }, effects)

    expect(effects.applied).toHaveLength(1)
    expect(effects.applied[0]?.next.hotkey).toBe('Ctrl+Alt+D')
    expect(effects.applied[0]?.prev.hotkey).toBe('CommandOrControl+Shift+Space')
    expect(effects.rolledBack).toHaveLength(0)
    expect(events).toEqual([{ next: 'Ctrl+Alt+D', prev: 'CommandOrControl+Shift+Space' }])
    expect(JSON.parse(readFileSync(filePath, 'utf8')).hotkey).toBe('Ctrl+Alt+D')
  })

  it('rolls back and keeps the old settings when a side effect fails', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'settings.json')
    const store = new SettingsStore({ filePath })
    await store.load()
    await store.update({ groqModel: 'whisper-large-v3' })
    const before = readFileSync(filePath, 'utf8')
    const effects = makeEffects(true)
    const events: string[] = []
    store.subscribe((next) => events.push(next.hotkey))

    await expect(store.update({ hotkey: 'Ctrl+Alt+D' }, effects)).rejects.toMatchObject({
      code: 'SHORTCUT_UNAVAILABLE',
      message: 'Shortcut was refused by the desktop.'
    })

    expect(effects.rolledBack).toHaveLength(1)
    expect(store.get().hotkey).toBe('CommandOrControl+Shift+Space')
    expect(readFileSync(filePath, 'utf8')).toBe(before)
    expect(events).toEqual([])
  })

  it('rolls back side effects when writing the settings file fails', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'settings.json')
    const store = new SettingsStore({ filePath })
    await store.load()
    const effects = makeEffects()
    chmodSync(dir, 0o500)

    await expect(store.update({ automaticPaste: false }, effects)).rejects.toMatchObject({
      code: 'SETTINGS_SAVE_FAILED'
    })

    expect(effects.applied).toHaveLength(1)
    expect(effects.rolledBack).toHaveLength(1)
    expect(store.get().automaticPaste).toBe(true)
  })

  it('does not run side effects for a no-op patch', async () => {
    const dir = makeDir()
    const store = new SettingsStore({ filePath: join(dir, 'settings.json') })
    await store.load()
    const effects = makeEffects()

    await store.update({ defaultCleanupMode: 'clean' }, effects)

    expect(effects.applied).toHaveLength(0)
    expect(effects.rolledBack).toHaveLength(0)
  })

  it('loads an older settings file with missing and legacy fields without reset', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'settings.json')
    const older = createDefaultSettings() as unknown as Record<string, unknown>
    delete older.launchAtLogin
    older.defaultCleanupMode = 'formal'
    older.livePreview = false
    writeFileSync(filePath, JSON.stringify(older), 'utf8')
    const store = new SettingsStore({ filePath })

    const result = await store.load()

    expect(result.recovered).toBe(false)
    expect(result.settings.defaultCleanupMode).toBe('formal')
    expect(result.settings.launchAtLogin).toBe(false)
    expect('livePreview' in result.settings).toBe(false)
  })

  it('recovers from corrupt files with defaults and a backup', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'settings.json')
    writeFileSync(filePath, '{broken', 'utf8')
    const store = new SettingsStore({ filePath })

    const result = await store.load()

    expect(result.recovered).toBe(true)
    expect(result.backupPath).toContain('.corrupt-')
    expect(result.settings).toEqual(createDefaultSettings())
  })
})
