import type { ReplacementRule } from '../../shared/types'

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Applies literal, case-insensitive, whole-word replacement rules in order.
 * Boundaries use Unicode letters and numbers. Each rule makes one pass, so its
 * own output is never reprocessed; later rules can match earlier output.
 */
export class ReplacementEngine {
  apply(text: string, rules: readonly ReplacementRule[]): string {
    let result = text

    for (const rule of rules) {
      const from = rule.from.trim()
      if (from.length === 0 || from === rule.to) {
        continue
      }

      const escaped = escapeRegExpLiteral(from)
      const pattern = new RegExp(
        `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`,
        'giu'
      )
      result = result.replace(pattern, () => rule.to)
    }

    return result
  }
}
