import { describe, expect, it } from 'vitest'
import { MAX_AUDIO_BYTES } from '../src/shared/defaults'
import {
  OpenRouterClient,
  OPENROUTER_CHAT_URL,
  OPENROUTER_TRANSCRIPTION_URL,
  type FetchLike
} from '../src/main/providers/openrouter-client'

const encoder = new TextEncoder()

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function completion(content: string, status = 200): Response {
  return jsonResponse({ choices: [{ message: { role: 'assistant', content } }] }, status)
}

type MockResponse = Response | ((url: string, init?: RequestInit) => Promise<Response>)

function makeClient(
  responses: MockResponse[],
  options: { transcriptionTimeoutMs?: number; chatTimeoutMs?: number; maxAttempts?: number } = {}
): {
  client: OpenRouterClient
  calls: Array<{ url: string; init?: RequestInit }>
  sleeps: number[]
} {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const sleeps: number[] = []
  const fetchFn: FetchLike = async (url, init) => {
    calls.push({ url, init })
    const next = responses[Math.min(calls.length - 1, responses.length - 1)]
    if (typeof next === 'function') {
      return next(url, init)
    }
    if (!next) {
      throw new Error('No mocked response.')
    }
    return next
  }
  const client = new OpenRouterClient({
    fetchFn,
    ...options,
    sleep: async (ms) => {
      sleeps.push(ms)
    }
  })
  return { client, calls, sleeps }
}

const transcribeRequest = {
  apiKey: 'or-test-secret-key',
  model: 'openai/whisper-large-v3',
  language: 'en',
  dictionaryTerms: ['Kubernetes'],
  bytes: encoder.encode('hello audio'),
  mimeType: 'audio/webm;codecs=opus'
}

const chatRequest = {
  apiKey: 'or-test-secret-key',
  model: 'openai/gpt-4o-mini',
  systemPrompt: 'Return json.',
  userContent: '{"transcript":"um hello"}'
}

describe('OpenRouterClient transcription', () => {
  it('sends multipart audio to the transcription endpoint and trims the text', async () => {
    const { client, calls } = makeClient([jsonResponse({ text: '  Hello world.  ' })])

    const result = await client.transcribe(transcribeRequest)

    expect(result).toEqual({ ok: true, value: 'Hello world.' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(OPENROUTER_TRANSCRIPTION_URL)
    expect(calls[0]?.init?.method).toBe('POST')
    expect(calls[0]?.init?.headers).toMatchObject({
      Authorization: 'Bearer or-test-secret-key',
      'X-Title': 'VoxPaste'
    })
    const form = calls[0]?.init?.body as FormData
    expect(form).toBeInstanceOf(FormData)
    const file = form.get('file') as File
    expect(file.name).toBe('audio.webm')
    expect(await file.text()).toBe('hello audio')
    expect(form.get('model')).toBe('openai/whisper-large-v3')
    expect(form.get('language')).toBe('en')
    expect(form.get('prompt')).toContain('Kubernetes')
  })

  it('omits language for auto and maps errors without leaking the key', async () => {
    const auto = makeClient([jsonResponse({ text: 'Hi' })])
    await auto.client.transcribe({ ...transcribeRequest, language: 'auto', dictionaryTerms: [] })
    expect((auto.calls[0]?.init?.body as FormData).get('language')).toBeNull()

    for (const [status, code] of [
      [401, 'OPENROUTER_AUTH'],
      [402, 'OPENROUTER_AUTH'],
      [429, 'OPENROUTER_RATE_LIMIT'],
      [500, 'OPENROUTER_SERVER'],
      [404, 'OPENROUTER_UNKNOWN']
    ] as const) {
      const failing = makeClient([jsonResponse({ error: 'details' }, status)])
      const result = await failing.client.transcribe(transcribeRequest)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.code).toBe(code)
        expect(result.error.message).not.toContain(transcribeRequest.apiKey)
      }
    }

    const network = makeClient([
      async () => {
        throw new Error(`socket failed for ${transcribeRequest.apiKey}`)
      }
    ])
    const networkResult = await network.client.transcribe(transcribeRequest)
    expect(networkResult).toMatchObject({ ok: false, error: { code: 'OPENROUTER_NETWORK' } })
    expect(JSON.stringify(networkResult)).not.toContain(transcribeRequest.apiKey)
  })

  it('rejects empty responses, missing keys, and oversized audio before fetch', async () => {
    const empty = makeClient([jsonResponse({ text: '   ' })])
    expect(await empty.client.transcribe(transcribeRequest)).toMatchObject({
      ok: false,
      error: { code: 'OPENROUTER_EMPTY' }
    })

    const malformed = makeClient([new Response('not json', { status: 200 })])
    expect(await malformed.client.transcribe(transcribeRequest)).toMatchObject({
      ok: false,
      error: { code: 'OPENROUTER_BAD_RESPONSE' }
    })

    const guarded = makeClient([jsonResponse({ text: 'ok' })])
    expect(await guarded.client.transcribe({ ...transcribeRequest, apiKey: '   ' })).toMatchObject({
      ok: false,
      error: { code: 'OPENROUTER_KEY_MISSING' }
    })
    expect(
      await guarded.client.transcribe({
        ...transcribeRequest,
        bytes: new Uint8Array(MAX_AUDIO_BYTES + 1)
      })
    ).toMatchObject({ ok: false, error: { code: 'AUDIO_TOO_LARGE' } })
    expect(
      await guarded.client.transcribe({ ...transcribeRequest, bytes: new Uint8Array(0) })
    ).toMatchObject({ ok: false, error: { code: 'OPENROUTER_EMPTY' } })
    expect(guarded.calls).toHaveLength(0)
  })
})

