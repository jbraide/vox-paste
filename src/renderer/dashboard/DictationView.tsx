import { useState } from 'react'
import type {
  Bootstrap,
  CleanupMode,
  DictationCommand,
  DictationState,
  SettingsUpdateResult
} from '../../shared/types'
import { modeDescription, modeLabel, PHASE_LABELS } from './labels'

interface DictationViewProps {
  bootstrap: Bootstrap
  state: DictationState
  onGoToSetup: () => void
  onSettingsSaved: (result: SettingsUpdateResult) => void
}

export default function DictationView({
  bootstrap,
  state,
  onGoToSetup,
  onSettingsSaved
}: DictationViewProps) {
  const [actionError, setActionError] = useState<string | null>(null)
  const [formatError, setFormatError] = useState<string | null>(null)
  const [formatSaving, setFormatSaving] = useState(false)
  const isActive = state.phase !== 'idle'

  const changeFormat = async (mode: CleanupMode): Promise<void> => {
    setFormatError(null)
    setFormatSaving(true)
    try {
      const result = await window.flowApi.updateSettings({ defaultCleanupMode: mode })
      if (result.ok) {
        onSettingsSaved(result.value)
      } else {
        setFormatError(result.error.message)
      }
    } catch {
      setFormatError('Could not save the formatting style. Try again.')
    } finally {
      setFormatSaving(false)
    }
  }
  const transcriptionProvider = bootstrap.settings.transcriptionProvider
  const transcriptionName = transcriptionProvider === 'openrouter' ? 'OpenRouter' : 'Groq'
  const transcriptionReady =
    transcriptionProvider === 'openrouter'
      ? bootstrap.secrets.openrouterConfigured
      : bootstrap.secrets.groqConfigured
  const cleanupProvider = bootstrap.settings.cleanupProvider
  const cleanupName = cleanupProvider === 'openrouter' ? 'OpenRouter' : 'DeepSeek'
  const cleanupReady =
    cleanupProvider === 'openrouter'
      ? bootstrap.secrets.openrouterConfigured
      : bootstrap.secrets.deepseekConfigured
  const isRecording = state.phase === 'recording'
  const isBusy =
    state.phase === 'transcribing' || state.phase === 'cleaning' || state.phase === 'inserting'
  const isFailed = state.phase === 'transcription_failed'
  const shortcutReady = bootstrap.capabilities.hotkeyRegistered

  const runCommand = async (action: DictationCommand): Promise<void> => {
    setActionError(null)
    if (action === 'start' && !transcriptionReady) {
      onGoToSetup()
      return
    }
    try {
      const result = await window.flowApi.dictationCommand(action)
      if (!result.ok) {
        setActionError(result.error.message)
      }
    } catch {
      setActionError('The request failed. Try again.')
    }
  }

  return (
    <section aria-labelledby="dictation-heading" className="view">
      <div className="view__header">
        <div>
          <p className="eyebrow">Dictate</p>
          <h2 id="dictation-heading">Dictation</h2>
          <p className="muted">
            Start, stop, and recover dictation. The overlay shows the live status without taking
            keyboard focus.
          </p>
        </div>
        <span className={`status-pill status-pill--phase-${state.phase}`}>
          {PHASE_LABELS[state.phase]}
        </span>
      </div>

      {!transcriptionReady ? (
        <section className="banner banner--warning" role="status">
          <strong>{transcriptionName} key needed.</strong> Dictation cannot start until you add{' '}
          {transcriptionProvider === 'openrouter' ? 'an' : 'a'} {transcriptionName} API key.
          <div className="button-row">
            <button type="button" className="button button--primary" onClick={onGoToSetup}>
              Add {transcriptionName} key
            </button>
          </div>
        </section>
      ) : null}

      {!shortcutReady ? (
        <section className="banner banner--warning" role="status">
          <strong>Global shortcut is not available.</strong> {bootstrap.capabilities.hotkeyDetail}{' '}
          Use the buttons below or the tray icon.
        </section>
      ) : null}

      <div className="grid grid--two">
        <article className="card">
          <h3>Controls</h3>
          <p className="muted">
            Shortcut: <kbd>{bootstrap.settings.hotkey}</kbd> ({bootstrap.settings.activationMode === 'hold' ? 'hold to talk' : 'press to toggle'})
          </p>
          <div className="field">
            <label className="field__label" htmlFor="dictation-format-mode">
              Formatting style
            </label>
            <select
              id="dictation-format-mode"
              className="input"
              value={bootstrap.settings.defaultCleanupMode}
              disabled={formatSaving || isActive}
              aria-describedby="dictation-format-hint"
              onChange={(event) => void changeFormat(event.target.value as CleanupMode)}
            >
              {bootstrap.modes.map((mode) => (
                <option key={mode} value={mode}>
                  {modeLabel(mode)}
                </option>
              ))}
            </select>
            <p className="hint" id="dictation-format-hint">
              {modeDescription(bootstrap.settings.defaultCleanupMode)} Applies to the next dictation.
            </p>
            {formatError ? (
              <p className="field-error" role="alert">
                {formatError}
              </p>
            ) : null}
          </div>
          <div className="button-row button-row--large">
            {state.phase === 'idle' ? (
              <button
                type="button"
                className="button button--primary button--big"
                onClick={() => void runCommand('start')}
              >
                Start dictation
              </button>
            ) : null}
            {isRecording ? (
              <button
                type="button"
                className="button button--danger button--big"
                onClick={() => void runCommand('stop')}
              >
                Stop dictation
              </button>
            ) : null}
            {isFailed ? (
              <>
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => void runCommand('retry')}
                >
                  Retry transcription
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={() => void runCommand('discard')}
                >
                  Discard recording
                </button>
              </>
            ) : null}
          </div>

          {isRecording ? (
            <p className="state-line" role="status">
              Recording in progress{state.elapsedMs !== undefined ? ` (${Math.round(state.elapsedMs / 1000)}s)` : ''}. Stop when you are done speaking.
            </p>
          ) : null}
          {isBusy ? (
            <p className="state-line" role="status">
              {state.message ?? PHASE_LABELS[state.phase]}
            </p>
          ) : null}
          {isFailed ? (
            <p className="inline-error" role="alert">
              {state.pending?.error.message ?? state.message ?? 'Transcription failed. Retry or discard the recording.'}
            </p>
          ) : null}

          {state.phase === 'idle' && state.resultPreview ? (
            <div className="result-box" aria-label="Latest result">
              <p className="result-box__label">Latest result</p>
              <p className="result-box__text">{state.resultPreview}</p>
              {state.message ? <p className="hint">{state.message}</p> : null}
              {state.warning ? <p className="inline-warning">{state.warning}</p> : null}
            </div>
          ) : null}

          {state.phase === 'idle' && !state.resultPreview && state.message ? (
            <p className="state-line" role="status">
              {state.message}
            </p>
          ) : null}

          {actionError ? (
            <p className="inline-error" role="alert">
              {actionError}
            </p>
          ) : null}
        </article>

        <article className="card">
          <h3>How text is delivered</h3>
          <ul className="check-list">
            <li>Final text is always copied to your clipboard. Paste it with Ctrl+V.</li>
            <li>
              Automatic paste is{' '}
              {bootstrap.settings.automaticPaste && bootstrap.capabilities.automaticPasteAvailable
                ? 'ready'
                : 'off or unavailable'}
              .{' '}
              {bootstrap.capabilities.pasteBackend === 'none'
                ? 'No paste helper was found on this desktop.'
                : `Paste helper: ${bootstrap.capabilities.pasteBackend}.`}
            </li>
            <li>
              Default cleanup mode: <strong>{modeLabel(bootstrap.settings.defaultCleanupMode)}</strong>
              {cleanupReady
                ? ''
                : ` (without a ${cleanupName} key, the raw transcript is used)`}
              .
            </li>
            <li>
              {bootstrap.settings.activationMode === 'hold'
                ? 'Hold-to-talk is enabled.'
                : 'Press the shortcut once to start and again to stop.'}
            </li>
          </ul>
        </article>
      </div>
    </section>
  )
}
