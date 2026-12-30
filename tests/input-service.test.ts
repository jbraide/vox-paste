import { describe, expect, it } from 'vitest'
import { ElectronGlobalShortcutBackend } from '../src/main/input/electron-backend'
import { InputService } from '../src/main/input/input-service'
import type { InputBackend, RegistrationResult, ShortcutHandlers } from '../src/main/input/types'

type RegisterBehavior = RegistrationResult | (() => RegistrationResult)

class FakeBackend implements InputBackend {
  readonly registerCalls: Array<{ shortcut: string; handlers: ShortcutHandlers }> = []
  unregisterCount = 0

  constructor(
    readonly id: string,
    readonly supportsKeyRelease: boolean,
    private behavior: RegisterBehavior = { ok: true }
  ) {}

  register(shortcut: string, handlers: ShortcutHandlers): RegistrationResult {
    this.registerCalls.push({ shortcut, handlers })
    return typeof this.behavior === 'function' ? this.behavior() : this.behavior
  }

  unregister(): void {
    this.unregisterCount += 1
  }

  latestHandlers(): ShortcutHandlers | undefined {
    return this.registerCalls.at(-1)?.handlers
  }
}

class FakeGlobalShortcut {
  registered = new Set<string>()
  registerResult = true
  reportRegistered = true
  registerCalls = 0
  unregistered: string[] = []
  callbacks = new Map<string, () => void>()

  register(accelerator: string, callback: () => void): boolean {
    this.registerCalls += 1
    if (!this.registerResult) {
      return false
    }
    if (this.reportRegistered) {
      this.registered.add(accelerator)
      this.callbacks.set(accelerator, callback)
    }
    return true
  }

  isRegistered(accelerator: string): boolean {
    return this.registered.has(accelerator)
  }

  unregister(accelerator: string): void {
    this.unregistered.push(accelerator)
    this.registered.delete(accelerator)
    this.callbacks.delete(accelerator)
  }

  press(accelerator: string): void {
    this.callbacks.get(accelerator)?.()
  }
}

describe('ElectronGlobalShortcutBackend', () => {
  it('registers a toggle shortcut and forwards activations', async () => {
    const shortcuts = new FakeGlobalShortcut()
    const backend = new ElectronGlobalShortcutBackend(shortcuts)
    let toggles = 0

    const result = await backend.register('Ctrl+Shift+Space', { onToggle: () => (toggles += 1) })

    expect(result).toEqual({ ok: true })
    expect(backend.supportsKeyRelease).toBe(false)
    expect(shortcuts.registered.has('Ctrl+Shift+Space')).toBe(true)

    shortcuts.press('Ctrl+Shift+Space')
    expect(toggles).toBe(1)

    backend.unregister()
    expect(shortcuts.registered.has('Ctrl+Shift+Space')).toBe(false)
    expect(shortcuts.unregistered).toEqual(['Ctrl+Shift+Space'])
  })

  it('returns a clear failure when the desktop refuses the shortcut', async () => {
    const shortcuts = new FakeGlobalShortcut()
    shortcuts.registerResult = false
    const backend = new ElectronGlobalShortcutBackend(shortcuts)
    let toggles = 0

    const result = await backend.register('Ctrl+Shift+Space', { onToggle: () => (toggles += 1) })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toContain('did not accept the shortcut')
      expect(result.reason).toContain('Wayland')
    }
    expect(toggles).toBe(0)
  })

  it('treats a registration that is not reported as registered as a failure', async () => {
    const shortcuts = new FakeGlobalShortcut()
    shortcuts.reportRegistered = false
    const backend = new ElectronGlobalShortcutBackend(shortcuts)

    const result = await backend.register('Ctrl+Shift+Space', {})

    expect(result.ok).toBe(false)
    expect(shortcuts.unregistered).toEqual(['Ctrl+Shift+Space'])
  })

  it('rejects before calling Electron when the portal preflight says shortcuts are unavailable', async () => {
    const shortcuts = new FakeGlobalShortcut()
    const backend = new ElectronGlobalShortcutBackend(shortcuts, async () => ({
      supported: false,
      reason: 'This Wayland desktop does not offer the GlobalShortcuts portal.'
    }))

    const result = await backend.register('Ctrl+Shift+Space', {})

    expect(result).toEqual({
      ok: false,
      reason: 'This Wayland desktop does not offer the GlobalShortcuts portal.'
    })
    expect(shortcuts.registerCalls).toBe(0)
  })

  it('lets Electron decide when the portal preflight is unknown or throws', async () => {
    const shortcuts = new FakeGlobalShortcut()
    const unknownBackend = new ElectronGlobalShortcutBackend(shortcuts, async () => ({ supported: null }))
    const throwingBackend = new ElectronGlobalShortcutBackend(shortcuts, async () => {
      throw new Error('preflight failed')
    })

    expect(await unknownBackend.register('Ctrl+Shift+Space', {})).toEqual({ ok: true })
    expect(await throwingBackend.register('Ctrl+Shift+Space', {})).toEqual({ ok: true })
    expect(shortcuts.registerCalls).toBe(2)
  })
})

