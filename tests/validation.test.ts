import { describe, expect, it } from 'vitest'
import {
  MAX_AUDIO_BYTES,
  MAX_DICTIONARY_TERMS,
  MAX_RECORDER_REPORTED_MS,
  MAX_REPLACEMENT_RULES,
  MAX_TERM_LENGTH,
  createDefaultSettings
} from '../src/shared/defaults'
import { CLEANUP_MODE_IDS, getCleanupModeInfo, isCleanupMode } from '../src/shared/modes'
import {
  SUPPORTED_LANGUAGES,
  normalizeHotkey,
  validateDictionaryTerms,
  validateRecorderCompletePayload,
  validateReplacementRules,
  validateSettings,
  validateSettingsPatch
} from '../src/shared/validation'

function errorFields(result: { ok: boolean; errors?: Array<{ field: string }> }): string[] {
  return result.ok ? [] : (result.errors ?? []).map((error) => error.field)
}

describe('defaults and modes', () => {
  it('gives each caller fresh arrays', () => {
    const first = createDefaultSettings()
    const second = createDefaultSettings()

    first.dictionaryTerms.push({ id: 'term-1', value: 'Groq' })
    first.replacementRules.push({ id: 'rule-1', from: 'teh', to: 'the' })

    expect(second.dictionaryTerms).toEqual([])
    expect(second.replacementRules).toEqual([])
  })

  it('defines the six cleanup modes', () => {
    expect(CLEANUP_MODE_IDS).toEqual(['clean', 'formal', 'concise', 'bullets', 'numbered', 'verbatim'])
    expect(isCleanupMode('formal')).toBe(true)
    expect(isCleanupMode('translated')).toBe(false)
    expect(getCleanupModeInfo('verbatim').callsDeepSeek).toBe(false)
    expect(getCleanupModeInfo('clean').callsDeepSeek).toBe(true)
  })
})

describe('hotkey validation', () => {
  it('accepts Electron-style accelerators and normalizes spacing', () => {
    expect(normalizeHotkey('CommandOrControl+Shift+Space')).toBe('CommandOrControl+Shift+Space')
    expect(normalizeHotkey(' Ctrl + Shift + Space ')).toBe('Ctrl+Shift+Space')
    expect(normalizeHotkey('F8')).toBe('F8')
    expect(normalizeHotkey('F12')).toBe('F12')
    expect(normalizeHotkey('Alt+Ctrl+A')).toBe('Alt+Ctrl+A')
  })

  it('rejects malformed shortcuts', () => {
    expect(normalizeHotkey('')).toBeNull()
    expect(normalizeHotkey('Ctrl+')).toBeNull()
    expect(normalizeHotkey('Ctrl+Shift')).toBeNull()
    expect(normalizeHotkey('Ctrl+Ctrl+A')).toBeNull()
    expect(normalizeHotkey('Ctrl+Shift+A+B')).toBeNull()
    expect(normalizeHotkey('Ctrl+NotAKey')).toBeNull()
    expect(normalizeHotkey('Ctrl+Shift+Space+')).toBeNull()
    expect(normalizeHotkey('Space')).toBeNull()
    expect(normalizeHotkey('a')).toBeNull()
  })
})

describe('dictionary term validation', () => {
  it('trims values and keeps valid entries', () => {
    const result = validateDictionaryTerms([{ id: 'one', value: '  Kubernetes  ' }])

    expect(result).toEqual({ ok: true, value: [{ id: 'one', value: 'Kubernetes' }] })
  })

  it('rejects empty, duplicate, overlong, and excessive terms', () => {
    expect(validateDictionaryTerms('Groq').ok).toBe(false)
    expect(validateDictionaryTerms([{ id: 'one', value: '   ' }]).ok).toBe(false)
    expect(validateDictionaryTerms([{ id: 'one', value: 'x'.repeat(MAX_TERM_LENGTH + 1) }]).ok).toBe(false)

    const duplicate = validateDictionaryTerms([
      { id: 'one', value: 'Groq' },
      { id: 'two', value: 'groq' }
    ])
    expect(duplicate.ok).toBe(false)
    expect(errorFields(duplicate)).toContain('dictionaryTerms[1].value')

    const duplicateIds = validateDictionaryTerms([
      { id: 'same', value: 'Groq' },
      { id: 'same', value: 'DeepSeek' }
    ])
    expect(duplicateIds.ok).toBe(false)
  })

  it('enforces the list limit', () => {
    const tooMany = Array.from({ length: MAX_DICTIONARY_TERMS + 1 }, (_, index) => ({
      id: `id-${index}`,
      value: `term-${index}`
    }))
    expect(validateDictionaryTerms(tooMany).ok).toBe(false)
  })
})

