import { useState } from 'react'
import type { Bootstrap, SecretProvider, SecretStatus } from '../../shared/types'

interface SetupViewProps {
  bootstrap: Bootstrap
  onSecretsChanged: (status: SecretStatus) => void
  onGoToDictation: () => void
}

interface SecretCardProps {
  provider: SecretProvider
  title: string
  description: string
  required: boolean
  configured: boolean
  storage: Bootstrap['secrets']['storage']
  onStatus: (status: SecretStatus) => void
}

function SecretCard({
  provider,
  title,
  description,
  required,
  configured,
  storage,
  onStatus
}: SecretCardProps) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const providerName = provider === 'groq' ? 'Groq' : provider === 'deepseek' ? 'DeepSeek' : 'OpenRouter'
  const label = `${providerName} API key`

  const save = async (): Promise<void> => {
    setError(null)
    setMessage(null)
    const key = value.trim()
    if (key.length === 0) {
      setError(`Enter your ${label} first.`)
      return
    }
    setBusy(true)
    try {
      const result = await window.flowApi.setSecret(provider, key)
      if (result.ok) {
        setValue('')
        setMessage(`${title} saved.`)
        onStatus(result.value)
      } else {
        setError(result.error.message)
      }
    } catch {
      setError(`Could not save the ${label}. Try again.`)
    } finally {
      setBusy(false)
    }
  }

  const clear = async (): Promise<void> => {
    setError(null)
    setMessage(null)
    setBusy(true)
    try {
      const result = await window.flowApi.clearSecret(provider)
      if (result.ok) {
        setMessage(`${title} cleared.`)
        onStatus(result.value)
      } else {
        setError(result.error.message)
      }
    } catch {
      setError(`Could not clear the ${label}. Try again.`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="card secret-card">
      <div className="card__header">
        <div>
          <h3>{title}</h3>
          <p className="muted">{description}</p>
        </div>
        <span className={`status-pill${configured ? ' status-pill--ok' : ''}`}>
          {configured ? 'Configured' : 'Not configured'}
        </span>
      </div>

      <p className="hint">
        {required
          ? 'Required when Groq is the transcription provider.'
          : provider === 'openrouter'
            ? 'Optional. Use OpenRouter models for transcription or cleanup in Settings.'
            : 'Optional. Without it, Clean, Formal, Concise, Bullets, and Numbered fall back to the raw transcript. Verbatim always uses the raw transcript.'}
      </p>

      <label className="field" htmlFor={`secret-${provider}`}>
        <span className="field__label">{label}</span>
        <input
          id={`secret-${provider}`}
          className="input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={configured ? 'Enter a new key to replace the saved one' : 'Paste your API key'}
          disabled={busy}
        />
      </label>

      <p className="hint">
        {storage === 'encrypted'
          ? 'Stored encrypted with the system keyring. The key is never shown again.'
          : 'Memory-only: the key is never written to disk and is cleared when you quit.'}
      </p>

      <div className="button-row">
        <button
          type="button"
          className="button button--primary"
          onClick={() => void save()}
          disabled={busy}
        >
          Save {title}
        </button>
        {configured ? (
          <button
            type="button"
            className="button"
            onClick={() => void clear()}
            disabled={busy}
          >
            Clear {title}
          </button>
        ) : null}
      </div>

      {message ? (
        <p className="inline-success" role="status">
          {message}
        </p>
      ) : null}
      {error ? (
        <p className="inline-error" role="alert">
          {error}
        </p>
      ) : null}
    </article>
  )
}

export default function SetupView({
  bootstrap,
  onSecretsChanged,
  onGoToDictation
}: SetupViewProps) {
  const transcriptionProvider = bootstrap.settings.transcriptionProvider
  const transcriptionName = transcriptionProvider === 'openrouter' ? 'OpenRouter' : 'Groq'
  const transcriptionReady =
    transcriptionProvider === 'openrouter'
      ? bootstrap.secrets.openrouterConfigured
      : bootstrap.secrets.groqConfigured
  const shortcutReady = bootstrap.capabilities.hotkeyRegistered

  return (
    <section aria-labelledby="setup-heading" className="view">
      <div className="view__header">
        <div>
          <p className="eyebrow">Step 1</p>
          <h2 id="setup-heading">Connect your API keys</h2>
          <p className="muted">
            Groq or OpenRouter turns your voice into text. DeepSeek or OpenRouter is optional and
            only cleans up the transcript when you choose a cleanup mode.
          </p>
        </div>
        {transcriptionReady ? (
          <button type="button" className="button button--primary" onClick={onGoToDictation}>
            Go to Dictation
          </button>
        ) : null}
      </div>

      {!transcriptionReady ? (
        <section className="panel panel--accent" aria-label="Setup guide">
          <h3>Get ready to dictate</h3>
          <ol className="steps">
            <li>Create an API key in the {transcriptionName} console.</li>
            <li>Paste the key below and select Save {transcriptionName} API key.</li>
            <li>
              Press <kbd>{bootstrap.settings.hotkey}</kbd> or select Start dictation. If the global
              shortcut is unavailable, use the tray icon or this dashboard.
            </li>
          </ol>
        </section>
      ) : (
        <section className="panel panel--success" role="status">
          <h3>{transcriptionName} is connected</h3>
          <p>
            Use <kbd>{bootstrap.settings.hotkey}</kbd> in any app, or select Start dictation on the
            Dictation tab. After you stop, the final text is copied to your clipboard. Paste it with
            Ctrl+V.
          </p>
        </section>
      )}

      {!shortcutReady ? (
        <section className="banner banner--warning" role="status">
          <strong>Global shortcut is not available.</strong> {bootstrap.capabilities.hotkeyDetail}{' '}
          You can still start and stop dictation from the tray icon or the Dictation tab.
        </section>
      ) : null}

      <div className="grid grid--two">
        <SecretCard
          provider="groq"
          title="Groq key"
          description="Transcription provider for your recorded speech."
          required
          configured={bootstrap.secrets.groqConfigured}
          storage={bootstrap.secrets.storage}
          onStatus={onSecretsChanged}
        />
        <SecretCard
          provider="deepseek"
          title="DeepSeek key"
          description="Optional cleanup provider for grammar, tone, and formatting."
          required={false}
          configured={bootstrap.secrets.deepseekConfigured}
          storage={bootstrap.secrets.storage}
          onStatus={onSecretsChanged}
        />
        <SecretCard
          provider="openrouter"
          title="OpenRouter key"
          description="Optional. Use OpenRouter models for transcription or cleanup."
          required={false}
          configured={bootstrap.secrets.openrouterConfigured}
          storage={bootstrap.secrets.storage}
          onStatus={onSecretsChanged}
        />
      </div>
    </section>
  )
}
