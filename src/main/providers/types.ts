export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

/** Provider-neutral multipart transcription request. */
export interface TranscriptionRequest {
  apiKey: string
  model: string
  language: string
  dictionaryTerms: readonly string[]
  bytes: Uint8Array
  mimeType: string
}

/** Provider-neutral chat completion request that returns the JSON `text` field. */
export interface ChatCompletionRequest {
  apiKey: string
  model: string
  systemPrompt: string
  userContent: string
}
