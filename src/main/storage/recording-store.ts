import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_AUDIO_BYTES } from '../../shared/defaults'

const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/
const ALLOWED_EXTENSIONS = ['webm', 'm4a', 'mp4', 'ogg', 'wav', 'mp3', 'flac'] as const
type AudioExtension = (typeof ALLOWED_EXTENSIONS)[number]

const EXTENSION_MIME: Record<AudioExtension, string> = {
  webm: 'audio/webm;codecs=opus',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  ogg: 'audio/ogg;codecs=opus',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  flac: 'audio/flac'
}

export interface SavedRecording {
  path: string
  mimeType: string
}

export interface LoadedRecording extends SavedRecording {
  bytes: Uint8Array
}

export function extensionForMimeType(mimeType: string): AudioExtension {
  const lower = mimeType.toLowerCase()
  if (lower.includes('webm')) return 'webm'
  if (lower.includes('ogg')) return 'ogg'
  if (lower.includes('mp4')) return 'mp4'
  if (lower.includes('m4a')) return 'm4a'
  if (lower.includes('wav')) return 'wav'
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3'
  if (lower.includes('flac')) return 'flac'
  return 'webm'
}

function assertSessionId(sessionId: string): void {
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new Error('Session ID is invalid.')
  }
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  )
}

/**
 * Temporary audio files under <userData>/recordings.
 * Successful dictations never keep files here; pending failures keep one file
 * for Retry and every other exit path deletes it.
 */
export class RecordingStore {
  readonly directory: string

  constructor(directory: string) {
    this.directory = directory
  }

  async save(sessionId: string, bytes: Uint8Array, mimeType: string): Promise<SavedRecording> {
    assertSessionId(sessionId)
    if (bytes.byteLength === 0) {
      throw new Error('No audio data to save.')
    }
    if (bytes.byteLength > MAX_AUDIO_BYTES) {
      throw new Error('Audio is larger than the 24 MiB limit.')
    }

    const extension = extensionForMimeType(mimeType)
    const path = join(this.directory, `${sessionId}.${extension}`)
    const tempPath = `${path}.tmp`

    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    let handle: Awaited<ReturnType<typeof open>> | null = null
    try {
      handle = await open(tempPath, 'w', 0o600)
      await handle.writeFile(bytes)
      await handle.sync()
      await handle.close()
      handle = null
      await rename(tempPath, path)
    } catch (error) {
      if (handle) {
        try {
          await handle.close()
        } catch {
          // Ignore close errors.
        }
      }
      try {
        await rm(tempPath, { force: true })
      } catch {
        // Ignore temp cleanup errors.
      }
      throw error
    }

    return { path, mimeType }
  }

  async read(sessionId: string): Promise<LoadedRecording | null> {
    assertSessionId(sessionId)
    for (const extension of ALLOWED_EXTENSIONS) {
      const path = join(this.directory, `${sessionId}.${extension}`)
      try {
        const data = await readFile(path)
        return {
          path,
          mimeType: EXTENSION_MIME[extension],
          bytes: new Uint8Array(data)
        }
      } catch (error) {
        if (isErrno(error, 'ENOENT')) {
          continue
        }
        throw error
      }
    }
    return null
  }

  async delete(sessionId: string): Promise<void> {
    assertSessionId(sessionId)
    for (const extension of ALLOWED_EXTENSIONS) {
      try {
        await rm(join(this.directory, `${sessionId}.${extension}`), { force: true })
      } catch {
        // Best effort for each extension.
      }
    }
  }

  async sweep(): Promise<number> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    let removed = 0
    let entries
    try {
      entries = await readdir(this.directory, { withFileTypes: true })
    } catch (error) {
      if (isErrno(error, 'ENOENT')) {
        return 0
      }
      throw error
    }

    for (const entry of entries) {
      try {
        await rm(join(this.directory, entry.name), { recursive: true, force: true })
        removed += 1
      } catch {
        // Keep sweeping the rest.
      }
    }
    return removed
  }
}
