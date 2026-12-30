import {
  applyOutputGuard,
  buildCleanupSystemPrompt,
  buildCleanupUserContent
} from '../../shared/cleanup'
import type {
  CleanupMode,
  CleanupProvider,
  CleanupStatus,
  ErrorCode,
  ReplacementRule
} from '../../shared/types'
import type { DeepSeekClient } from '../providers/deepseek-client'
import type { OpenRouterClient } from '../providers/openrouter-client'
import { ReplacementEngine } from './replacement-engine'

export const MISSING_CLEANUP_KEY_WARNING =
  'Cleanup key is not configured. The raw transcript was used.'
export const FAILED_CLEANUP_WARNING = 'Cleanup failed. The raw transcript was used.'
export const GUARD_FAILED_WARNING =
  'Cleanup returned unusable text. The raw transcript was used.'

export const CLEANUP_KEY_MISSING_CODES: Record<CleanupProvider, ErrorCode> = {
  deepseek: 'DEEPSEEK_KEY_MISSING',
  openrouter: 'OPENROUTER_KEY_MISSING'
}

export interface CleanupRequest {
  rawTranscript: string
  mode: CleanupMode
  dictionaryTerms: readonly string[]
  replacementRules: readonly ReplacementRule[]
  provider: CleanupProvider
  apiKey: string | null
  model: string
}

export interface CleanupResult {
  finalText: string
  cleanupStatus: CleanupStatus
  warning?: string
  errorCode?: ErrorCode
  modelCalled: boolean
}

type CleanupClient = Pick<DeepSeekClient, 'complete'> | Pick<OpenRouterClient, 'complete'>

export interface CleanupClients {
  deepseek: Pick<DeepSeekClient, 'complete'>
  openrouter?: Pick<OpenRouterClient, 'complete'>
}

/**
 * Runs cleanup according to the selected mode. Any failure falls back to the
 * raw transcript with a non-blocking warning and skips replacement rules.
 */
export class CleanupService {
  private readonly clients: CleanupClients
  private readonly engine: ReplacementEngine

  constructor(clients: CleanupClients, engine: ReplacementEngine = new ReplacementEngine()) {
    this.clients = clients
    this.engine = engine
  }

  async clean(request: CleanupRequest): Promise<CleanupResult> {
    const raw = request.rawTranscript

    if (request.mode === 'verbatim') {
      return { finalText: raw, cleanupStatus: 'skipped', modelCalled: false }
    }

    const apiKey = request.apiKey?.trim() ?? ''
    if (apiKey.length === 0) {
      return {
        finalText: raw,
        cleanupStatus: 'fallback',
        warning: MISSING_CLEANUP_KEY_WARNING,
        errorCode: CLEANUP_KEY_MISSING_CODES[request.provider],
        modelCalled: false
      }
    }

    const client: CleanupClient | undefined = this.clients[request.provider]
    if (client === undefined) {
      return {
        finalText: raw,
        cleanupStatus: 'fallback',
        warning: FAILED_CLEANUP_WARNING,
        errorCode: request.provider === 'openrouter' ? 'OPENROUTER_UNKNOWN' : 'DEEPSEEK_UNKNOWN',
        modelCalled: false
      }
    }

    const response = await client.complete({
      apiKey,
      model: request.model,
      systemPrompt: buildCleanupSystemPrompt(request.mode),
      userContent: buildCleanupUserContent({
        mode: request.mode,
        rawTranscript: raw,
        dictionaryTerms: request.dictionaryTerms
      })
    })

    if (!response.ok) {
      return {
        finalText: raw,
        cleanupStatus: 'fallback',
        warning: FAILED_CLEANUP_WARNING,
        errorCode: response.error.code,
        modelCalled: true
      }
    }

    const guarded = applyOutputGuard(raw, response.value)
    if (!guarded.ok) {
      return {
        finalText: raw,
        cleanupStatus: 'fallback',
        warning: GUARD_FAILED_WARNING,
        errorCode:
          request.provider === 'openrouter' ? 'OPENROUTER_BAD_RESPONSE' : 'DEEPSEEK_BAD_RESPONSE',
        modelCalled: true
      }
    }

    const finalText = this.engine.apply(guarded.text, request.replacementRules)
    return { finalText, cleanupStatus: 'applied', modelCalled: true }
  }
}
