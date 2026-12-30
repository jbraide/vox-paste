import { describe, expect, it } from 'vitest'
import { createFlowApi, FLOW_API_METHOD_NAMES, type IpcRendererLike } from '../src/preload/api'
import { IPC_CHANNELS } from '../src/shared/ipc'
import type { DictationState } from '../src/shared/types'

type Listener = (event: unknown, ...args: unknown[]) => void

class FakeIpcRenderer implements IpcRendererLike {
  readonly invocations: Array<{ channel: string; args: unknown[] }> = []
  readonly listeners = new Map<string, Set<Listener>>()

  invoke = async (channel: string, ...args: unknown[]): Promise<unknown> => {
    this.invocations.push({ channel, args })
    return { ok: true, value: undefined }
  }

  on = (channel: string, listener: Listener): unknown => {
    const set = this.listeners.get(channel) ?? new Set<Listener>()
    set.add(listener)
    this.listeners.set(channel, set)
    return this
  }

  removeListener = (channel: string, listener: Listener): unknown => {
    this.listeners.get(channel)?.delete(listener)
    return this
  }

  emit(channel: string, payload: unknown): void {
    for (const listener of [...(this.listeners.get(channel) ?? [])]) {
      listener({}, payload)
    }
  }

  listenerCount(channel: string): number {
    return this.listeners.get(channel)?.size ?? 0
  }
}

describe('preload API bridge', () => {
  it('exposes only the fixed set of methods', () => {
    const api = createFlowApi(new FakeIpcRenderer())

    expect(Object.keys(api).sort()).toEqual([...FLOW_API_METHOD_NAMES].sort())
    expect(Object.keys(api)).toHaveLength(17)
    expect('send' in api).toBe(false)
    expect('invoke' in api).toBe(false)
  })

  it('uses only fixed channels and passes expected arguments', async () => {
    const ipc = new FakeIpcRenderer()
    const api = createFlowApi(ipc)
    const bytes = new Uint8Array([1, 2, 3])

    await api.getBootstrap()
    await api.updateSettings({ automaticPaste: false })
    await api.setSecret('groq', 'test-key-value')
    await api.clearSecret('deepseek')
    await api.listModels('openrouter')
    await api.dictationCommand('stop')
    await api.syncDictationState()
    await api.recorderComplete({ sessionId: 'session-1', bytes, mimeType: 'audio/webm', durationMs: 1200 })
    await api.recorderFailed({ sessionId: 'session-1', code: 'CAPTURE_FAILED' })
    await api.listHistory()
    await api.deleteHistoryEntry('entry-1')
    await api.clearHistory()
    await api.recleanHistoryEntry('entry-1', 'formal')
    await api.copyText('hello')

    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNELS.getBootstrap, args: [] },
      { channel: IPC_CHANNELS.updateSettings, args: [{ automaticPaste: false }] },
      { channel: IPC_CHANNELS.setSecret, args: ['groq', 'test-key-value'] },
      { channel: IPC_CHANNELS.clearSecret, args: ['deepseek'] },
      { channel: IPC_CHANNELS.listModels, args: ['openrouter'] },
      { channel: IPC_CHANNELS.dictationCommand, args: ['stop'] },
      { channel: IPC_CHANNELS.syncDictationState, args: [] },
      {
        channel: IPC_CHANNELS.recorderComplete,
        args: [{ sessionId: 'session-1', bytes, mimeType: 'audio/webm', durationMs: 1200 }]
      },
      {
        channel: IPC_CHANNELS.recorderFailed,
        args: [{ sessionId: 'session-1', code: 'CAPTURE_FAILED' }]
      },
      { channel: IPC_CHANNELS.listHistory, args: [] },
      { channel: IPC_CHANNELS.deleteHistoryEntry, args: ['entry-1'] },
      { channel: IPC_CHANNELS.clearHistory, args: [] },
      { channel: IPC_CHANNELS.recleanHistoryEntry, args: ['entry-1', 'formal'] },
      { channel: IPC_CHANNELS.copyText, args: ['hello'] }
    ])
  })

  it('forwards state events and removes the exact listener on unsubscribe', () => {
    const ipc = new FakeIpcRenderer()
    const api = createFlowApi(ipc)
    const states: DictationState[] = []

    const unsubscribe = api.onDictationState((state) => {
      states.push(state)
    })

    expect(ipc.listenerCount(IPC_CHANNELS.dictationState)).toBe(1)
    ipc.emit(IPC_CHANNELS.dictationState, { phase: 'recording', sessionId: 'abc' })
    expect(states).toEqual([{ phase: 'recording', sessionId: 'abc' }])

    unsubscribe()
    expect(ipc.listenerCount(IPC_CHANNELS.dictationState)).toBe(0)
    ipc.emit(IPC_CHANNELS.dictationState, { phase: 'idle' })
    expect(states).toHaveLength(1)
  })

  it('forwards dashboard navigation events and unsubscribes cleanly', () => {
    const ipc = new FakeIpcRenderer()
    const api = createFlowApi(ipc)
    const views: string[] = []

    const unsubscribe = api.onNavigate((view) => views.push(view))
    ipc.emit(IPC_CHANNELS.navigate, 'history')
    ipc.emit(IPC_CHANNELS.navigate, 'settings')
    expect(views).toEqual(['history', 'settings'])

    unsubscribe()
    expect(ipc.listenerCount(IPC_CHANNELS.navigate)).toBe(0)
    ipc.emit(IPC_CHANNELS.navigate, 'setup')
    expect(views).toHaveLength(2)
  })
})
