import { describe, expect, it } from 'vitest'
import {
  DeepSeekClient,
  DEEPSEEK_CHAT_URL,
  parseDeepSeekContent,
  type FetchLike
} from '../src/main/providers/deepseek-client'

function completion(content: string, status = 200): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }),
    { status, headers: { 'content-type': 'application/json' } }
  )
}

type MockResponse = Response | ((url: string, init?: RequestInit) => Promise<Response>)

function makeClient(
  responses: MockResponse[],
  options: {
    timeoutMs?: number
    sleep?: (ms: number) => Promise<void>
    maxAttempts?: number
  } = {}
): {
  client: DeepSeekClient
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
  const client = new DeepSeekClient({
    fetchFn,
    timeoutMs: options.timeoutMs,
    sleep: async (ms) => {
      sleeps.push(ms)
      await options.sleep?.(ms)
    },
    maxAttempts: options.maxAttempts
  })
  return { client, calls, sleeps }
}

const baseRequest = {
  apiKey: 'dsk-test-secret-key',
  model: 'deepseek-flash',
  systemPrompt: 'Return json.',
  userContent: '{"transcript":"um hello"}'
}

describe('DeepSeekClient request', () => {
  it('sends JSON output mode with thinking disabled and returns the text', async () => {
    const { client, calls } = makeClient([completion('{"text":"Hello."}')])

    const result = await client.complete(baseRequest)

    expect(result).toEqual({ ok: true, value: 'Hello.' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(DEEPSEEK_CHAT_URL)
    expect(calls[0]?.init?.method).toBe('POST')
    expect(calls[0]?.init?.headers).toEqual({
      Authorization: 'Bearer dsk-test-secret-key',
      'Content-Type': 'application/json'
    })
    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>
    expect(body).toEqual({
      model: 'deepseek-flash',
      messages: [
        { role: 'system', content: 'Return json.' },
        { role: 'user', content: '{"transcript":"um hello"}' }
      ],
      temperature: 0.2,
      response_format: { type: 'json_object' },
      thinking: { type: 'disabled' },
      stream: false
    })
  })

  it('accepts one fenced JSON block and rejects other wrappers', async () => {
    const fenced = makeClient([completion('```json\n{"text":"Fenced text."}\n```')])
    const plainFence = makeClient([completion('```\n{"text":"Fenced text."}\n```')])
    const prose = makeClient([completion('Here is json: {"text":"No."}')])
    const doubleFence = makeClient([
      completion('```json\n{"text":"One."}\n```\n```json\n{"text":"Two."}\n```')
    ])

    expect(await fenced.client.complete(baseRequest)).toEqual({ ok: true, value: 'Fenced text.' })
    expect(await plainFence.client.complete(baseRequest)).toEqual({
      ok: true,
      value: 'Fenced text.'
    })
    expect(await prose.client.complete(baseRequest)).toMatchObject({
      ok: false,
      error: { code: 'DEEPSEEK_BAD_RESPONSE' }
    })
    expect(await doubleFence.client.complete(baseRequest)).toMatchObject({
      ok: false,
      error: { code: 'DEEPSEEK_BAD_RESPONSE' }
    })
  })

  it('validates parsed JSON content', () => {
    expect(parseDeepSeekContent('{"text":"  ok  "}')).toEqual({ ok: true, value: '  ok  ' })
    expect(parseDeepSeekContent('{"text":"   "}')).toMatchObject({
      ok: false,
      error: { code: 'DEEPSEEK_BAD_RESPONSE' }
    })
    expect(parseDeepSeekContent('{"text":42}')).toMatchObject({
      ok: false,
      error: { code: 'DEEPSEEK_BAD_RESPONSE' }
    })
    expect(parseDeepSeekContent('["text"]')).toMatchObject({
      ok: false,
      error: { code: 'DEEPSEEK_BAD_RESPONSE' }
    })
    expect(parseDeepSeekContent('{bad json')).toMatchObject({
      ok: false,
      error: { code: 'DEEPSEEK_BAD_RESPONSE' }
    })
  })
})

describe('DeepSeekClient retry and errors', () => {
  it('retries once after HTTP 5xx and succeeds', async () => {
    const { client, calls, sleeps } = makeClient([
      completion('', 503),
      completion('{"text":"After retry."}')
    ])

    const result = await client.complete(baseRequest)

    expect(result).toEqual({ ok: true, value: 'After retry.' })
    expect(calls).toHaveLength(2)
    expect(sleeps).toEqual([500])
  })

  it('retries once after a network failure and succeeds', async () => {
    const { client, calls, sleeps } = makeClient([
      async () => {
        throw new Error('offline')
      },
      completion('{"text":"Back online."}')
    ])

    expect(await client.complete(baseRequest)).toEqual({ ok: true, value: 'Back online.' })
    expect(calls).toHaveLength(2)
    expect(sleeps).toEqual([500])
  })

  it('gives up after the second server or network failure', async () => {
    const server = makeClient([completion('', 500), completion('', 502)])
    const network = makeClient([
      async () => {
        throw new Error('offline')
      },
      async () => {
        throw new Error('still offline')
      }
    ])

    expect(await server.client.complete(baseRequest)).toMatchObject({
      ok: false,
      error: { code: 'DEEPSEEK_SERVER' }
    })
    expect(server.calls).toHaveLength(2)
    expect(server.sleeps).toEqual([500])
    expect(await network.client.complete(baseRequest)).toMatchObject({
      ok: false,
      error: { code: 'DEEPSEEK_NETWORK' }
    })
    expect(network.calls).toHaveLength(2)
  })

  it('does not retry HTTP 4xx responses', async () => {
    for (const [status, code] of [
      [400, 'DEEPSEEK_UNKNOWN'],
      [401, 'DEEPSEEK_AUTH'],
      [402, 'DEEPSEEK_AUTH'],
      [403, 'DEEPSEEK_AUTH'],
      [429, 'DEEPSEEK_RATE_LIMIT']
    ] as const) {
      const { client, calls, sleeps } = makeClient([completion('', status)])
      const result = await client.complete(baseRequest)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.code).toBe(code)
        expect(result.error.message).not.toContain(baseRequest.apiKey)
      }
      expect(calls).toHaveLength(1)
      expect(sleeps).toEqual([])
    }
  })

  it('does not retry malformed responses or timeouts', async () => {
    const noChoices = makeClient([new Response('{"choices":[]}', { status: 200 })])
    const badJson = makeClient([
      new Response(JSON.stringify({ choices: [{ message: { content: 'not json' } }] }))
    ])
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
      { timeoutMs: 20 }
    )

    expect(await noChoices.client.complete(baseRequest)).toMatchObject({
      ok: false,
      error: { code: 'DEEPSEEK_BAD_RESPONSE' }
    })
    expect(noChoices.calls).toHaveLength(1)
    expect(await badJson.client.complete(baseRequest)).toMatchObject({
      ok: false,
      error: { code: 'DEEPSEEK_BAD_RESPONSE' }
    })
    expect(badJson.calls).toHaveLength(1)
    expect(await timeout.client.complete(baseRequest)).toMatchObject({
      ok: false,
      error: { code: 'DEEPSEEK_TIMEOUT' }
    })
    expect(timeout.calls).toHaveLength(1)
  })

  it('rejects a missing key before fetch and hides raw errors', async () => {
    const missing = makeClient([completion('{"text":"should not run"}')])
    expect(await missing.client.complete({ ...baseRequest, apiKey: '   ' })).toMatchObject({
      ok: false,
      error: { code: 'DEEPSEEK_KEY_MISSING' }
    })
    expect(missing.calls).toHaveLength(0)

    const leaking = makeClient([
      async () => {
        throw new Error(`network failed with ${baseRequest.apiKey}`)
      },
      async () => {
        throw new Error(`network failed with ${baseRequest.apiKey}`)
      }
    ])
    const result = await leaking.client.complete(baseRequest)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.message).not.toContain(baseRequest.apiKey)
      expect(result.error.message).not.toContain('network failed')
    }
  })
})
