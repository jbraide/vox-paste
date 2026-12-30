import { describe, expect, it } from 'vitest'
import {
  DEEPSEEK_MODELS_URL,
  GROQ_MODELS_URL,
  OPENROUTER_MODELS_URL,
  listProviderModels,
  parseModelCatalog
} from '../src/main/providers/model-catalog'
import type { FetchLike } from '../src/main/providers/types'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function makeFetch(response: Response | (() => Promise<Response>)): {
  fetchFn: FetchLike
  calls: Array<{ url: string; init?: RequestInit }>
} {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const fetchFn: FetchLike = async (url, init) => {
    calls.push({ url, init })
    return typeof response === 'function' ? response() : response
  }
  return { fetchFn, calls }
}

describe('parseModelCatalog', () => {
  it('classifies Groq whisper models as transcription and other models as cleanup', () => {
    const catalog = parseModelCatalog('groq', {
      data: [
        { id: 'whisper-large-v3-turbo' },
        { id: 'llama-3.3-70b-versatile' },
        { id: 'distil-whisper-large-v3-en' }
      ]
    })

    expect(catalog).toEqual([
      { provider: 'groq', task: 'transcription', model: 'distil-whisper-large-v3-en', name: 'distil-whisper-large-v3-en' },
      { provider: 'groq', task: 'transcription', model: 'whisper-large-v3-turbo', name: 'whisper-large-v3-turbo' },
      { provider: 'groq', task: 'cleanup', model: 'llama-3.3-70b-versatile', name: 'llama-3.3-70b-versatile' }
    ])
  })

  it('uses OpenRouter modalities to split transcription and cleanup models', () => {
    const catalog = parseModelCatalog('openrouter', {
      data: [
        {
          id: 'openai/whisper-large-v3',
          name: 'Whisper Large v3',
          architecture: { input_modalities: ['audio'], output_modalities: ['text'] }
        },
        {
          id: 'openai/gpt-4o-mini',
          name: 'GPT-4o mini',
          architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] }
        },
        {
          id: 'image/only-model',
          name: 'Image only',
          architecture: { input_modalities: ['text'], output_modalities: ['image'] }
        },
        { id: 'no-architecture', name: '  ' }
      ]
    })

    expect(catalog).toEqual([
      { provider: 'openrouter', task: 'transcription', model: 'openai/whisper-large-v3', name: 'Whisper Large v3' },
      { provider: 'openrouter', task: 'cleanup', model: 'no-architecture', name: 'no-architecture' },
      { provider: 'openrouter', task: 'cleanup', model: 'openai/gpt-4o-mini', name: 'GPT-4o mini' }
    ])
  })

  it('treats all DeepSeek models as cleanup and rejects malformed lists', () => {
    expect(parseModelCatalog('deepseek', { data: [{ id: 'deepseek-chat' }] })).toEqual([
      { provider: 'deepseek', task: 'cleanup', model: 'deepseek-chat', name: 'deepseek-chat' }
    ])
    expect(parseModelCatalog('deepseek', { data: 'nope' })).toBeNull()
    expect(parseModelCatalog('deepseek', null)).toBeNull()
  })

  it('drops unsafe model names', () => {
    const catalog = parseModelCatalog('groq', {
      data: [{ id: 'bad\nmodel' }, { id: '' }, { id: 'x'.repeat(101) }, { id: 'good-model' }]
    })
    expect(catalog).toEqual([
      { provider: 'groq', task: 'cleanup', model: 'good-model', name: 'good-model' }
    ])
  })
})

describe('listProviderModels', () => {
  it('fetches each provider list with the right URL and headers', async () => {
    const groq = makeFetch(jsonResponse({ data: [{ id: 'whisper-large-v3' }] }))
    const groqResult = await listProviderModels('groq', 'gsk-key', { fetchFn: groq.fetchFn })
    expect(groqResult.ok).toBe(true)
    expect(groq.calls[0]?.url).toBe(GROQ_MODELS_URL)
    expect(groq.calls[0]?.init?.headers).toEqual({ Authorization: 'Bearer gsk-key' })

    const deepseek = makeFetch(jsonResponse({ data: [{ id: 'deepseek-chat' }] }))
    const deepseekResult = await listProviderModels('deepseek', 'dsk-key', {
      fetchFn: deepseek.fetchFn
    })
    expect(deepseekResult.ok).toBe(true)
    expect(deepseek.calls[0]?.url).toBe(DEEPSEEK_MODELS_URL)

    const openrouter = makeFetch(jsonResponse({ data: [{ id: 'openai/gpt-4o-mini' }] }))
    const openrouterResult = await listProviderModels('openrouter', null, {
      fetchFn: openrouter.fetchFn
    })
    expect(openrouterResult.ok).toBe(true)
    expect(openrouter.calls[0]?.url).toBe(OPENROUTER_MODELS_URL)
    expect(openrouter.calls[0]?.init?.headers).toEqual({ 'X-Title': 'VoxPaste' })
  })

  it('needs keys for Groq and DeepSeek, but not for OpenRouter', async () => {
    const groq = makeFetch(jsonResponse({ data: [] }))
    expect(await listProviderModels('groq', null, { fetchFn: groq.fetchFn })).toMatchObject({
      ok: false,
      error: { code: 'GROQ_KEY_MISSING' }
    })
    const deepseek = makeFetch(jsonResponse({ data: [] }))
    expect(await listProviderModels('deepseek', '  ', { fetchFn: deepseek.fetchFn })).toMatchObject({
      ok: false,
      error: { code: 'DEEPSEEK_KEY_MISSING' }
    })
    expect(groq.calls).toHaveLength(0)
    expect(deepseek.calls).toHaveLength(0)
  })

  it('maps HTTP, parse, network, and timeout failures to provider codes', async () => {
    for (const [status, code] of [
      [401, 'OPENROUTER_AUTH'],
      [429, 'OPENROUTER_RATE_LIMIT'],
      [500, 'OPENROUTER_SERVER'],
      [404, 'OPENROUTER_UNKNOWN']
    ] as const) {
      const { fetchFn } = makeFetch(jsonResponse({}, status))
      const result = await listProviderModels('openrouter', 'or-key', { fetchFn })
      expect(result).toMatchObject({ ok: false, error: { code } })
      expect(result.ok || !result.error.message.includes('or-key')).toBe(true)
    }

    const bad = makeFetch(new Response('not json', { status: 200 }))
    expect(await listProviderModels('groq', 'gsk-key', { fetchFn: bad.fetchFn })).toMatchObject({
      ok: false,
      error: { code: 'GROQ_BAD_RESPONSE' }
    })

    const network = makeFetch(async () => {
      throw new Error('offline')
    })
    expect(
      await listProviderModels('deepseek', 'dsk-key', { fetchFn: network.fetchFn })
    ).toMatchObject({ ok: false, error: { code: 'DEEPSEEK_NETWORK' } })

    const timeout = makeFetch(
      () =>
        new Promise<Response>((_resolve, reject) => {
          setTimeout(() => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          }, 0)
        })
    )
    expect(
      await listProviderModels('openrouter', null, { fetchFn: timeout.fetchFn, timeoutMs: 1 })
    ).toMatchObject({ ok: false, error: { code: 'OPENROUTER_TIMEOUT' } })
  })
})