describe('OpenRouterClient chat cleanup', () => {
  it('sends chat completions and parses the JSON text field', async () => {
    const { client, calls } = makeClient([completion('{"text":"Hello."}')])

    const result = await client.complete(chatRequest)

    expect(result).toEqual({ ok: true, value: 'Hello.' })
    expect(calls[0]?.url).toBe(OPENROUTER_CHAT_URL)
    expect(calls[0]?.init?.headers).toMatchObject({
      Authorization: 'Bearer or-test-secret-key',
      'Content-Type': 'application/json',
      'X-Title': 'VoxPaste'
    })
    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>
    expect(body).toEqual({
      model: 'openai/gpt-4o-mini',
      messages: [
        { role: 'system', content: 'Return json.' },
        { role: 'user', content: '{"transcript":"um hello"}' }
      ],
      temperature: 0.2,
      stream: false
    })
  })

  it('accepts one fenced JSON block and rejects other content', async () => {
    const fenced = makeClient([completion('```json\n{"text":"Fenced text."}\n```')])
    expect(await fenced.client.complete(chatRequest)).toEqual({
      ok: true,
      value: 'Fenced text.'
    })

    const prose = makeClient([completion('Here is json: {"text":"No."}')])
    expect(await prose.client.complete(chatRequest)).toMatchObject({
      ok: false,
      error: { code: 'OPENROUTER_BAD_RESPONSE' }
    })

    const noChoices = makeClient([jsonResponse({ choices: [] })])
    expect(await noChoices.client.complete(chatRequest)).toMatchObject({
      ok: false,
      error: { code: 'OPENROUTER_BAD_RESPONSE' }
    })
  })

  it('retries once on server or network errors and does not retry 4xx or timeouts', async () => {
    const retried = makeClient([
      completion('', 503),
      completion('{"text":"After retry."}')
    ])
    expect(await retried.client.complete(chatRequest)).toEqual({
      ok: true,
      value: 'After retry.'
    })
    expect(retried.calls).toHaveLength(2)
    expect(retried.sleeps).toEqual([500])

    for (const [status, code] of [
      [401, 'OPENROUTER_AUTH'],
      [429, 'OPENROUTER_RATE_LIMIT'],
      [400, 'OPENROUTER_UNKNOWN']
    ] as const) {
      const failing = makeClient([completion('', status)])
      const result = await failing.client.complete(chatRequest)
      expect(result).toMatchObject({ ok: false, error: { code } })
      expect(failing.calls).toHaveLength(1)
      expect(failing.sleeps).toEqual([])
    }

    const timeout = makeClient(
      [
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const error = new Error('aborted')
              error.name = 'AbortError'
              reject(error)
            })
          })
      ],
      { chatTimeoutMs: 20 }
    )
    expect(await timeout.client.complete(chatRequest)).toMatchObject({
      ok: false,
      error: { code: 'OPENROUTER_TIMEOUT' }
    })
    expect(timeout.calls).toHaveLength(1)
  })

  it('rejects a missing key before fetch', async () => {
    const { client, calls } = makeClient([completion('{"text":"no"}')])
    expect(await client.complete({ ...chatRequest, apiKey: '  ' })).toMatchObject({
      ok: false,
      error: { code: 'OPENROUTER_KEY_MISSING' }
    })
    expect(calls).toHaveLength(0)
  })
})
