import { MODEL_LIST_TIMEOUT_MS } from '../../shared/defaults'
import type {
  AIProvider,
  AppError,
  ErrorCode,
  ModelCatalogItem,
  ModelTask,
  Result
} from '../../shared/types'
import { isAbortError } from './chat-json'
import type { FetchLike } from './types'

export const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models'
export const DEEPSEEK_MODELS_URL = 'https://api.deepseek.com/models'
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models'

export interface ModelCatalogOptions {
  fetchFn?: FetchLike
  timeoutMs?: number
}

const MESSAGES: Record<AIProvider, Record<string, string>> = {
  groq: {
    GROQ_KEY_MISSING: 'Add a Groq API key in Setup to pull models.',
    GROQ_AUTH: 'Groq rejected the API key. Check the key in Setup.',
    GROQ_RATE_LIMIT: 'Groq rate limit reached. Wait a moment and try again.',
    GROQ_SERVER: 'Groq server error. Try again.',
    GROQ_TIMEOUT: 'The Groq model list request timed out. Try again.',
    GROQ_NETWORK: 'Could not reach Groq. Check your network connection and try again.',
    GROQ_BAD_RESPONSE: 'Groq returned a model list the app could not read.',
    GROQ_UNKNOWN: 'Could not load the Groq model list. Try again.'
  },
  deepseek: {
    DEEPSEEK_KEY_MISSING: 'Add a DeepSeek API key in Setup to pull models.',
    DEEPSEEK_AUTH: 'DeepSeek rejected the request. Check the API key.',
    DEEPSEEK_RATE_LIMIT: 'DeepSeek rate limit reached. Try again later.',
    DEEPSEEK_SERVER: 'DeepSeek server error. Try again.',
    DEEPSEEK_TIMEOUT: 'The DeepSeek model list request timed out. Try again.',
    DEEPSEEK_NETWORK: 'Could not reach DeepSeek. Check your network connection and try again.',
    DEEPSEEK_BAD_RESPONSE: 'DeepSeek returned a model list the app could not read.',
    DEEPSEEK_UNKNOWN: 'Could not load the DeepSeek model list. Try again.'
  },
  openrouter: {
    OPENROUTER_KEY_MISSING: 'Add an OpenRouter API key in Setup to pull models.',
    OPENROUTER_AUTH: 'OpenRouter rejected the request. Check the API key.',
    OPENROUTER_RATE_LIMIT: 'OpenRouter rate limit reached. Wait a moment and try again.',
    OPENROUTER_SERVER: 'OpenRouter server error. Try again.',
    OPENROUTER_TIMEOUT: 'The OpenRouter model list request timed out. Try again.',
    OPENROUTER_NETWORK: 'Could not reach OpenRouter. Check your network connection and try again.',
    OPENROUTER_BAD_RESPONSE: 'OpenRouter returned a model list the app could not read.',
    OPENROUTER_UNKNOWN: 'Could not load the OpenRouter model list. Try again.'
  }
}

const CODE_PREFIX: Record<AIProvider, string> = {
  groq: 'GROQ',
  deepseek: 'DEEPSEEK',
  openrouter: 'OPENROUTER'
}

function prefixCode(provider: AIProvider, suffix: string): ErrorCode {
  return `${CODE_PREFIX[provider]}_${suffix}` as ErrorCode
}

function failure(provider: AIProvider, suffix: string, retryable: boolean): Result<ModelCatalogItem[]> {
  const code = prefixCode(provider, suffix)
  return {
    ok: false,
    error: {
      code,
      message: MESSAGES[provider][code] ?? MESSAGES[provider][prefixCode(provider, 'UNKNOWN')]!,
      retryable
    } satisfies AppError
  }
}

