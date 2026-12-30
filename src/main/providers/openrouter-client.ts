import {
  DEEPSEEK_MAX_ATTEMPTS,
  DEEPSEEK_RETRY_DELAY_MS,
  MAX_AUDIO_BYTES,
  OPENROUTER_CHAT_TIMEOUT_MS,
  OPENROUTER_TRANSCRIPTION_TIMEOUT_MS
} from '../../shared/defaults'
import { buildGroqTranscriptionPrompt } from '../../shared/cleanup'
import type { AppError, ErrorCode, Result } from '../../shared/types'
import { extractChatContent, isAbortError, parseChatJsonText } from './chat-json'
import { filenameForMimeType } from './groq-client'
import type { ChatCompletionRequest, FetchLike, TranscriptionRequest } from './types'
export type { FetchLike } from './types'

export const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions'
export const OPENROUTER_TRANSCRIPTION_URL = 'https://openrouter.ai/api/v1/audio/transcriptions'
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models'

export interface OpenRouterClientOptions {
  fetchFn?: FetchLike
  transcriptionTimeoutMs?: number
  chatTimeoutMs?: number
  retryDelayMs?: number
  maxAttempts?: number
  sleep?: (ms: number) => Promise<void>
}

export type OpenRouterTranscribeRequest = TranscriptionRequest
export type OpenRouterCompleteRequest = ChatCompletionRequest

const OPENROUTER_MESSAGES: Record<string, string> = {
  OPENROUTER_KEY_MISSING: 'Add an OpenRouter API key in Setup.',
  OPENROUTER_AUTH: 'OpenRouter rejected the request. Check the API key and credits.',
  OPENROUTER_RATE_LIMIT: 'OpenRouter rate limit reached. Wait a moment and try again.',
  OPENROUTER_SERVER: 'OpenRouter server error. Try again.',
  OPENROUTER_TIMEOUT: 'OpenRouter request timed out. Try again.',
  OPENROUTER_EMPTY: 'OpenRouter returned an empty transcript. Try again or check your microphone.',
  OPENROUTER_BAD_RESPONSE: 'OpenRouter returned a response the app could not read. Try again.',
  OPENROUTER_NETWORK: 'Could not reach OpenRouter. Check your network connection and try again.',
  OPENROUTER_UNKNOWN: 'OpenRouter request failed. Try again.',
  AUDIO_TOO_LARGE: 'Audio is larger than the 24 MiB upload limit.'
}

function openRouterFailure(code: ErrorCode, retryable: boolean): Result<string> {
  return {
    ok: false,
    error: {
      code,
      message: OPENROUTER_MESSAGES[code] ?? OPENROUTER_MESSAGES['OPENROUTER_UNKNOWN']!,
      retryable
    } satisfies AppError
  }
}

function statusCode(status: number): ErrorCode {
  if (status === 401 || status === 402 || status === 403) {
    return 'OPENROUTER_AUTH'
  }
  if (status === 429) {
    return 'OPENROUTER_RATE_LIMIT'
  }
  if (status >= 500 && status <= 599) {
    return 'OPENROUTER_SERVER'
  }
  return 'OPENROUTER_UNKNOWN'
}

/**
 * OpenRouter client for transcription and chat cleanup. Uses the
 * OpenAI-compatible endpoints. Tests inject fetch and never call live APIs.
 */
export class OpenRouterClient {
  private readonly fetchFn: FetchLike
  private readonly transcriptionTimeoutMs: number
  private readonly chatTimeoutMs: number
  private readonly retryDelayMs: number
  private readonly maxAttempts: number
  private readonly sleep: (ms: number) => Promise<void>

