import { describe, expect, it } from 'vitest'
import { isAllowedExternalUrl, TRUSTED_EXTERNAL_ORIGINS } from '../src/shared/security'

describe('external link policy', () => {
  const allowed = ['https://console.groq.com']

  it('allows HTTPS URLs on an allowlisted origin', () => {
    expect(isAllowedExternalUrl('https://console.groq.com/keys', allowed)).toBe(true)
    expect(isAllowedExternalUrl('https://console.groq.com/keys?from=app#top', allowed)).toBe(true)
  })

  it('rejects other origins, plain HTTP, and malformed URLs', () => {
    expect(isAllowedExternalUrl('https://example.com/keys', allowed)).toBe(false)
    expect(isAllowedExternalUrl('http://console.groq.com/keys', allowed)).toBe(false)
    expect(isAllowedExternalUrl('javascript:alert(1)', allowed)).toBe(false)
    expect(isAllowedExternalUrl('file:///etc/passwd', allowed)).toBe(false)
    expect(isAllowedExternalUrl('not a url', allowed)).toBe(false)
  })

  it('rejects credentials and lookalike hosts', () => {
    expect(isAllowedExternalUrl('https://user:pass@console.groq.com/keys', allowed)).toBe(false)
    expect(isAllowedExternalUrl('https://console.groq.com.evil.test/keys', allowed)).toBe(false)
    expect(isAllowedExternalUrl('https://console.groq.com:8443/keys', allowed)).toBe(false)
  })

  it('opens no external links by default', () => {
    expect(TRUSTED_EXTERNAL_ORIGINS).toEqual([])
    expect(isAllowedExternalUrl('https://console.groq.com/keys')).toBe(false)
  })
})