describe('replacement rule validation', () => {
  it('trims from, allows empty to, and keeps regex characters literal', () => {
    const result = validateReplacementRules([
      { id: 'one', from: '  C++  ', to: 'CPP' },
      { id: 'two', from: 'um', to: '' }
    ])

    expect(result).toEqual({
      ok: true,
      value: [
        { id: 'one', from: 'C++', to: 'CPP' },
        { id: 'two', from: 'um', to: '' }
      ]
    })
  })

  it('rejects empty from, overlong values, and excessive rule lists', () => {
    expect(validateReplacementRules([{ id: 'one', from: '   ', to: 'x' }]).ok).toBe(false)
    expect(validateReplacementRules([{ id: 'one', from: 'x'.repeat(201), to: 'y' }]).ok).toBe(false)
    expect(validateReplacementRules([{ id: 'one', from: 'x', to: 'y'.repeat(201) }]).ok).toBe(false)

    const tooMany = Array.from({ length: MAX_REPLACEMENT_RULES + 1 }, (_, index) => ({
      id: `id-${index}`,
      from: `from-${index}`,
      to: 'value'
    }))
    expect(validateReplacementRules(tooMany).ok).toBe(false)
  })
})

describe('settings validation', () => {
  it('accepts the default settings', () => {
    const result = validateSettings(createDefaultSettings())
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).toEqual(createDefaultSettings())
    }
  })

  it('rejects missing, unknown, and invalid fields in full settings', () => {
    const defaults = createDefaultSettings()
    expect(validateSettings(null).ok).toBe(false)
    expect(validateSettings({ ...defaults, extra: true }).ok).toBe(false)
    expect(validateSettings({ ...defaults, defaultCleanupMode: 'fancy' }).ok).toBe(false)
    expect(validateSettings({ ...defaults, language: 'xx' }).ok).toBe(false)
    expect(validateSettings({ ...defaults, groqModel: '   ' }).ok).toBe(false)
    expect(validateSettings({ ...defaults, deepseekModel: 'bad\nmodel' }).ok).toBe(false)
    expect(validateSettings({ ...defaults, automaticPaste: 'yes' }).ok).toBe(false)
    expect(validateSettings({ ...defaults, hotkey: 'Ctrl+Shift' }).ok).toBe(false)

    const missing = { ...defaults } as Record<string, unknown>
    delete missing.hotkey
    const missingResult = validateSettings(missing)
    expect(missingResult.ok).toBe(false)
    expect(errorFields(missingResult)).toContain('hotkey')
  })

  it('normalizes separate patch fields and rejects unknown keys', () => {
    const result = validateSettingsPatch({
      hotkey: ' Ctrl + Alt + D ',
      groqModel: '  whisper-large-v3  ',
      initializationMode: 'fast'
    })
    expect(result.ok).toBe(false)

    const valid = validateSettingsPatch({
      hotkey: ' Ctrl + Alt + D ',
      groqModel: '  whisper-large-v3  ',
      language: 'en',
      dictionaryTerms: [{ id: 'one', value: ' Groq ' }]
    })
    expect(valid).toEqual({
      ok: true,
      value: {
        hotkey: 'Ctrl+Alt+D',
        groqModel: 'whisper-large-v3',
        language: 'en',
        dictionaryTerms: [{ id: 'one', value: 'Groq' }]
      }
    })
  })

  it('validates provider choice and model switches', () => {
    const defaults = createDefaultSettings()
    const valid = validateSettingsPatch({
      transcriptionProvider: 'openrouter',
      cleanupProvider: 'openrouter',
      openrouterTranscriptionModel: ' openai/whisper-large-v3 ',
      openrouterCleanupModel: 'openai/gpt-4o-mini',
      models: [
        {
          id: 'openrouter:cleanup:openai/gpt-4o-mini',
          provider: 'openrouter',
          task: 'cleanup',
          model: 'openai/gpt-4o-mini',
          enabled: true
        }
      ]
    })
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(valid.value.openrouterTranscriptionModel).toBe('openai/whisper-large-v3')
      expect(valid.value.models?.[0]?.enabled).toBe(true)
    }

    expect(validateSettingsPatch({ transcriptionProvider: 'deepseek' }).ok).toBe(false)
    expect(validateSettingsPatch({ cleanupProvider: 'groq' }).ok).toBe(false)
    expect(validateSettingsPatch({ cleanupProvider: 'openai' }).ok).toBe(false)
    expect(
      validateSettingsPatch({ models: [{ ...defaults.models, provider: 'other' }] }).ok
    ).toBe(false)
    expect(
      validateSettingsPatch({
        models: [
          { id: 'dup', provider: 'groq', task: 'cleanup', model: 'llama', enabled: true },
          { id: 'dup', provider: 'groq', task: 'cleanup', model: 'llama-2', enabled: true }
        ]
      }).ok
    ).toBe(false)
    expect(
      validateSettingsPatch({
        models: [{ id: 'one', provider: 'groq', task: 'cleanup', model: 'llama', enabled: 'yes' }]
      }).ok
    ).toBe(false)
    expect(
      validateSettingsPatch({
        models: [{ id: 'one', provider: 'groq', task: 'cleanup', model: ' ', enabled: true }]
      }).ok
    ).toBe(false)
    expect(validateSettings({ ...defaults, models: 'none' }).ok).toBe(false)
  })

  it('lists auto and the supported languages', () => {
    expect(SUPPORTED_LANGUAGES).toContain('auto')
    expect(SUPPORTED_LANGUAGES).toContain('en')
    expect(new Set(SUPPORTED_LANGUAGES).size).toBe(SUPPORTED_LANGUAGES.length)
  })
})

