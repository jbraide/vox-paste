import { describe, expect, it } from 'vitest'
import { ReplacementEngine } from '../src/main/services/replacement-engine'
import type { ReplacementRule } from '../src/shared/types'

function rule(from: string, to: string, id = `${from}-${to}`): ReplacementRule {
  return { id, from, to }
}

describe('ReplacementEngine', () => {
  const engine = new ReplacementEngine()

  it('applies literal rules in order and matches later rules on earlier output', () => {
    const result = engine.apply('teh cat sat', [rule('teh', 'the'), rule('the cat', 'the dog')])
    expect(result).toBe('the dog sat')
  })

  it('matches case-insensitively and only whole words', () => {
    const result = engine.apply('Cat, concatenate, CAT! catalog', [rule('cat', 'dog')])
    expect(result).toBe('dog, concatenate, dog! catalog')
  })

  it('escapes regex characters and keeps replacement dollar signs literal', () => {
    expect(engine.apply('Use C++ or (a+b).', [rule('C++', 'CPP'), rule('(a+b)', '$1')])).toBe(
      'Use CPP or $1.'
    )
    expect(engine.apply('a.b axb', [rule('a.b', 'dot')])).toBe('dot axb')
  })

  it('supports empty replacements and deletes only whole matches', () => {
    expect(engine.apply('um hello, um world', [rule('um', '')])).toBe(' hello,  world')
    expect(engine.apply('umbrella', [rule('um', '')])).toBe('umbrella')
  })

  it('uses Unicode-aware boundaries', () => {
    expect(engine.apply('café café! cafés', [rule('café', 'coffee')])).toBe(
      'coffee coffee! cafés'
    )
    expect(engine.apply('привет, приветствие', [rule('привет', 'hello')])).toBe(
      'hello, приветствие'
    )
    expect(engine.apply('東京 東京駅', [rule('東京', 'Tokyo')])).toBe('Tokyo 東京駅')
  })

  it('does not process the same rule output again', () => {
    expect(engine.apply('a b', [rule('a', 'aa')])).toBe('aa b')
    expect(engine.apply('x y', [rule('x', 'x')])).toBe('x y')
  })

  it('handles overlapping and multi-word phrases', () => {
    const result = engine.apply('New York New Yorker', [rule('new york', 'NYC')])
    expect(result).toBe('NYC New Yorker')

    const chain = engine.apply('one two three', [rule('one two', 'X'), rule('X three', 'Y')])
    expect(chain).toBe('Y')
  })

  it('ignores empty or whitespace-only from values and surrounding spaces in from', () => {
    expect(engine.apply('hello', [rule('   ', 'x')])).toBe('hello')
    expect(engine.apply('hello hello', [rule(' hello ', 'hi')])).toBe('hi hi')
  })
})