  constructor(options: OpenRouterClientOptions = {}) {
    this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init))
    this.transcriptionTimeoutMs =
      options.transcriptionTimeoutMs ?? OPENROUTER_TRANSCRIPTION_TIMEOUT_MS
    this.chatTimeoutMs = options.chatTimeoutMs ?? OPENROUTER_CHAT_TIMEOUT_MS
    this.retryDelayMs = options.retryDelayMs ?? DEEPSEEK_RETRY_DELAY_MS
    this.maxAttempts = options.maxAttempts ?? DEEPSEEK_MAX_ATTEMPTS
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  async transcribe(request: TranscriptionRequest): Promise<Result<string>> {
    const apiKey = request.apiKey.trim()
    if (apiKey.length === 0) {
      return openRouterFailure('OPENROUTER_KEY_MISSING', false)
    }
    if (request.bytes.byteLength > MAX_AUDIO_BYTES) {
      return openRouterFailure('AUDIO_TOO_LARGE', false)
    }
    if (request.bytes.byteLength === 0) {
      return openRouterFailure('OPENROUTER_EMPTY', false)
    }

    const form = new FormData()
    const baseMime = request.mimeType.split(';')[0]?.trim() || 'application/octet-stream'
    const bytes = new Uint8Array(request.bytes)
    form.append('file', new Blob([bytes], { type: baseMime }), filenameForMimeType(request.mimeType))
    form.append('model', request.model)
    if (request.language !== 'auto') {
      form.append('language', request.language)
    }
    form.append('prompt', buildGroqTranscriptionPrompt(request.dictionaryTerms))

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.transcriptionTimeoutMs)

    try {
      let response: Response
      try {
        response = await this.fetchFn(OPENROUTER_TRANSCRIPTION_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'X-Title': 'VoxPaste'
          },
          body: form,
          signal: controller.signal
        })
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) {
          return openRouterFailure('OPENROUTER_TIMEOUT', true)
        }
        return openRouterFailure('OPENROUTER_NETWORK', true)
      }

      if (!response.ok) {
        const code = statusCode(response.status)
        return openRouterFailure(code, code === 'OPENROUTER_RATE_LIMIT' || code === 'OPENROUTER_SERVER')
      }

      let data: unknown
      try {
        data = await response.json()
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) {
          return openRouterFailure('OPENROUTER_TIMEOUT', true)
        }
        return openRouterFailure('OPENROUTER_BAD_RESPONSE', true)
      }

      if (typeof data !== 'object' || data === null || !('text' in data)) {
        return openRouterFailure('OPENROUTER_BAD_RESPONSE', true)
      }
      const textValue = (data as { text?: unknown }).text
      if (typeof textValue !== 'string') {
        return openRouterFailure('OPENROUTER_BAD_RESPONSE', true)
      }
      const text = textValue.trim()
      if (text.length === 0) {
        return openRouterFailure('OPENROUTER_EMPTY', true)
      }
      return { ok: true, value: text }
    } finally {
      clearTimeout(timer)
    }
  }

  async complete(request: ChatCompletionRequest): Promise<Result<string>> {
    const apiKey = request.apiKey.trim()
    if (apiKey.length === 0) {
      return openRouterFailure('OPENROUTER_KEY_MISSING', false)
    }

    let lastFailure: Result<string> = openRouterFailure('OPENROUTER_UNKNOWN', true)
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      lastFailure = await this.attempt(request, apiKey)
      if (lastFailure.ok) {
        return lastFailure
      }
      const transient =
        lastFailure.error.code === 'OPENROUTER_NETWORK' ||
        lastFailure.error.code === 'OPENROUTER_SERVER'
      if (!transient || attempt >= this.maxAttempts) {
        return lastFailure
      }
      await this.sleep(this.retryDelayMs)
    }
    return lastFailure
  }

  private async attempt(
    request: ChatCompletionRequest,
    apiKey: string
  ): Promise<Result<string>> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.chatTimeoutMs)

    try {
      let response: Response
      try {
        response = await this.fetchFn(OPENROUTER_CHAT_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'X-Title': 'VoxPaste'
          },
          body: JSON.stringify({
            model: request.model,
            messages: [
              { role: 'system', content: request.systemPrompt },
              { role: 'user', content: request.userContent }
            ],
            temperature: 0.2,
            stream: false
          }),
          signal: controller.signal
        })
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) {
          return openRouterFailure('OPENROUTER_TIMEOUT', true)
        }
        return openRouterFailure('OPENROUTER_NETWORK', true)
      }

      if (!response.ok) {
        const code = statusCode(response.status)
        return openRouterFailure(
          code,
          code === 'OPENROUTER_RATE_LIMIT' || code === 'OPENROUTER_SERVER'
        )
      }

      let data: unknown
      try {
        data = await response.json()
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) {
          return openRouterFailure('OPENROUTER_TIMEOUT', true)
        }
        return openRouterFailure('OPENROUTER_BAD_RESPONSE', true)
      }

      const content = extractChatContent(data)
      if (content === null) {
        return openRouterFailure('OPENROUTER_BAD_RESPONSE', true)
      }
      const text = parseChatJsonText(content)
      if (text === null) {
        return openRouterFailure('OPENROUTER_BAD_RESPONSE', true)
      }
      return { ok: true, value: text }
    } finally {
      clearTimeout(timer)
    }
  }
}