describe('recorder payload validation', () => {
  const valid = {
    sessionId: 'session-123',
    bytes: new Uint8Array([1, 2, 3]),
    mimeType: 'audio/webm;codecs=opus',
    durationMs: 1500
  }

  it('accepts a valid payload', () => {
    expect(validateRecorderCompletePayload(valid)).toEqual({ ok: true, value: valid })
  })

  it('rejects unsafe session IDs and invalid audio metadata', () => {
    expect(validateRecorderCompletePayload({ ...valid, sessionId: '../escape' }).ok).toBe(false)
    expect(validateRecorderCompletePayload({ ...valid, sessionId: '' }).ok).toBe(false)
    expect(validateRecorderCompletePayload({ ...valid, mimeType: 'text/plain' }).ok).toBe(false)
    expect(validateRecorderCompletePayload({ ...valid, mimeType: 'audio/webm\r\nX: y' }).ok).toBe(false)
    expect(validateRecorderCompletePayload({ ...valid, durationMs: -1 }).ok).toBe(false)
    expect(validateRecorderCompletePayload({ ...valid, durationMs: 1.5 }).ok).toBe(false)
    expect(validateRecorderCompletePayload({ ...valid, durationMs: MAX_RECORDER_REPORTED_MS + 1 }).ok).toBe(false)
  })

  it('rejects missing, non-byte, empty, and oversized audio', () => {
    expect(validateRecorderCompletePayload({ ...valid, bytes: new ArrayBuffer(3) }).ok).toBe(false)
    expect(validateRecorderCompletePayload({ ...valid, bytes: new Uint8Array(0) }).ok).toBe(false)
    expect(validateRecorderCompletePayload({ ...valid, bytes: new Uint8Array(MAX_AUDIO_BYTES + 1) }).ok).toBe(false)
    expect(validateRecorderCompletePayload(null).ok).toBe(false)
  })
})
