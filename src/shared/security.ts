/**
 * Origins that may be opened in the system browser through the explicit link
 * path. Keep this list empty or narrow. Arbitrary page URLs are never allowed.
 */
export const TRUSTED_EXTERNAL_ORIGINS: readonly string[] = Object.freeze([])

export function isAllowedExternalUrl(
  rawUrl: string,
  allowedOrigins: readonly string[] = TRUSTED_EXTERNAL_ORIGINS
): boolean {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }

  if (parsed.protocol !== 'https:') {
    return false
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return false
  }

  return allowedOrigins.includes(parsed.origin)
}
