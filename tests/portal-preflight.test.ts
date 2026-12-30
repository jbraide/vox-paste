import { describe, expect, it } from 'vitest'
import {
  GDBUS_INTROSPECT_ARGS,
  createWaylandPortalPreflight,
  type PreflightCommandResult
} from '../src/main/input/portal-preflight'

describe('Wayland portal preflight', () => {
  it('does not run the check outside Linux or outside a Wayland session', async () => {
    const calls: Array<{ command: string; args: readonly string[] }> = []
    const runCommand = async (command: string, args: readonly string[]): Promise<PreflightCommandResult> => {
      calls.push({ command, args })
      return { ok: true, stdout: '' }
    }

    const onMac = createWaylandPortalPreflight({
      platform: 'darwin',
      env: { XDG_SESSION_TYPE: 'wayland' },
      runCommand
    })
    const onX11 = createWaylandPortalPreflight({
      platform: 'linux',
      env: { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' },
      runCommand
    })

    expect(await onMac()).toEqual({ supported: true })
    expect(await onX11()).toEqual({ supported: true })
    expect(calls).toHaveLength(0)
  })

  it('accepts the portal when the GlobalShortcuts interface is exposed', async () => {
    const calls: Array<{ command: string; args: readonly string[] }> = []
    const runCommand = async (command: string, args: readonly string[]): Promise<PreflightCommandResult> => {
      calls.push({ command, args })
      return {
        ok: true,
        stdout: '  interface org.freedesktop.portal.GlobalShortcuts {\n  }\n'
      }
    }
    const preflight = createWaylandPortalPreflight({
      platform: 'linux',
      env: { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' },
      runCommand
    })

    expect(await preflight()).toEqual({ supported: true })
    expect(calls).toEqual([{ command: 'gdbus', args: GDBUS_INTROSPECT_ARGS }])
  })

  it('rejects the shortcut when the portal interface is absent', async () => {
    const preflight = createWaylandPortalPreflight({
      platform: 'linux',
      env: { WAYLAND_DISPLAY: 'wayland-0' },
      runCommand: async () => ({
        ok: true,
        stdout: '  interface org.freedesktop.portal.ScreenCast {\n  }\n'
      })
    })

    const result = await preflight()
    expect(result.supported).toBe(false)
    expect(result.reason).toContain('does not offer the GlobalShortcuts portal')
  })

  it('returns unknown when gdbus is missing, fails, or throws', async () => {
    const base = {
      platform: 'linux' as const,
      env: { XDG_SESSION_TYPE: 'wayland' }
    }
    const failed = createWaylandPortalPreflight({
      ...base,
      runCommand: async () => ({ ok: false, stdout: '' })
    })
    const thrown = createWaylandPortalPreflight({
      ...base,
      runCommand: async () => {
        throw new Error('spawn gdbus ENOENT')
      }
    })

    expect(await failed()).toEqual({ supported: null })
    expect(await thrown()).toEqual({ supported: null })
  })
})
