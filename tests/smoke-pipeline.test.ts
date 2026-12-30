import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CleanupService } from '../src/main/services/cleanup-service'
import { DictationController } from '../src/main/services/dictation-controller'
import { TextInserter } from '../src/main/insertion/text-inserter'
import type { GroqTranscribeRequest } from '../src/main/providers/groq-client'
import { HistoryStore } from '../src/main/storage/history-store'
import { RecordingStore } from '../src/main/storage/recording-store'
import { SecretStore, type SecretCipher } from '../src/main/storage/secret-store'
import { SettingsStore } from '../src/main/storage/settings-store'
import type { DictationState, RecorderCompletePayload, Result } from '../src/shared/types'

const tempDirs: string[] = []

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'flow-smoke-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for the smoke pipeline.')
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function makeFakeCipher(): SecretCipher {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (plainText) => Buffer.from(`enc:${plainText}`, 'utf8'),
    decryptString: (encrypted) => encrypted.toString('utf8').replace(/^enc:/, '')
  }
}

describe('smoke pipeline with real stores and fake providers', () => {
  it('records to disk, transcribes, cleans, replaces, inserts, saves history, and deletes temp audio', async () => {
    const dir = makeDir()

    const settingsStore = new SettingsStore({ filePath: join(dir, 'settings.json') })
    await settingsStore.load()
    await settingsStore.update({
      dictionaryTerms: [{ id: 'term-1', value: 'Kubernetes' }],
      replacementRules: [{ id: 'rule-1', from: 'cat', to: 'dog' }]
    })

    const secretStore = new SecretStore({
      filePath: join(dir, 'secrets.json'),
      cipher: makeFakeCipher(),
      platform: 'linux'
    })
    await secretStore.load()
    await secretStore.set('groq', 'gsk_smoke_groq_key')
    await secretStore.set('deepseek', 'dsk_smoke_deepseek_key')
    expect(secretStore.getStatus()).toEqual({
      groqConfigured: true,
      deepseekConfigured: true,
      openrouterConfigured: false,
      storage: 'encrypted'
    })

    const historyStore = new HistoryStore({ filePath: join(dir, 'history.json') })
    await historyStore.load()
    const recordingStore = new RecordingStore(join(dir, 'recordings'))

    let clipboardText: string | null = null
    const inserter = new TextInserter({
      clipboard: {
        writeText: async (text: string) => {
          clipboardText = text
        }
      },
      adapters: [
        {
          id: 'wtype',
          probe: async () => false,
          paste: async () => ({ ok: false, reason: 'not installed' })
        }
      ]
    })
    const selectedBackend = await inserter.probe()
    expect(selectedBackend).toBe('none')

    const groq = {
      transcribe: vi.fn(
        async (_request: GroqTranscribeRequest): Promise<Result<string>> => ({
          ok: true,
          value: 'um teh cat sat'
        })
      )
    }
    const deepseek = {
      complete: vi.fn(async (): Promise<Result<string>> => ({ ok: true, value: 'The cat sat.' }))
    }
    const cleanup = new CleanupService({ deepseek })

    const states: DictationState[] = []
    const controller = new DictationController({
      settingsStore,
      secretStore,
      groq,
      cleanup,
      inserter,
      recordings: recordingStore,
      history: historyStore,
      onState: (state) => states.push(state),
      now: () => new Date('2026-12-18T09:00:00.000Z'),
      createId: () => 'smoke-session'
    })

    const started = await controller.start()
    expect(started.ok).toBe(true)
    await controller.stop()

    const payload: RecorderCompletePayload = {
      sessionId: 'smoke-session',
      bytes: new Uint8Array([10, 20, 30, 40, 50]),
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 1500
    }
    const completed = await controller.handleRecorderComplete(payload)
    expect(completed.ok).toBe(true)
    await waitUntil(() => controller.getState().phase === 'idle' && Boolean(controller.getState().resultPreview))

    const state = controller.getState()
    expect(state).toMatchObject({
      phase: 'idle',
      message: 'Copied. Press Ctrl+V.',
      resultPreview: 'The dog sat.',
      insertion: 'copied',
      clipboardWritten: true
    })
    expect(clipboardText).toBe('The dog sat.')
    expect(groq.transcribe).toHaveBeenCalledTimes(1)
    const groqRequest = vi.mocked(groq.transcribe).mock.calls[0]![0]
    expect(groqRequest).toMatchObject({
      apiKey: 'gsk_smoke_groq_key',
      model: settingsStore.get().groqModel,
      language: 'auto',
      dictionaryTerms: ['Kubernetes'],
      mimeType: 'audio/webm;codecs=opus'
    })
    expect(Array.from(groqRequest.bytes)).toEqual([10, 20, 30, 40, 50])
    expect(deepseek.complete).toHaveBeenCalledTimes(1)

    const history = historyStore.list()
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({
      id: 'smoke-session',
      createdAt: '2026-12-18T09:00:00.000Z',
      durationMs: 1500,
      rawTranscript: 'um teh cat sat',
      finalText: 'The dog sat.',
      requestedMode: 'clean',
      cleanupStatus: 'applied',
      insertion: 'copied'
    })

    // Temp audio is gone after success.
    expect(existsSync(join(dir, 'recordings'))).toBe(true)
    expect(readdirSync(join(dir, 'recordings'))).toEqual([])

    // History and secrets survive a fresh store load.
    const reloadedHistory = new HistoryStore({ filePath: join(dir, 'history.json') })
    await reloadedHistory.load()
    expect(reloadedHistory.list()[0]?.finalText).toBe('The dog sat.')

    const reloadedSecrets = new SecretStore({
      filePath: join(dir, 'secrets.json'),
      cipher: makeFakeCipher(),
      platform: 'linux'
    })
    await reloadedSecrets.load()
    expect(reloadedSecrets.get('groq')).toBe('gsk_smoke_groq_key')
    expect(reloadedSecrets.get('deepseek')).toBe('dsk_smoke_deepseek_key')

    // No keys or transcripts in log-free state snapshots sent to the renderer.
    expect(JSON.stringify(states)).not.toContain('gsk_smoke_groq_key')
    expect(JSON.stringify(states)).not.toContain('dsk_smoke_deepseek_key')
  })
})
