/**
 * Accept raw JSON or exactly one fenced JSON block with a non-empty text field.
 * Returns null when the content is not usable. Provider clients map null to
 * their own error code.
 */
export function parseChatJsonText(content: string): string | null {
  const trimmed = content.trim()
  let jsonText = trimmed
  if (trimmed.startsWith('```')) {
    const match = /^```(?:json)?[ \t]*\r?\n?([\s\S]*?)\r?\n?```$/i.exec(trimmed)
    if (!match) {
      return null
    }
    jsonText = (match[1] ?? '').trim()
  } else if (trimmed.includes('```')) {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    return null
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null
  }
  const text = (parsed as { text?: unknown }).text
  if (typeof text !== 'string' || text.trim().length === 0) {
    return null
  }
  return text
}

/** Read `choices[0].message.content` from an OpenAI-compatible chat response. */
export function extractChatContent(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) {
    return null
  }
  const choices = (data as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) {
    return null
  }
  const first = choices[0]
  if (typeof first !== 'object' || first === null) {
    return null
  }
  const message = (first as { message?: unknown }).message
  if (typeof message !== 'object' || message === null) {
    return null
  }
  const content = (message as { content?: unknown }).content
  return typeof content === 'string' ? content : null
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === 'AbortError') ||
    (typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      (error as { name?: unknown }).name === 'AbortError')
  )
}
