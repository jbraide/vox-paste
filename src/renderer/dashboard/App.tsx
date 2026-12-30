import { useCallback, useEffect, useState } from 'react'
import type {
  Bootstrap,
  DashboardView,
  DictationState,
  SecretStatus,
  SettingsUpdateResult
} from '../../shared/types'
import DictationView from './DictationView'
import HistoryView from './HistoryView'
import { DASHBOARD_VIEWS } from './labels'
import SettingsView from './SettingsView'
import SetupView from './SetupView'

export default function App() {
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null)
  const [bootstrapError, setBootstrapError] = useState<string | null>(null)
  const [view, setView] = useState<DashboardView>('setup')
  const [dictationState, setDictationState] = useState<DictationState>({ phase: 'idle' })

  const refreshBootstrap = useCallback(async (): Promise<Bootstrap | null> => {
    try {
      const result = await window.flowApi.getBootstrap()
      if (result.ok) {
        setBootstrap(result.value)
        setBootstrapError(null)
        return result.value
      }
      setBootstrapError(result.error.message)
      return null
    } catch {
      setBootstrapError('Could not load app settings. Try again.')
      return null
    }
  }, [])

  useEffect(() => {
    let active = true

    void (async () => {
      try {
        const result = await window.flowApi.getBootstrap()
        if (!active) {
          return
        }
        if (result.ok) {
          setBootstrap(result.value)
          setBootstrapError(null)
          const transcriptionReady =
            result.value.settings.transcriptionProvider === 'openrouter'
              ? result.value.secrets.openrouterConfigured
              : result.value.secrets.groqConfigured
          setView(transcriptionReady ? 'dictation' : 'setup')
        } else {
          setBootstrapError(result.error.message)
        }
      } catch {
        if (active) {
          setBootstrapError('Could not load app settings. Try again.')
        }
      }
    })()

    let unsubscribeState: (() => void) | undefined
    let unsubscribeBootstrap: (() => void) | undefined
    let unsubscribeNavigate: (() => void) | undefined
    let receivedStateEvent = false

    try {
      unsubscribeState = window.flowApi.onDictationState((next) => {
        if (active) {
          receivedStateEvent = true
          setDictationState(next)
        }
      })
      unsubscribeBootstrap = window.flowApi.onBootstrapChanged((next) => {
        if (active) {
          setBootstrap(next)
          setBootstrapError(null)
        }
      })
      unsubscribeNavigate = window.flowApi.onNavigate((next) => {
        if (active) {
          setView(next)
        }
      })
      void window.flowApi
        .syncDictationState()
        .then((result) => {
          if (active && !receivedStateEvent && result.ok) {
            setDictationState(result.value)
          }
        })
        .catch(() => undefined)
    } catch {
      // Subscriptions are optional if the preload bridge is unavailable.
    }

    return () => {
      active = false
      unsubscribeState?.()
      unsubscribeBootstrap?.()
      unsubscribeNavigate?.()
    }
  }, [])

  const handleSecretsChanged = useCallback((status: SecretStatus) => {
    setBootstrap((previous) => (previous ? { ...previous, secrets: status } : previous))
  }, [])

  const handleSettingsSaved = useCallback(
    (result: SettingsUpdateResult) => {
      setBootstrap((previous) =>
        previous
          ? { ...previous, settings: result.settings, capabilities: result.capabilities }
          : previous
      )
      void refreshBootstrap()
    },
    [refreshBootstrap]
  )


  return (
    <main className="dashboard">
      <header className="dashboard__header">
        <div>
          <p className="eyebrow">Desktop dictation</p>
          <h1>VoxPaste</h1>
          <p className="lede">
            Speak into any app. Groq or OpenRouter writes the raw transcript, DeepSeek or OpenRouter
            cleans it up, and the text is yours to paste.
          </p>
        </div>
        {bootstrap ? <span className="version-chip">v{bootstrap.appVersion}</span> : null}
      </header>

      {bootstrap?.notices.length ? (
        <section className="banner banner--warning" aria-label="Startup notices">
          <strong>Recovery notices</strong>
          <ul>
            {bootstrap.notices.map((notice) => (
              <li key={notice}>{notice}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {bootstrap?.secrets.storage === 'memory-only' ? (
        <section className="banner banner--warning" role="status">
          <strong>Keys cannot be encrypted on this desktop.</strong> API keys stay in memory for this
          session only. They are cleared when you quit and are not written to disk.
        </section>
      ) : null}

      {!bootstrap && bootstrapError ? (
        <section className="panel panel--error" role="alert">
          <h2>Could not load the dashboard</h2>
          <p>{bootstrapError}</p>
          <button type="button" className="button button--primary" onClick={() => void refreshBootstrap()}>
            Try again
          </button>
        </section>
      ) : null}

      {!bootstrap && !bootstrapError ? (
        <section className="panel" role="status">
          <p>Loading settings...</p>
        </section>
      ) : null}

      {bootstrap ? (
        <>
          <nav className="tabs" aria-label="Dashboard sections">
            {DASHBOARD_VIEWS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`tabs__button${view === item.id ? ' tabs__button--active' : ''}`}
                aria-current={view === item.id ? 'page' : undefined}
                onClick={() => setView(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="dashboard__content">
            {view === 'setup' ? (
              <SetupView
                bootstrap={bootstrap}
                onSecretsChanged={handleSecretsChanged}
                onGoToDictation={() => setView('dictation')}
              />
            ) : null}

            {view === 'dictation' ? (
              <DictationView
                bootstrap={bootstrap}
                state={dictationState}
                onGoToSetup={() => setView('setup')}
                onSettingsSaved={handleSettingsSaved}
              />
            ) : null}

            {view === 'history' ? <HistoryView bootstrap={bootstrap} /> : null}

            {view === 'settings' ? (
              <SettingsView bootstrap={bootstrap} onSettingsSaved={handleSettingsSaved} />
            ) : null}

          </div>
        </>
      ) : null}
    </main>
  )
}
