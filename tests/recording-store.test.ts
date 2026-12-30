import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RecordingStore, extensionForMimeType } from '../src/main/storage/recording-store'

const tempDirs: string[] = []

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'flow-recordings-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('RecordingStore', () => {
  it('saves, reads, and deletes a temporary recording', async () => {
    const dir = makeDir()
    const store = new RecordingStore(join(dir, 'recordings'))
    const bytes = new Uint8Array([1, 2, 3, 4])

    const saved = await store.save('session_1', bytes, 'audio/webm;codecs=opus')

    expect(saved.path).toBe(join(dir, 'recordings', 'session_1.webm'))
    expect(saved.mimeType).toBe('audio/webm;codecs=opus')
    expect(existsSync(saved.path)).toBe(true)
    expect(readdirSync(join(dir, 'recordings'))).toEqual(['session_1.webm'])

    const loaded = await store.read('session_1')
    expect(loaded?.bytes).toEqual(bytes)
    expect(loaded?.mimeType).toBe('audio/webm;codecs=opus')

    await store.delete('session_1')
    expect(await store.read('session_1')).toBeNull()
    expect(existsSync(saved.path)).toBe(false)
  })

  it('maps MIME types to file extensions', () => {
    expect(extensionForMimeType('audio/webm;codecs=opus')).toBe('webm')
    expect(extensionForMimeType('audio/ogg;codecs=opus')).toBe('ogg')
    expect(extensionForMimeType('audio/mp4')).toBe('mp4')
    expect(extensionForMimeType('audio/x-m4a')).toBe('m4a')
    expect(extensionForMimeType('audio/wav')).toBe('wav')
    expect(extensionForMimeType('audio/mpeg')).toBe('mp3')
    expect(extensionForMimeType('audio/flac')).toBe('flac')
    expect(extensionForMimeType('application/octet-stream')).toBe('webm')
  })

  it('rejects unsafe session IDs, empty audio, and missing reads', async () => {
    const dir = makeDir()
    const store = new RecordingStore(join(dir, 'recordings'))

    await expect(store.save('../escape', new Uint8Array([1]), 'audio/webm')).rejects.toThrow(
      'Session ID is invalid'
    )
    await expect(store.save('ok', new Uint8Array(0), 'audio/webm')).rejects.toThrow('No audio')
    await expect(store.read('../escape')).rejects.toThrow('Session ID is invalid')
    expect(await store.read('missing')).toBeNull()
  })

  it('sweeps all leftover files at startup and recreates the folder', async () => {
    const dir = makeDir()
    const directory = join(dir, 'recordings')
    const store = new RecordingStore(directory)
    await store.save('old-1', new Uint8Array([1]), 'audio/webm')
    await store.save('old-2', new Uint8Array([2]), 'audio/mp4')
    writeFileSync(join(directory, 'leftover.tmp'), 'junk')

    expect(await store.sweep()).toBe(3)
    expect(readdirSync(directory)).toEqual([])
    expect(await store.read('old-1')).toBeNull()

    rmSync(directory, { recursive: true, force: true })
    expect(await store.sweep()).toBe(0)
    expect(existsSync(directory)).toBe(true)
  })
})
