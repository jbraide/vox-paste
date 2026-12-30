import {
  DEEPSEEK_MAX_ATTEMPTS,
  DEEPSEEK_RETRY_DELAY_MS,
  DEEPSEEK_TIMEOUT_MS
} from '../../shared/defaults'
import type { AppError, ErrorCode, Result } from '../../shared/types'
import { extractChatContent, isAbortError, parseChatJsonText } from './chat-json'
import type { ChatCompletionRequest, FetchLike } from './types'
export type { FetchLike } from './types'

export const DEEPSEEK_CHAT_URL = 'https://api.deepseek.com/chat/completions'

export interface DeepSeekClientOptions {
  fetchFn?: FetchLike
  timeoutMs?: number
  retryDelayMs?: number
  maxAttempts?: number
  sleep?: (ms: number) => Promise<void>
}

export type DeepSeekCompleteRequest = ChatCompletionRequest

const DEEPSEEK_MESSAGES: Record<string, string> = {
  DEEPSEEK_KEY_MISSING: 'Add a DeepSeek API key in Setup to use cleanup.',
  DEEPSEEK_AUTH: 'DeepSeek rejected the request. Check the API key and account balance.',
  DEEPSEEK_RATE_LIMIT: 'DeepSeek rate limit reached. Try again later.',
  DEEPSEEK_SERVER: 'DeepSeek server error. Try again.',
  DEEPSEEK_TIMEOUT: 'DeepSeek cleanup timed out. Try again.',
  DEEPSEEK_BAD_RESPONSE: 'DeepSeek returned a response the app could not read. Try again.',
  DEEPSEEK_NETWORK: 'Could not reach DeepSeek. Check your network connection and try again.',
  DEEPSEEK_UNKNOWN: 'DeepSeek request failed. Try again.'
}

function deepSeekFailure(code: ErrorCode, retryable: boolean): Result<string> {
  return {
    ok: false,
    error: {
      code,
      message: DEEPSEEK_MESSAGES[code] ?? DEEPSEEK_MESSAGES['DEEPSEEK_UNKNOWN']!,
      retryable
    } satisfies AppError
  }
}

/** Accept raw JSON or exactly one fenced JSON block with a non-empty text field. */
export function parseDeepSeekContent(content: string): Result<string> {
  const text = parseChatJsonText(content)
  if (text === null) {
    return deepSeekFailure('DEEPSEEK_BAD_RESPONSE', true)
  }
  return { ok: true, value: text }
}

/**
 * DeepSeek chat completions client for JSON cleanup results.
 * Retries once for network failures or HTTP 5xx. Never retries 4xx or timeouts.
 */
export class DeepSeekClient {
  private readonly fetchFn: FetchLike
  private readonly timeoutMs: number
  private readonly retryDelayMs: number
  private readonly maxAttempts: number
  private readonly sleep: (ms: number) => Promise<void>

  constructor(options: DeepSeekClientOptions = {}) {
    this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init))
    this.timeoutMs = options.timeoutMs ?? DEEPSEEK_TIMEOUT_MS
    this.retryDelayMs = options.retryDelayMs ?? DEEPSEEK_RETRY_DELAY_MS
    this.maxAttempts = options.maxAttempts ?? DEEPSEEK_MAX_ATTEMPTS
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  async complete(request: DeepSeekCompleteRequest): Promise<Result<string>> {
    const apiKey = request.apiKey.trim()
    if (apiKey.length === 0) {
      return deepSeekFailure('DEEPSEEK_KEY_MISSING', false)
    }

    let lastFailure: Result<string> = deepSeekFailure('DEEPSEEK_UNKNOWN', true)
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      lastFailure = await this.attempt(request, apiKey)
      if (lastFailure.ok) {
        return lastFailure
      }

      const transient =
        lastFailure.error.code === 'DEEPSEEK_NETWORK' ||
        lastFailure.error.code === 'DEEPSEEK_SERVER'
      if (!transient || attempt >= this.maxAttempts) {
        return lastFailure
      }
      await this.sleep(this.retryDelayMs)
    }
    return lastFailure
  }

  private async attempt(
    request: DeepSeekCompleteRequest,
    apiKey: string
  ): Promise<Result<string>> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)

    try {
      let response: Response
      try {
        response = await this.fetchFn(DEEPSEEK_CHAT_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: request.model,
            messages: [
              { role: 'system', content: request.systemPrompt },
              { role: 'user', content: request.userContent }
            ],
            temperature: 0.2,
            response_format: { type: 'json_object' },
            thinking: { type: 'disabled' },
            stream: false
          }),
          signal: controller.signal
        })
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) {
          return deepSeekFailure('DEEPSEEK_TIMEOUT', true)
        }
        return deepSeekFailure('DEEPSEEK_NETWORK', true)
      }

      if (!response.ok) {
        if (response.status === 401 || response.status === 402 || response.status === 403) {
          return deepSeekFailure('DEEPSEEK_AUTH', false)
        }
        if (response.status === 429) {
          return deepSeekFailure('DEEPSEEK_RATE_LIMIT', false)
        }
        if (response.status >= 500 && response.status <= 599) {
          return deepSeekFailure('DEEPSEEK_SERVER', true)
        }
        return deepSeekFailure('DEEPSEEK_UNKNOWN', false)
      }

      let data: unknown
      try {
        data = await response.json()
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) {
          return deepSeekFailure('DEEPSEEK_TIMEOUT', true)
        }
        return deepSeekFailure('DEEPSEEK_BAD_RESPONSE', true)
      }

      const content = extractChatContent(data)
      if (content === null) {
        return deepSeekFailure('DEEPSEEK_BAD_RESPONSE', true)
      }
      return parseDeepSeekContent(content)
    } finally {
      clearTimeout(timer)
    }
  }
}
