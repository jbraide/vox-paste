import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createLinuxPasteAdapters,
  isExecutableOnPath
} from '../src/main/insertion/paste-adapters'
import type { CommandRunner } from '../src/main/insertion/types'

const tempDirs: string[] = []

function makeBinDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'flow-paste-bin-'))
  tempDirs.push(dir)
  return dir
}

function addCommand(dir: string, name: string, executable = true): string {
  const file = join(dir, name)
  writeFileSync(file, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  chmodSync(file, executable ? 0o755 : 0o644)
  return file
}

interface RecordedCall {
  command: string
  args: readonly string[]
}

function makeRunner(result: { ok: boolean; reason?: string } = { ok: true }): {
  calls: RecordedCall[]
  run: CommandRunner
} {
  const calls: RecordedCall[] = []
  return {
    calls,
    run: async (command, args) => {
      calls.push({ command, args })
      return result
    }
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('isExecutableOnPath', () => {
  it('finds an executable on PATH and ignores empty or missing entries', () => {
    const bin = makeBinDir()
    addCommand(bin, 'wtype')

    expect(isExecutableOnPath('wtype', `/missing/dir::${bin}`)).toBe(true)
    expect(isExecutableOnPath('wtype', bin)).toBe(true)
  })

  it('rejects missing, non-executable, and path-like command names', () => {
    const bin = makeBinDir()
    addCommand(bin, 'xdotool', false)

    expect(isExecutableOnPath('xdotool', bin)).toBe(false)
    expect(isExecutableOnPath('ydotool', bin)).toBe(false)
    expect(isExecutableOnPath('wtype', undefined)).toBe(false)
    expect(isExecutableOnPath('wtype', '')).toBe(false)
    expect(isExecutableOnPath('/usr/bin/wtype', bin)).toBe(false)
    expect(isExecutableOnPath('../wtype', bin)).toBe(false)
  })
})

describe('createLinuxPasteAdapters', () => {
  it('offers adapters in ydotool, wtype, xdotool order', () => {
    const adapters = createLinuxPasteAdapters({
      env: { PATH: '' },
      runCommand: makeRunner().run
    })

    expect(adapters.map((adapter) => adapter.id)).toEqual(['ydotool', 'wtype', 'xdotool'])
  })

  it('checks both the helper binary and its display environment', async () => {
    const bin = makeBinDir()
    addCommand(bin, 'wtype')
    addCommand(bin, 'ydotool')
    addCommand(bin, 'xdotool')

    const full = createLinuxPasteAdapters({
      env: { PATH: bin, WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' },
      runCommand: makeRunner().run,
      canUseUinput: () => true
    })
    expect(await Promise.all(full.map((adapter) => adapter.probe()))).toEqual([true, true, true])

    const noUinput = createLinuxPasteAdapters({
      env: { PATH: bin, WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' },
      runCommand: makeRunner().run,
      canUseUinput: () => false
    })
    expect(await Promise.all(noUinput.map((adapter) => adapter.probe()))).toEqual([false, true, true])

    const waylandOnly = createLinuxPasteAdapters({
      env: { PATH: bin, WAYLAND_DISPLAY: 'wayland-0' },
      runCommand: makeRunner().run,
      canUseUinput: () => true
    })
    expect(await Promise.all(waylandOnly.map((adapter) => adapter.probe()))).toEqual([true, true, false])

    const x11Only = createLinuxPasteAdapters({
      env: { PATH: bin, DISPLAY: ':0' },
      runCommand: makeRunner().run,
      canUseUinput: () => true
    })
    expect(await Promise.all(x11Only.map((adapter) => adapter.probe()))).toEqual([true, false, true])

    const empty = createLinuxPasteAdapters({
      env: { PATH: makeBinDir() },
      runCommand: makeRunner().run,
      canUseUinput: () => true
    })
    expect(await Promise.all(empty.map((adapter) => adapter.probe()))).toEqual([false, false, false])
  })

  it('runs fixed, shell-free paste commands for each adapter', async () => {
    const bin = makeBinDir()
    addCommand(bin, 'wtype')
    addCommand(bin, 'ydotool')
    addCommand(bin, 'xdotool')
    const runner = makeRunner()
    const adapters = createLinuxPasteAdapters({
      env: { PATH: bin, WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' },
      runCommand: runner.run,
      canUseUinput: () => true
    })

    for (const adapter of adapters) {
      expect(await adapter.paste()).toEqual({ ok: true })
    }

    expect(runner.calls).toEqual([
      { command: 'ydotool', args: ['key', 'ctrl+v'] },
      { command: 'wtype', args: ['-M', 'ctrl', '-k', 'v', '-m', 'ctrl'] },
      { command: 'xdotool', args: ['key', '--clearmodifiers', 'ctrl+v'] }
    ])
  })

  it('falls back to legacy ydotool key codes when key names fail', async () => {
    const bin = makeBinDir()
    addCommand(bin, 'ydotool')
    const calls: RecordedCall[] = []
    const adapters = createLinuxPasteAdapters({
      env: { PATH: bin },
      runCommand: async (command, args) => {
        calls.push({ command, args })
        return args[1] === 'ctrl+v' && calls.length === 1
          ? { ok: false, reason: 'unknown key name' }
          : { ok: true }
      },
      canUseUinput: () => true
    })

    expect(await adapters[0]!.paste()).toEqual({ ok: true })
    expect(calls).toEqual([
      { command: 'ydotool', args: ['key', 'ctrl+v'] },
      { command: 'ydotool', args: ['key', '29:1', '47:1', '47:0', '29:0'] }
    ])
  })

  it('does not run a helper when its probe fails', async () => {
    const runner = makeRunner()
    const adapters = createLinuxPasteAdapters({
      env: { PATH: makeBinDir() },
      runCommand: runner.run
    })

    for (const adapter of adapters) {
      const result = await adapter.paste()
      expect(result.ok).toBe(false)
      expect(result.reason).toContain('not available')
    }
    expect(runner.calls).toHaveLength(0)
  })

  it('returns a classified failure when a helper command fails or throws', async () => {
    const bin = makeBinDir()
    addCommand(bin, 'ydotool')
    addCommand(bin, 'wtype')
    addCommand(bin, 'xdotool')

    const failing = createLinuxPasteAdapters({
      env: { PATH: bin, WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' },
      runCommand: makeRunner({ ok: false, reason: 'Paste command failed or timed out.' }).run,
      canUseUinput: () => true
    })
    const failed = await failing[0]!.paste()
    expect(failed).toEqual({ ok: false, reason: 'Paste command failed or timed out.' })

    const throwing = createLinuxPasteAdapters({
      env: { PATH: bin, WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' },
      runCommand: async () => {
        throw new Error('spawn failed')
      },
      canUseUinput: () => true
    })
    const thrown = await throwing[2]!.paste()
    expect(thrown.ok).toBe(false)
    expect(thrown.reason).toContain('could not send the paste shortcut')
  })
})