describe('InputService', () => {
  it('registers toggle mode and forwards toggle events', async () => {
    const toggle = new FakeBackend('electron-global-shortcut', false)
    let toggles = 0
    const service = new InputService({
      toggleBackend: toggle,
      onToggle: () => (toggles += 1)
    })

    const state = await service.configure({ hotkey: ' Ctrl+Shift+Space ', activationMode: 'toggle' })

    expect(state).toMatchObject({
      hotkey: 'Ctrl+Shift+Space',
      activationMode: 'toggle',
      requestedMode: 'toggle',
      hotkeyRegistered: true,
      holdToTalkAvailable: false,
      hotkeyDetail: 'Shortcut registered.'
    })
    expect(toggle.registerCalls).toHaveLength(1)
    expect(toggle.registerCalls[0]?.shortcut).toBe('Ctrl+Shift+Space')

    toggle.latestHandlers()?.onToggle?.()
    expect(toggles).toBe(1)
  })

  it('falls back to toggle with an explanation when hold mode is requested without a release backend', async () => {
    const toggle = new FakeBackend('electron-global-shortcut', false)
    let toggles = 0
    const service = new InputService({
      toggleBackend: toggle,
      onToggle: () => (toggles += 1)
    })

    const state = await service.configure({ hotkey: 'Ctrl+Shift+Space', activationMode: 'hold' })

    expect(state.activationMode).toBe('toggle')
    expect(state.requestedMode).toBe('hold')
    expect(state.hotkeyRegistered).toBe(true)
    expect(state.holdToTalkAvailable).toBe(false)
    expect(state.hotkeyDetail).toContain('Hold-to-talk is not available')
    expect(state.hotkeyDetail).toContain('Toggle mode is active')
    expect(toggle.registerCalls).toHaveLength(1)

    toggle.latestHandlers()?.onToggle?.()
    expect(toggles).toBe(1)
  })

  it('uses a release-capable backend for hold-to-talk when one is supplied', async () => {
    const toggle = new FakeBackend('toggle', false)
    const hold = new FakeBackend('hold', true)
    const events: string[] = []
    const service = new InputService({
      toggleBackend: toggle,
      holdBackend: hold,
      onPress: () => events.push('press'),
      onRelease: () => events.push('release'),
      onToggle: () => events.push('toggle')
    })

    const state = await service.configure({ hotkey: 'Alt+Space', activationMode: 'hold' })

    expect(state).toMatchObject({
      activationMode: 'hold',
      requestedMode: 'hold',
      hotkeyRegistered: true,
      holdToTalkAvailable: true,
      hotkeyDetail: 'Hold-to-talk shortcut registered.'
    })
    expect(toggle.registerCalls).toHaveLength(0)
    expect(hold.registerCalls).toHaveLength(1)

    hold.latestHandlers()?.onPress?.()
    hold.latestHandlers()?.onRelease?.()
    hold.latestHandlers()?.onToggle?.()
    expect(events).toEqual(['press', 'release'])
  })

  it('falls back to toggle when the hold backend fails to register', async () => {
    const toggle = new FakeBackend('toggle', false)
    const hold = new FakeBackend('hold', true, { ok: false, reason: 'Hold shortcut is already taken' })
    const service = new InputService({ toggleBackend: toggle, holdBackend: hold })

    const state = await service.configure({ hotkey: 'Alt+Space', activationMode: 'hold' })

    expect(state.activationMode).toBe('toggle')
    expect(state.hotkeyRegistered).toBe(true)
    expect(state.holdToTalkAvailable).toBe(true)
    expect(state.hotkeyDetail).toContain('Hold-to-talk could not be registered')
    expect(state.hotkeyDetail).toContain('Hold shortcut is already taken')
    expect(state.hotkeyDetail).toContain('Toggle mode is active')
    expect(toggle.registerCalls).toHaveLength(1)
    expect(hold.unregisterCount).toBeGreaterThanOrEqual(1)
  })

  it('reports failure when the toggle shortcut cannot register', async () => {
    const toggle = new FakeBackend('toggle', false, {
      ok: false,
      reason: 'The desktop did not accept the shortcut'
    })
    const service = new InputService({ toggleBackend: toggle })

    const state = await service.configure({ hotkey: 'Ctrl+Shift+Space', activationMode: 'toggle' })

    expect(state.hotkeyRegistered).toBe(false)
    expect(state.activationMode).toBe('toggle')
    expect(state.hotkeyDetail).toContain('Shortcut could not be registered')
    expect(state.hotkeyDetail).toContain('did not accept the shortcut')
    expect(state.hotkeyDetail).toContain('tray or dashboard controls')
    expect(toggle.unregisterCount).toBe(1)
  })

  it('reports both failures when hold and toggle registration fail', async () => {
    const toggle = new FakeBackend('toggle', false, { ok: false, reason: 'Toggle refused' })
    const hold = new FakeBackend('hold', true, { ok: false, reason: 'Hold refused' })
    const service = new InputService({ toggleBackend: toggle, holdBackend: hold })

    const state = await service.configure({ hotkey: 'Alt+Space', activationMode: 'hold' })

    expect(state.hotkeyRegistered).toBe(false)
    expect(state.activationMode).toBe('toggle')
    expect(state.hotkeyDetail).toContain('Hold-to-talk could not be registered')
    expect(state.hotkeyDetail).toContain('Hold refused')
    expect(state.hotkeyDetail).toContain('Toggle shortcut also failed')
    expect(state.hotkeyDetail).toContain('Toggle refused')
    expect(state.hotkeyDetail).toContain('tray or dashboard controls')
  })

  it('treats a thrown registration error as a failed toggle shortcut', async () => {
    const throwingBackend = new FakeBackend('toggle', false, () => {
      throw new Error('backend exploded')
    })
    const service = new InputService({ toggleBackend: throwingBackend })

    const state = await service.configure({ hotkey: 'Ctrl+Shift+Space', activationMode: 'toggle' })

    expect(state.hotkeyRegistered).toBe(false)
    expect(state.hotkeyDetail).toContain('input backend reported an error')
    expect(service.getCapabilities()).toEqual({
      hotkeyRegistered: false,
      hotkeyDetail: state.hotkeyDetail,
      holdToTalkAvailable: false
    })
  })

  it('unregisters the old backend before registering a new configuration', async () => {
    const toggle = new FakeBackend('toggle', false)
    const hold = new FakeBackend('hold', true)
    const service = new InputService({ toggleBackend: toggle, holdBackend: hold })

    await service.configure({ hotkey: 'Alt+Space', activationMode: 'hold' })
    const state = await service.configure({ hotkey: 'Ctrl+Alt+D', activationMode: 'toggle' })

    expect(hold.unregisterCount).toBe(1)
    expect(toggle.registerCalls.at(-1)?.shortcut).toBe('Ctrl+Alt+D')
    expect(state.hotkeyRegistered).toBe(true)
    expect(state.activationMode).toBe('toggle')
  })

  it('clears the registered state when unregistered', async () => {
    const toggle = new FakeBackend('toggle', false)
    const service = new InputService({ toggleBackend: toggle })

    await service.configure({ hotkey: 'Ctrl+Shift+Space', activationMode: 'toggle' })
    await service.unregister()

    const state = service.getState()
    expect(toggle.unregisterCount).toBe(1)
    expect(state.hotkeyRegistered).toBe(false)
    expect(state.hotkeyDetail).toContain('Shortcut is not registered')
  })
})
