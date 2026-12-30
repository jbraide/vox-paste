import { GROQ_TIMEOUT_MS, MAX_AUDIO_BYTES } from '../../shared/defaults'
import { buildGroqTranscriptionPrompt } from '../../shared/cleanup'
import type { AppError, ErrorCode, Result } from '../../shared/types'
import type { FetchLike, TranscriptionRequest } from './types'

export type { FetchLike, TranscriptionRequest } from './types'

export const GROQ_TRANSCRIPTION_URL = 'https://api.groq.com/openai/v1/audio/transcriptions'

export interface GroqClientOptions {
  fetchFn?: FetchLike
  timeoutMs?: number
}

export type GroqTranscribeRequest = TranscriptionRequest

function failure(code: ErrorCode, message: string, retryable: boolean): Result<string> {
  return { ok: false, error: { code, message, retryable } satisfies AppError }
}

const GROQ_MESSAGES: Record<string, string> = {
  GROQ_KEY_MISSING: 'Add a Groq API key in Setup before dictating.',
  GROQ_AUTH: 'Groq rejected the API key. Check the key in Setup.',
  GROQ_RATE_LIMIT: 'Groq rate limit reached. Wait a moment and try again.',
  GROQ_SERVER: 'Groq server error. Try again.',
  GROQ_TIMEOUT: 'Groq transcription timed out. Try again.',
  GROQ_EMPTY: 'Groq returned an empty transcript. Try again or check your microphone.',
  GROQ_BAD_RESPONSE: 'Groq returned a response the app could not read. Try again.',
  GROQ_NETWORK: 'Could not reach Groq. Check your network connection and try again.',
  GROQ_UNKNOWN: 'Groq request failed. Try again.',
  AUDIO_TOO_LARGE: 'Audio is larger than the 24 MiB upload limit.'
}

function groqFailure(code: ErrorCode, retryable: boolean): Result<string> {
  return failure(code, GROQ_MESSAGES[code] ?? GROQ_MESSAGES['GROQ_UNKNOWN']!, retryable)
}

export function filenameForMimeType(mimeType: string): string {
  const lower = mimeType.toLowerCase()
  if (lower.includes('webm')) return 'audio.webm'
  if (lower.includes('ogg')) return 'audio.ogg'
  if (lower.includes('mp4') || lower.includes('m4a')) return 'audio.m4a'
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'audio.mp3'
  if (lower.includes('wav')) return 'audio.wav'
  if (lower.includes('flac')) return 'audio.flac'
  return 'audio.webm'
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === 'AbortError') ||
    (typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      (error as { name?: unknown }).name === 'AbortError')
  )
}

/**
 * Groq transcription client using direct multipart HTTP. No live calls happen
 * in tests; fetch is injectable.
 */
export class GroqClient {
  private readonly fetchFn: FetchLike
  private readonly timeoutMs: number

  constructor(options: GroqClientOptions = {}) {
    this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init))
    this.timeoutMs = options.timeoutMs ?? GROQ_TIMEOUT_MS
  }

  async transcribe(request: GroqTranscribeRequest): Promise<Result<string>> {
    const apiKey = request.apiKey.trim()
    if (apiKey.length === 0) {
      return groqFailure('GROQ_KEY_MISSING', false)
    }
    if (request.bytes.byteLength > MAX_AUDIO_BYTES) {
      return groqFailure('AUDIO_TOO_LARGE', false)
    }
    if (request.bytes.byteLength === 0) {
      return groqFailure('GROQ_EMPTY', false)
    }

    const form = new FormData()
    const baseMime = request.mimeType.split(';')[0]?.trim() || 'application/octet-stream'
    const bytes = new Uint8Array(request.bytes)
    form.append('file', new Blob([bytes], { type: baseMime }), filenameForMimeType(request.mimeType))
    form.append('model', request.model)
    form.append('response_format', 'json')
    form.append('temperature', '0')
    if (request.language !== 'auto') {
      form.append('language', request.language)
    }
    form.append('prompt', buildGroqTranscriptionPrompt(request.dictionaryTerms))

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)

    try {
      let response: Response
      try {
        response = await this.fetchFn(GROQ_TRANSCRIPTION_URL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}` },
          body: form,
          signal: controller.signal
        })
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) {
          return groqFailure('GROQ_TIMEOUT', true)
        }
        return groqFailure('GROQ_NETWORK', true)
      }

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          return groqFailure('GROQ_AUTH', false)
        }
        if (response.status === 429) {
          return groqFailure('GROQ_RATE_LIMIT', true)
        }
        if (response.status >= 500 && response.status <= 599) {
          return groqFailure('GROQ_SERVER', true)
        }
        return groqFailure('GROQ_UNKNOWN', true)
      }

      let data: unknown
      try {
        data = await response.json()
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) {
          return groqFailure('GROQ_TIMEOUT', true)
        }
        return groqFailure('GROQ_BAD_RESPONSE', true)
      }

      if (typeof data !== 'object' || data === null || !('text' in data)) {
        return groqFailure('GROQ_BAD_RESPONSE', true)
      }
      const textValue = (data as { text?: unknown }).text
      if (typeof textValue !== 'string') {
        return groqFailure('GROQ_BAD_RESPONSE', true)
      }
      const text = textValue.trim()
      if (text.length === 0) {
        return groqFailure('GROQ_EMPTY', true)
      }
      return { ok: true, value: text }
    } finally {
      clearTimeout(timer)
    }
  }
}
