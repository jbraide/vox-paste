import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { MAX_MODELS } from '../../shared/defaults'
import type {
  AIProvider,
  Bootstrap,
  ModelEntry,
  ModelTask,
  SettingsUpdateResult
} from '../../shared/types'
import {
  SUPPORTED_LANGUAGES,
  validateDictionaryTerms,
  validateReplacementRules,
  validateSettings
} from '../../shared/validation'
import { makeId, modeDescription, modeLabel, providerLabel } from './labels'

const MODEL_DISPLAY_LIMIT = 40

function modelEntryId(item: { provider: string; task: string; model: string }): string {
  return `${item.provider}:${item.task}:${item.model}`
}

function activeModelNames(models: ModelEntry[], provider: AIProvider, task: ModelTask): string[] {
  return [
    ...new Set(
      models
        .filter((model) => model.enabled && model.provider === provider && model.task === task)
        .map((model) => model.model)
    )
  ].sort((a, b) => a.localeCompare(b))
}

function withCurrentModel(names: string[], current: string): string[] {
  return names.includes(current) ? names : [current, ...names]
}

interface SettingsViewProps {
  bootstrap: Bootstrap
  onSettingsSaved: (result: SettingsUpdateResult) => void
}

export default function SettingsView({ bootstrap, onSettingsSaved }: SettingsViewProps) {
  const [draft, setDraft] = useState(bootstrap.settings)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [savedMessage, setSavedMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [newTerm, setNewTerm] = useState('')
  const [termError, setTermError] = useState<string | null>(null)
  const [newRuleFrom, setNewRuleFrom] = useState('')
  const [newRuleTo, setNewRuleTo] = useState('')
  const [ruleError, setRuleError] = useState<string | null>(null)
  const [modelFilter, setModelFilter] = useState('')
  const [pullingProvider, setPullingProvider] = useState<AIProvider | null>(null)
  const [modelMessage, setModelMessage] = useState<string | null>(null)
  const [modelError, setModelError] = useState<string | null>(null)

  const savedSettingsJson = useMemo(() => JSON.stringify(bootstrap.settings), [bootstrap.settings])

  useEffect(() => {
    setDraft(bootstrap.settings)
    setFieldErrors({})
    setFormError(null)
  }, [savedSettingsJson])

  const updateDraft = <K extends keyof typeof draft>(key: K, value: (typeof draft)[K]): void => {
    setDraft((previous) => ({ ...previous, [key]: value }))
  }

  const addTerm = (): void => {
    setTermError(null)
    const value = newTerm.trim()
    if (value.length === 0) {
      setTermError('Enter a dictionary term first.')
      return
    }
    const candidate = [...draft.dictionaryTerms, { id: makeId('term'), value }]
    const validation = validateDictionaryTerms(candidate)
    if (!validation.ok) {
      setTermError(validation.errors[0]?.message ?? 'This dictionary term is invalid.')
      return
    }
    updateDraft('dictionaryTerms', validation.value)
    setNewTerm('')
  }

  const addRule = (): void => {
    setRuleError(null)
    if (newRuleFrom.trim().length === 0) {
      setRuleError('Enter the words to find first.')
      return
    }
    const candidate = [
      ...draft.replacementRules,
      { id: makeId('rule'), from: newRuleFrom, to: newRuleTo }
    ]
    const validation = validateReplacementRules(candidate)
    if (!validation.ok) {
      setRuleError(validation.errors[0]?.message ?? 'This replacement rule is invalid.')
      return
    }
    updateDraft('replacementRules', validation.value)
    setNewRuleFrom('')
    setNewRuleTo('')
  }

  const pullModels = async (provider: AIProvider): Promise<void> => {
    setModelError(null)
    setModelMessage(null)
    setPullingProvider(provider)
    try {
      const result = await window.flowApi.listModels(provider)
      if (!result.ok) {
        setModelError(result.error.message)
        return
      }
      const existingIds = new Set(draft.models.map((model) => model.id))
      const additions: ModelEntry[] = []
      for (const item of result.value) {
        const id = modelEntryId(item)
        if (!existingIds.has(id)) {
          existingIds.add(id)
          additions.push({ ...item, id, enabled: false })
        }
      }
      setDraft((previous) => {
        const knownIds = new Set(previous.models.map((model) => model.id))
        const nextAdditions = additions.filter((item) => !knownIds.has(item.id))
        return {
          ...previous,
          models: [...previous.models, ...nextAdditions].slice(0, MAX_MODELS)
        }
      })
      setModelMessage(
        additions.length > 0
          ? `Pulled ${result.value.length} models from ${providerLabel(provider)}. Turn on the ones you want, then save.`
          : `The ${providerLabel(provider)} model list is already loaded.`
      )
    } catch {
      setModelError(`Could not pull models from ${providerLabel(provider)}. Try again.`)
    } finally {
      setPullingProvider(null)
    }
  }

  const toggleModel = (id: string, enabled: boolean): void => {
    setDraft((previous) => ({
      ...previous,
      models: previous.models.map((model) =>
        model.id === id ? { ...model, enabled } : model
      )
    }))
  }

  const errorFor = (field: string): string | undefined => fieldErrors[field]
  const transcriptionProvider = draft.transcriptionProvider
  const cleanupProvider = draft.cleanupProvider
  const transcriptionModelField =
    transcriptionProvider === 'openrouter' ? 'openrouterTranscriptionModel' : 'groqModel'
  const cleanupModelField =
    cleanupProvider === 'openrouter' ? 'openrouterCleanupModel' : 'deepseekModel'
  const transcriptionModel = draft[transcriptionModelField]
  const cleanupModel = draft[cleanupModelField]
  const transcriptionModelOptions = withCurrentModel(
    activeModelNames(draft.models, transcriptionProvider, 'transcription'),
    transcriptionModel
  )
  const cleanupModelOptions = withCurrentModel(
    activeModelNames(draft.models, cleanupProvider, 'cleanup'),
    cleanupModel
  )
  const modelFilterText = modelFilter.trim().toLowerCase()
  const filteredModels = draft.models.filter((model) =>
    model.model.toLowerCase().includes(modelFilterText)
  )
  const displayedModels = {
    transcription: filteredModels.filter((model) => model.task === 'transcription'),
    cleanup: filteredModels.filter((model) => model.task === 'cleanup')
  }
  const enabledModelCount = draft.models.filter((model) => model.enabled).length
  const modelsError = errorFor('models')
  const dictionaryError = Object.entries(fieldErrors).find(([field]) =>
    field.startsWith('dictionaryTerms')
  )?.[1]
  const replacementError = Object.entries(fieldErrors).find(([field]) =>
    field.startsWith('replacementRules')
  )?.[1]

  const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setSavedMessage(null)
    setFormError(null)

    const validation = validateSettings(draft)
    if (!validation.ok) {
      const errors: Record<string, string> = {}
      for (const issue of validation.errors) {
        if (!(issue.field in errors)) {
          errors[issue.field] = issue.message
        }
      }
      setFieldErrors(errors)
      setFormError('Fix the highlighted fields before saving.')
      return
    }

    setFieldErrors({})
    setSaving(true)
    try {
      const result = await window.flowApi.updateSettings(validation.value)
      if (result.ok) {
        onSettingsSaved(result.value)
        setSavedMessage('Settings saved.')
      } else if (
        result.error.code === 'SHORTCUT_UNAVAILABLE' ||
        result.error.code === 'HOTKEY_INVALID'
      ) {
        setFieldErrors({ hotkey: result.error.message })
      } else if (result.error.code === 'AUTOSTART_FAILED') {
        setFieldErrors({ launchAtLogin: result.error.message })
      } else {
        setFormError(result.error.message)
      }
    } catch {
      setFormError('Could not save settings. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section aria-labelledby="settings-heading" className="view">
      <div className="view__header">
        <div>
          <p className="eyebrow">Preferences</p>
          <h2 id="settings-heading">Settings</h2>
          <p className="muted">
            Changes take effect after you save. If a change cannot be applied, the previous value
            stays active.
          </p>
        </div>
      </div>

      <form className="settings-form" onSubmit={(event) => void save(event)} noValidate>
        {formError ? (
          <p className="banner banner--error" role="alert" id="settings-error">
            {formError}
          </p>
        ) : null}
        {savedMessage ? (
          <p className="banner banner--success" role="status">
            {savedMessage}
          </p>
        ) : null}

        <section className="card" aria-labelledby="settings-input-heading">
          <h3 id="settings-input-heading">Activation</h3>

          <div className="form-grid">
            <div className="field">
              <label className="field__label" htmlFor="settings-hotkey">
                Shortcut
              </label>
              <input
                id="settings-hotkey"
                className="input"
                type="text"
                value={draft.hotkey}
                spellCheck={false}
                autoComplete="off"
                aria-invalid={Boolean(errorFor('hotkey'))}
                aria-describedby="settings-hotkey-hint"
                onChange={(event) => updateDraft('hotkey', event.target.value)}
              />
              <p className="hint" id="settings-hotkey-hint">
                List modifiers first and end with one key, for example Ctrl+Shift+Space.
              </p>
              {errorFor('hotkey') ? (
                <p className="field-error" role="alert">
                  {errorFor('hotkey')}
                </p>
              ) : null}
              {!bootstrap.capabilities.hotkeyRegistered ? (
                <p className="inline-warning">
                  Current shortcut is not registered: {bootstrap.capabilities.hotkeyDetail}
                </p>
              ) : null}
            </div>

            <div className="field">
              <label className="field__label" htmlFor="settings-mode">
                Input mode
              </label>
              <select
                id="settings-mode"
                className="input"
                value={draft.activationMode}
                aria-describedby="settings-mode-hint"
                onChange={(event) =>
                  updateDraft('activationMode', event.target.value as 'toggle' | 'hold')
                }
              >
                <option value="toggle">Press once to start and stop</option>
                <option value="hold" disabled={!bootstrap.capabilities.holdToTalkAvailable}>
                  Hold to talk
                </option>
              </select>
              <p className="hint" id="settings-mode-hint">
                {bootstrap.capabilities.holdToTalkAvailable
                  ? 'Hold-to-talk records while you hold the shortcut.'
                  : 'Hold-to-talk is not available on this desktop. Toggle mode is required.'}
              </p>
              {errorFor('activationMode') ? (
                <p className="field-error" role="alert">
                  {errorFor('activationMode')}
                </p>
              ) : null}
            </div>
          </div>

          <div className="checkbox-row">
            <input
              id="settings-automatic-paste"
              type="checkbox"
              checked={draft.automaticPaste}
              disabled={!bootstrap.capabilities.automaticPasteAvailable}
              aria-describedby="settings-paste-hint"
              onChange={(event) => updateDraft('automaticPaste', event.target.checked)}
            />
            <div>
              <label className="field__label" htmlFor="settings-automatic-paste">
                Automatic paste
              </label>
              <p className="hint" id="settings-paste-hint">
                {bootstrap.capabilities.automaticPasteAvailable
                  ? `Try to paste the final text into the focused app with ${bootstrap.capabilities.pasteBackend}. The text is always copied to the clipboard too.`
                  : 'No paste helper is available on this desktop. Text is always copied to the clipboard; paste it with Ctrl+V.'}
              </p>
            </div>
          </div>

          <div className="checkbox-row">
            <input
              id="settings-launch-at-login"
              type="checkbox"
              checked={draft.launchAtLogin}
              aria-describedby="settings-login-hint"
              onChange={(event) => updateDraft('launchAtLogin', event.target.checked)}
            />
            <div>
              <label className="field__label" htmlFor="settings-launch-at-login">
                Start on login
              </label>
              <p className="hint" id="settings-login-hint">
                Adds a Linux XDG autostart entry and starts hidden in the tray. Real state:{' '}
                {bootstrap.autostartState ? 'enabled' : 'disabled'}.
              </p>
              {errorFor('launchAtLogin') ? (
                <p className="field-error" role="alert">
                  {errorFor('launchAtLogin')}
                </p>
              ) : null}
            </div>
          </div>
        </section>

        <section className="card" aria-labelledby="settings-text-heading">
          <h3 id="settings-text-heading">Text and language</h3>
          <div className="form-grid">
            <div className="field">
              <label className="field__label" htmlFor="settings-cleanup-mode">
                Default cleanup mode
              </label>
              <select
                id="settings-cleanup-mode"
                className="input"
                value={draft.defaultCleanupMode}
                onChange={(event) =>
                  updateDraft(
                    'defaultCleanupMode',
                    event.target.value as typeof draft.defaultCleanupMode
                  )
                }
              >
                {bootstrap.modes.map((mode) => (
                  <option key={mode} value={mode}>
                    {modeLabel(mode)}
                  </option>
                ))}
              </select>
              <p className="hint">{modeDescription(draft.defaultCleanupMode)}</p>
              {errorFor('defaultCleanupMode') ? (
                <p className="field-error" role="alert">
                  {errorFor('defaultCleanupMode')}
                </p>
              ) : null}
            </div>

            <div className="field">
              <label className="field__label" htmlFor="settings-language">
                Spoken language
              </label>
              <select
                id="settings-language"
                className="input"
                value={draft.language}
                onChange={(event) => updateDraft('language', event.target.value)}
              >
                {SUPPORTED_LANGUAGES.map((code) => (
                  <option key={code} value={code}>
                    {code === 'auto' ? 'Auto-detect' : code}
                  </option>
                ))}
              </select>
              <p className="hint">Used as a hint for transcription.</p>
              {errorFor('language') ? (
                <p className="field-error" role="alert">
                  {errorFor('language')}
                </p>
              ) : null}
            </div>

            <div className="field">
              <label className="field__label" htmlFor="settings-transcription-provider">
                Transcription provider
              </label>
              <select
                id="settings-transcription-provider"
                className="input"
                value={draft.transcriptionProvider}
                onChange={(event) =>
                  updateDraft(
                    'transcriptionProvider',
                    event.target.value as typeof draft.transcriptionProvider
                  )
                }
              >
                <option value="groq">Groq</option>
                <option value="openrouter">OpenRouter</option>
              </select>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="settings-cleanup-provider">
                Cleanup provider
              </label>
              <select
                id="settings-cleanup-provider"
                className="input"
                value={draft.cleanupProvider}
                onChange={(event) =>
                  updateDraft('cleanupProvider', event.target.value as typeof draft.cleanupProvider)
                }
              >
                <option value="deepseek">DeepSeek</option>
                <option value="openrouter">OpenRouter</option>
              </select>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="settings-transcription-model">
                {providerLabel(transcriptionProvider)} transcription model
              </label>
              <select
                id="settings-transcription-model"
                className="input"
                value={transcriptionModel}
                aria-invalid={Boolean(errorFor(transcriptionModelField))}
                onChange={(event) => updateDraft(transcriptionModelField, event.target.value)}
              >
                {transcriptionModelOptions.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </select>
              <p className="hint">
                Pull models below and switch on the ones you want. The current value stays available.
              </p>
              {errorFor(transcriptionModelField) ? (
                <p className="field-error" role="alert">
                  {errorFor(transcriptionModelField)}
                </p>
              ) : null}
            </div>

            <div className="field">
              <label className="field__label" htmlFor="settings-cleanup-model">
                {providerLabel(cleanupProvider)} cleanup model
              </label>
              <select
                id="settings-cleanup-model"
                className="input"
                value={cleanupModel}
                aria-invalid={Boolean(errorFor(cleanupModelField))}
                onChange={(event) => updateDraft(cleanupModelField, event.target.value)}
              >
                {cleanupModelOptions.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </select>
              {errorFor(cleanupModelField) ? (
                <p className="field-error" role="alert">
                  {errorFor(cleanupModelField)}
                </p>
              ) : null}
            </div>
          </div>
        </section>

        <section className="card" aria-labelledby="settings-models-heading">
          <h3 id="settings-models-heading">Models</h3>
          <p className="hint">
            Pull the model list from a provider with your saved API key, then switch each model on or
            off. Only models that are switched on appear in the model selectors above. Save settings
            to keep changes.
          </p>
          <div className="button-row">
            {(['groq', 'openrouter', 'deepseek'] as const).map((provider) => (
              <button
                key={provider}
                type="button"
                className="button"
                disabled={pullingProvider !== null}
                onClick={() => void pullModels(provider)}
              >
                {pullingProvider === provider
                  ? `Pulling from ${providerLabel(provider)}...`
                  : `Pull models from ${providerLabel(provider)}`}
              </button>
            ))}
          </div>
          {modelMessage ? (
            <p className="inline-success" role="status">
              {modelMessage}
            </p>
          ) : null}
          {modelError ? (
            <p className="field-error" role="alert">
              {modelError}
            </p>
          ) : null}
          {draft.models.length === 0 ? (
            <p className="muted">No pulled models yet.</p>
          ) : (
            <>
              <label className="field" htmlFor="settings-model-filter">
                <span className="field__label">Filter models</span>
                <input
                  id="settings-model-filter"
                  className="input"
                  type="text"
                  value={modelFilter}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="Type part of a model name"
                  onChange={(event) => setModelFilter(event.target.value)}
                />
              </label>
              <p className="hint">
                {enabledModelCount} of {draft.models.length} pulled models are switched on.
              </p>
              {(['transcription', 'cleanup'] as const).map((task) => {
                const items = displayedModels[task]
                if (items.length === 0) {
                  return null
                }
                const shown = items.slice(0, MODEL_DISPLAY_LIMIT)
                return (
                  <div key={task} className="model-group">
                    <h4 className="field__label">
                      {task === 'transcription' ? 'Transcription models' : 'Cleanup models'}
                    </h4>
                    <ul className="model-list">
                      {shown.map((model) => (
                        <li key={model.id} className="model-row">
                          <input
                            id={`model-${model.id}`}
                            type="checkbox"
                            checked={model.enabled}
                            aria-label={`Use ${model.model} for ${model.task}`}
                            onChange={(event) => toggleModel(model.id, event.target.checked)}
                          />
                          <label className="model-row__label" htmlFor={`model-${model.id}`}>
                            <span className="model-row__name">{model.model}</span>
                            <span className="hint">{providerLabel(model.provider)}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                    {items.length > shown.length ? (
                      <p className="hint">
                        Showing {shown.length} of {items.length}. Type in Filter models to narrow the
                        list.
                      </p>
                    ) : null}
                  </div>
                )
              })}
            </>
          )}
          {modelsError ? (
            <p className="field-error" role="alert">
              {modelsError}
            </p>
          ) : null}
        </section>

        <section className="card" aria-labelledby="settings-dictionary-heading">
          <h3 id="settings-dictionary-heading">Dictionary terms</h3>
          <p className="hint">
            Names and words that transcription should recognize. Up to 200 terms, 1–64 characters
            each, unique.
          </p>
          {draft.dictionaryTerms.length === 0 ? (
            <p className="muted">No dictionary terms yet.</p>
          ) : (
            <ul className="edit-list">
              {draft.dictionaryTerms.map((term, index) => (
                <li key={term.id} className="edit-list__row">
                  <input
                    className="input"
                    type="text"
                    aria-label={`Dictionary term ${index + 1}`}
                    value={term.value}
                    onChange={(event) =>
                      updateDraft(
                        'dictionaryTerms',
                        draft.dictionaryTerms.map((item) =>
                          item.id === term.id ? { ...item, value: event.target.value } : item
                        )
                      )
                    }
                  />
                  <button
                    type="button"
                    className="button button--small button--danger-outline"
                    aria-label={`Remove dictionary term ${index + 1}`}
                    onClick={() =>
                      updateDraft(
                        'dictionaryTerms',
                        draft.dictionaryTerms.filter((item) => item.id !== term.id)
                      )
                    }
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          {dictionaryError ? (
            <p className="field-error" role="alert">
              {dictionaryError}
            </p>
          ) : null}
          <div className="edit-list__add">
            <label className="field field--grow" htmlFor="settings-new-term">
              <span className="field__label">New dictionary term</span>
              <input
                id="settings-new-term"
                className="input"
                type="text"
                value={newTerm}
                onChange={(event) => setNewTerm(event.target.value)}
              />
            </label>
            <button type="button" className="button" onClick={addTerm}>
              Add term
            </button>
          </div>
          {termError ? (
            <p className="field-error" role="alert">
              {termError}
            </p>
          ) : null}
        </section>

        <section className="card" aria-labelledby="settings-replacements-heading">
          <h3 id="settings-replacements-heading">Replacement rules</h3>
          <p className="hint">
            Literal replacements applied in order after cleanup. Matching ignores letter case and
            uses Unicode word boundaries. Empty replacement values remove the matched text.
          </p>
          {draft.replacementRules.length === 0 ? (
            <p className="muted">No replacement rules yet.</p>
          ) : (
            <ul className="edit-list">
              {draft.replacementRules.map((rule, index) => (
                <li key={rule.id} className="edit-list__row edit-list__row--rule">
                  <input
                    className="input"
                    type="text"
                    aria-label={`Replacement target ${index + 1}`}
                    placeholder="Find"
                    value={rule.from}
                    onChange={(event) =>
                      updateDraft(
                        'replacementRules',
                        draft.replacementRules.map((item) =>
                          item.id === rule.id ? { ...item, from: event.target.value } : item
                        )
                      )
                    }
                  />
                  <span className="edit-list__arrow" aria-hidden="true">
                    →
                  </span>
                  <input
                    className="input"
                    type="text"
                    aria-label={`Replacement value ${index + 1}`}
                    placeholder="Replace with"
                    value={rule.to}
                    onChange={(event) =>
                      updateDraft(
                        'replacementRules',
                        draft.replacementRules.map((item) =>
                          item.id === rule.id ? { ...item, to: event.target.value } : item
                        )
                      )
                    }
                  />
                  <button
                    type="button"
                    className="button button--small button--danger-outline"
                    aria-label={`Remove replacement rule ${index + 1}`}
                    onClick={() =>
                      updateDraft(
                        'replacementRules',
                        draft.replacementRules.filter((item) => item.id !== rule.id)
                      )
                    }
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          {replacementError ? (
            <p className="field-error" role="alert">
              {replacementError}
            </p>
          ) : null}
          <div className="edit-list__add edit-list__add--rule">
            <label className="field field--grow" htmlFor="settings-new-rule-from">
              <span className="field__label">New replacement target</span>
              <input
                id="settings-new-rule-from"
                className="input"
                type="text"
                value={newRuleFrom}
                onChange={(event) => setNewRuleFrom(event.target.value)}
              />
            </label>
            <label className="field field--grow" htmlFor="settings-new-rule-to">
              <span className="field__label">New replacement value</span>
              <input
                id="settings-new-rule-to"
                className="input"
                type="text"
                value={newRuleTo}
                onChange={(event) => setNewRuleTo(event.target.value)}
              />
            </label>
            <button type="button" className="button" onClick={addRule}>
              Add rule
            </button>
          </div>
          {ruleError ? (
            <p className="field-error" role="alert">
              {ruleError}
            </p>
          ) : null}
        </section>

        <div className="settings-form__footer">
          <button type="submit" className="button button--primary button--big" disabled={saving}>
            {saving ? 'Saving...' : 'Save settings'}
          </button>
          <p className="hint">
            Shortcut: {bootstrap.settings.hotkey} · Clipboard delivery always works even when
            automatic paste does not.
          </p>
        </div>
      </form>
    </section>
  )
}