function statusSuffix(provider: AIProvider, status: number): string {
  if (status === 401 || status === 402 || status === 403) {
    return 'AUTH'
  }
  if (status === 429) {
    return 'RATE_LIMIT'
  }
  if (status >= 500 && status <= 599) {
    return 'SERVER'
  }
  return 'UNKNOWN'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readModalities(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.filter((item): item is string => typeof item === 'string').map((item) => item.toLowerCase())
}

/**
 * Classify one model from the provider model list. Groq uses "whisper" or
 * "transcribe" in the ID for speech-to-text. OpenRouter uses the audio input
 * modality. Everything else is a cleanup (chat) model.
 */
function classifyModel(provider: AIProvider, entry: Record<string, unknown>): ModelTask | null {
  const id = typeof entry.id === 'string' ? entry.id.trim() : ''
  if (provider === 'groq') {
    return /whisper|transcribe/i.test(id) ? 'transcription' : 'cleanup'
  }
  if (provider === 'deepseek') {
    return 'cleanup'
  }

  const architecture = isRecord(entry.architecture) ? entry.architecture : null
  if (architecture !== null) {
    if (readModalities(architecture.input_modalities).includes('audio')) {
      return 'transcription'
    }
    const outputs = readModalities(architecture.output_modalities)
    if (outputs.length > 0 && !outputs.includes('text')) {
      return null
    }
    const modality = typeof architecture.modality === 'string' ? architecture.modality.toLowerCase() : ''
    if (outputs.length === 0 && modality.length > 0 && !modality.endsWith('->text')) {
      return null
    }
  }
  return 'cleanup'
}

export function parseModelCatalog(
  provider: AIProvider,
  data: unknown
): ModelCatalogItem[] | null {
  if (!isRecord(data) || !Array.isArray(data.data)) {
    return null
  }

  const items = new Map<string, ModelCatalogItem>()
  for (const raw of data.data) {
    if (!isRecord(raw)) {
      continue
    }
    const model = typeof raw.id === 'string' ? raw.id.trim() : ''
    if (model.length === 0 || model.length > 100 || /[\u0000-\u001f\u007f]/.test(model)) {
      continue
    }
    const task = classifyModel(provider, raw)
    if (task === null) {
      continue
    }
    const rawName = typeof raw.name === 'string' ? raw.name.trim() : ''
    const name =
      rawName.length > 0 && rawName.length <= 200 && !/[\u0000-\u001f\u007f]/.test(rawName)
        ? rawName
        : model
    const key = `${task}:${model}`
    if (!items.has(key)) {
      items.set(key, { provider, task, model, name })
    }
  }

  return [...items.values()].sort((a, b) => {
    if (a.task !== b.task) {
      return a.task === 'transcription' ? -1 : 1
    }
    return a.model.localeCompare(b.model)
  })
}

const URLS: Record<AIProvider, string> = {
  groq: GROQ_MODELS_URL,
  deepseek: DEEPSEEK_MODELS_URL,
  openrouter: OPENROUTER_MODELS_URL
}

/**
 * Fetch a provider model list. Groq and DeepSeek need a key. OpenRouter lists
 * public models, and sends the key when it is set. No live calls happen in tests.
 */
export async function listProviderModels(
  provider: AIProvider,
  apiKey: string | null,
  options: ModelCatalogOptions = {}
): Promise<Result<ModelCatalogItem[]>> {
  const key = apiKey?.trim() ?? ''
  if (key.length === 0 && provider !== 'openrouter') {
    return failure(provider, 'KEY_MISSING', false)
  }

  const fetchFn: FetchLike = options.fetchFn ?? ((url, init) => fetch(url, init))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? MODEL_LIST_TIMEOUT_MS)

  try {
    const headers: Record<string, string> = {}
    if (key.length > 0) {
      headers['Authorization'] = `Bearer ${key}`
    }
    if (provider === 'openrouter') {
      headers['X-Title'] = 'VoxPaste'
    }

    let response: Response
    try {
      response = await fetchFn(URLS[provider], { method: 'GET', headers, signal: controller.signal })
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        return failure(provider, 'TIMEOUT', true)
      }
      return failure(provider, 'NETWORK', true)
    }

    if (!response.ok) {
      const suffix = statusSuffix(provider, response.status)
      return failure(provider, suffix, suffix === 'RATE_LIMIT' || suffix === 'SERVER')
    }

    let data: unknown
    try {
      data = await response.json()
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        return failure(provider, 'TIMEOUT', true)
      }
      return failure(provider, 'BAD_RESPONSE', true)
    }

    const catalog = parseModelCatalog(provider, data)
    if (catalog === null) {
      return failure(provider, 'BAD_RESPONSE', true)
    }
    return { ok: true, value: catalog }
  } finally {
    clearTimeout(timer)
  }
}
