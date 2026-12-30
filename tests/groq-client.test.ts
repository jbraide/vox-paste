import { describe, expect, it } from 'vitest'
import { MAX_AUDIO_BYTES } from '../src/shared/defaults'
import {
  GroqClient,
  GROQ_TRANSCRIPTION_URL,
  filenameForMimeType,
  type FetchLike
} from '../src/main/providers/groq-client'

const encoder = new TextEncoder()

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

type MockResponse = Response | ((url: string, init?: RequestInit) => Promise<Response>)

function makeClient(
  response: MockResponse,
  options: { timeoutMs?: number } = {}
): { client: GroqClient; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const fetchFn: FetchLike = async (url, init) => {
    calls.push({ url, init })
    return typeof response === 'function' ? response(url, init) : response
  }
  return { client: new GroqClient({ fetchFn, ...options }), calls }
}

const baseRequest = {
  apiKey: 'gsk-test-secret-key',
  model: 'whisper-large-v3-turbo',
  language: 'en',
  dictionaryTerms: ['Kubernetes', 'Groq'],
  bytes: encoder.encode('hello audio'),
  mimeType: 'audio/webm;codecs=opus'
}

describe('GroqClient multipart request', () => {
  it('sends the audio, model, language, dictionary prompt, and trims the transcript', async () => {
    const { client, calls } = makeClient(jsonResponse({ text: '  Hello world.  ' }))

    const result = await client.transcribe(baseRequest)

    expect(result).toEqual({ ok: true, value: 'Hello world.' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(GROQ_TRANSCRIPTION_URL)
    expect(calls[0]?.init?.method).toBe('POST')
    expect(calls[0]?.init?.headers).toEqual({ Authorization: 'Bearer gsk-test-secret-key' })

    const form = calls[0]?.init?.body as FormData
    expect(form).toBeInstanceOf(FormData)
    const file = form.get('file') as File
    expect(file.name).toBe('audio.webm')
    expect(file.type).toBe('audio/webm')
    expect(await file.text()).toBe('hello audio')
    expect(form.get('model')).toBe('whisper-large-v3-turbo')
    expect(form.get('response_format')).toBe('json')
    expect(form.get('temperature')).toBe('0')
    expect(form.get('language')).toBe('en')
    const prompt = form.get('prompt') as string
    expect(prompt).toContain('Kubernetes, Groq')
    expect(prompt).toContain('Transcribe in the spoken language. Output only the words.')
    expect(prompt.toLowerCase()).not.toContain('clean')
  })

  it('omits language for auto and sends the base prompt without a dictionary', async () => {
    const { client, calls } = makeClient(jsonResponse({ text: 'Hi' }))

    await client.transcribe({ ...baseRequest, language: 'auto', dictionaryTerms: [] })

    const form = calls[0]?.init?.body as FormData
    expect(form.get('language')).toBeNull()
    expect(form.get('prompt')).toBe('Transcribe in the spoken language. Output only the words.')
  })

  it('picks the file name from the MIME type', () => {
    expect(filenameForMimeType('audio/webm;codecs=opus')).toBe('audio.webm')
    expect(filenameForMimeType('audio/ogg')).toBe('audio.ogg')
    expect(filenameForMimeType('audio/mp4')).toBe('audio.m4a')
    expect(filenameForMimeType('audio/mpeg')).toBe('audio.mp3')
    expect(filenameForMimeType('audio/wav')).toBe('audio.wav')
    expect(filenameForMimeType('application/octet-stream')).toBe('audio.webm')
  })
})

describe('GroqClient error handling', () => {
  it('maps authentication, rate limit, and server statuses', async () => {
    for (const [status, code] of [
      [401, 'GROQ_AUTH'],
      [403, 'GROQ_AUTH'],
      [429, 'GROQ_RATE_LIMIT'],
      [500, 'GROQ_SERVER'],
      [404, 'GROQ_UNKNOWN']
    ] as const) {
      const { client } = makeClient(jsonResponse({ error: 'details' }, status))
      const result = await client.transcribe(baseRequest)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.code).toBe(code)
        expect(result.error.message).not.toContain(baseRequest.apiKey)
      }
    }
  })

  it('rejects malformed, missing, and empty text responses', async () => {
    const malformed = makeClient(new Response('not json', { status: 200 }))
    const missing = makeClient(jsonResponse({ other: 'value' }))
    const wrongType = makeClient(jsonResponse({ text: 42 }))
    const empty = makeClient(jsonResponse({ text: '   ' }))

    expect(await malformed.client.transcribe(baseRequest)).toMatchObject({
      ok: false,
      error: { code: 'GROQ_BAD_RESPONSE' }
    })
    expect(await missing.client.transcribe(baseRequest)).toMatchObject({
      ok: false,
      error: { code: 'GROQ_BAD_RESPONSE' }
    })
    expect(await wrongType.client.transcribe(baseRequest)).toMatchObject({
      ok: false,
      error: { code: 'GROQ_BAD_RESPONSE' }
    })
    expect(await empty.client.transcribe(baseRequest)).toMatchObject({
      ok: false,
      error: { code: 'GROQ_EMPTY' }
    })
  })

  it('maps network errors without leaking the key or raw error', async () => {
    const { client } = makeClient(async () => {
      throw new Error(`socket failed for ${baseRequest.apiKey}`)
    })

    const result = await client.transcribe(baseRequest)

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('GROQ_NETWORK')
      expect(result.error.message).not.toContain(baseRequest.apiKey)
      expect(result.error.message).not.toContain('socket failed')
    }
  })

  it('aborts after the configured timeout', async () => {
    const { client, calls } = makeClient(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          })
        }),
      { timeoutMs: 20 }
    )

    const result = await client.transcribe(baseRequest)

    expect(calls).toHaveLength(1)
    expect(result).toMatchObject({ ok: false, error: { code: 'GROQ_TIMEOUT' } })
  })

  it('guards missing keys and oversized audio before fetch', async () => {
    const { client, calls } = makeClient(jsonResponse({ text: 'ok' }))

    expect(await client.transcribe({ ...baseRequest, apiKey: '   ' })).toMatchObject({
      ok: false,
      error: { code: 'GROQ_KEY_MISSING' }
    })
    expect(
      await client.transcribe({ ...baseRequest, bytes: new Uint8Array(MAX_AUDIO_BYTES + 1) })
    ).toMatchObject({
      ok: false,
      error: { code: 'AUDIO_TOO_LARGE' }
    })
    expect(
      await client.transcribe({ ...baseRequest, bytes: new Uint8Array(0) })
    ).toMatchObject({
      ok: false,
      error: { code: 'GROQ_EMPTY' }
    })
    expect(calls).toHaveLength(0)
  })
})
