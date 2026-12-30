import { useCallback, useEffect, useRef, useState } from 'react'
import { isCleanupMode } from '../../shared/modes'
import type { Bootstrap, CleanupMode, HistoryEntry } from '../../shared/types'
import { formatDateTime, INSERTION_LABELS, modeLabel } from './labels'

interface HistoryViewProps {
  bootstrap: Bootstrap
}

const CLEANUP_STATUS_LABELS: Record<HistoryEntry['cleanupStatus'], string> = {
  applied: 'Cleaned up',
  skipped: 'Cleanup skipped',
  fallback: 'Original wording used'
}

function defaultModeFor(entry: HistoryEntry): CleanupMode {
  return isCleanupMode(entry.requestedMode) ? entry.requestedMode : 'clean'
}

export default function HistoryView({ bootstrap }: HistoryViewProps) {
  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({})
  const [copyFeedback, setCopyFeedback] = useState<Record<string, string>>({})
  const [rerunModes, setRerunModes] = useState<Record<string, CleanupMode>>({})
  const [busyId, setBusyId] = useState<string | null>(null)
  const [clearConfirm, setClearConfirm] = useState(false)
  const [clearError, setClearError] = useState<string | null>(null)
  const [clearing, setClearing] = useState(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(null)
    void (async () => {
      try {
        const list = await window.flowApi.listHistory()
        if (!cancelled) {
          setEntries(Array.isArray(list) ? list : [])
        }
      } catch {
        if (!cancelled) {
          setLoadError('Could not load history. Try again.')
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [reloadToken])

  const reload = useCallback(() => {
    setReloadToken((token) => token + 1)
  }, [])

  const setEntryError = (id: string, message: string | null): void => {
    setActionErrors((previous) => {
      const next = { ...previous }
      if (message === null) {
        delete next[id]
      } else {
        next[id] = message
      }
      return next
    })
  }

  const copyText = async (id: string, text: string, label: string): Promise<void> => {
    setCopyFeedback((previous) => ({ ...previous, [id]: '' }))
    try {
      const result = await window.flowApi.copyText(text)
      if (!mountedRef.current) {
        return
      }
      setCopyFeedback((previous) => ({
        ...previous,
        [id]: result.ok ? `${label} copied.` : result.error.message
      }))
    } catch {
      if (mountedRef.current) {
        setCopyFeedback((previous) => ({ ...previous, [id]: 'Could not copy the text. Try again.' }))
      }
    }
  }

  const deleteEntry = async (id: string): Promise<void> => {
    setEntryError(id, null)
    setBusyId(id)
    try {
      const result = await window.flowApi.deleteHistoryEntry(id)
      if (!mountedRef.current) {
        return
      }
      if (result.ok) {
        setEntries((previous) => previous.filter((entry) => entry.id !== id))
      } else {
        setEntryError(id, result.error.message)
      }
    } catch {
      if (mountedRef.current) {
        setEntryError(id, 'Could not delete this entry. Try again.')
      }
    } finally {
      if (mountedRef.current) {
        setBusyId(null)
      }
    }
  }

  const recleanEntry = async (entry: HistoryEntry): Promise<void> => {
    const mode = rerunModes[entry.id] ?? defaultModeFor(entry)
    setEntryError(entry.id, null)
    setBusyId(entry.id)
    try {
      const result = await window.flowApi.recleanHistoryEntry(entry.id, mode)
      if (!mountedRef.current) {
        return
      }
      if (result.ok) {
        setEntries((previous) =>
          previous.map((item) => (item.id === entry.id ? result.value : item))
        )
        setRerunModes((previous) => ({ ...previous, [entry.id]: result.value.requestedMode }))
      } else {
        // Keep the old text visible and report why the reclean failed.
        setEntryError(entry.id, result.error.message)
      }
    } catch {
      if (mountedRef.current) {
        setEntryError(entry.id, 'Could not rerun cleanup. Try again.')
      }
    } finally {
      if (mountedRef.current) {
        setBusyId(null)
      }
    }
  }

  const toggleExpanded = (id: string): void => {
    setExpandedIds((previous) => {
      const next = new Set(previous)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  }

  const confirmClearAll = async (): Promise<void> => {
    setClearError(null)
    setClearing(true)
    try {
      const result = await window.flowApi.clearHistory()
      if (!mountedRef.current) {
        return
      }
      if (result.ok) {
        setEntries([])
        setClearConfirm(false)
      } else {
        setClearError(result.error.message)
      }
    } catch {
      if (mountedRef.current) {
        setClearError('Could not clear history. Try again.')
      }
    } finally {
      if (mountedRef.current) {
        setClearing(false)
      }
    }
  }

  return (
    <section aria-labelledby="history-heading" className="view">
      <div className="view__header">
        <div>
          <p className="eyebrow">Recent dictation</p>
          <h2 id="history-heading">History</h2>
          <p className="muted">The newest 100 dictations, newest first.</p>
        </div>
        <button
          type="button"
          className="button button--danger-outline"
          onClick={() => {
            setClearError(null)
            setClearConfirm(true)
          }}
          disabled={entries.length === 0 || clearing}
        >
          Clear all history
        </button>
      </div>

      {clearConfirm ? (
        <section
          className="dialog-card"
          role="alertdialog"
          aria-labelledby="clear-history-title"
          aria-describedby="clear-history-description"
        >
          <h3 id="clear-history-title">Clear all history?</h3>
          <p id="clear-history-description">
            This removes every saved transcript from this computer. It cannot be undone.
          </p>
          {clearError ? (
            <p className="inline-error" role="alert">
              {clearError}
            </p>
          ) : null}
          <div className="button-row">
            <button
              type="button"
              className="button button--danger"
              onClick={() => void confirmClearAll()}
              disabled={clearing}
            >
              Confirm clear all
            </button>
            <button
              type="button"
              className="button"
              onClick={() => {
                setClearConfirm(false)
                setClearError(null)
              }}
              disabled={clearing}
            >
              Cancel
            </button>
          </div>
        </section>
      ) : null}

      {loadError ? (
        <section className="panel panel--error" role="alert">
          <p>{loadError}</p>
          <button type="button" className="button" onClick={reload}>
            Retry
          </button>
        </section>
      ) : null}

      {loading ? (
        <section className="panel" role="status">
          <p>Loading history...</p>
        </section>
      ) : null}

      {!loading && !loadError && entries.length === 0 ? (
        <section className="panel">
          <h3>No dictations yet</h3>
          <p className="muted">Your finished dictations will appear here after you stop recording.</p>
        </section>
      ) : null}

      {!loading && !loadError && entries.length > 0 ? (
        <ol className="history-list">
          {entries.map((entry, index) => {
            const entryNumber = index + 1
            const expanded = expandedIds.has(entry.id)
            const mode = rerunModes[entry.id] ?? defaultModeFor(entry)
            const busy = busyId === entry.id
            const error = actionErrors[entry.id]
            const feedback = copyFeedback[entry.id]
            const modeOptions = bootstrap.modes
            return (
              <li key={entry.id} className="card history-card">
                <div className="history-card__meta">
                  <time dateTime={entry.createdAt}>{formatDateTime(entry.createdAt)}</time>
                  <span className="pill">{modeLabel(entry.requestedMode)}</span>
                  <span className="pill">{CLEANUP_STATUS_LABELS[entry.cleanupStatus]}</span>
                  {entry.insertion === 'pasted' ? (
                    <span className="pill pill--ok">{INSERTION_LABELS[entry.insertion]}</span>
                  ) : (
                    <span className="pill">Copied to clipboard</span>
                  )}
                </div>

                <p className="history-card__final">{entry.finalText}</p>

                {entry.warning ? <p className="inline-warning">{entry.warning}</p> : null}
                {error ? (
                  <p className="inline-error" role="alert">
                    {error}
                  </p>
                ) : null}

                {expanded ? (
                  <div className="history-card__raw">
                    <p className="result-box__label">Raw transcript</p>
                    <p className="result-box__text">{entry.rawTranscript}</p>
                  </div>
                ) : null}

                <div className="history-card__actions">
                  <button
                    type="button"
                    className="button button--small"
                    aria-expanded={expanded}
                    aria-label={`${expanded ? 'Hide' : 'Show'} raw transcript for entry ${entryNumber}`}
                    onClick={() => toggleExpanded(entry.id)}
                  >
                    {expanded ? 'Hide raw transcript' : 'Show raw transcript'}
                  </button>
                  <button
                    type="button"
                    className="button button--small"
                    aria-label={`Copy final text for entry ${entryNumber}`}
                    onClick={() => void copyText(entry.id, entry.finalText, 'Final text')}
                  >
                    Copy final text
                  </button>
                  <button
                    type="button"
                    className="button button--small"
                    aria-label={`Copy raw transcript for entry ${entryNumber}`}
                    onClick={() => void copyText(entry.id, entry.rawTranscript, 'Raw transcript')}
                  >
                    Copy raw transcript
                  </button>
                  <button
                    type="button"
                    className="button button--small button--danger-outline"
                    aria-label={`Delete history entry ${entryNumber}`}
                    onClick={() => void deleteEntry(entry.id)}
                    disabled={busy}
                  >
                    Delete
                  </button>
                </div>

                <div className="history-card__reclean">
                  <label className="field field--inline" htmlFor={`reclean-mode-${entry.id}`}>
                    <span className="field__label">Rerun cleanup mode</span>
                    <select
                      id={`reclean-mode-${entry.id}`}
                      className="input"
                      aria-label={`Rerun cleanup mode for entry ${entryNumber}`}
                      value={mode}
                      onChange={(event) =>
                        setRerunModes((previous) => ({
                          ...previous,
                          [entry.id]: event.target.value as CleanupMode
                        }))
                      }
                      disabled={busy}
                    >
                      {modeOptions.map((modeId) => (
                        <option key={modeId} value={modeId}>
                          {modeLabel(modeId)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="button button--small"
                    aria-label={`Rerun cleanup for entry ${entryNumber}`}
                    onClick={() => void recleanEntry(entry)}
                    disabled={busy}
                  >
                    {busy ? 'Working...' : 'Rerun cleanup'}
                  </button>
                </div>

                {feedback ? (
                  <p className="inline-success" role="status">
                    {feedback}
                  </p>
                ) : null}
              </li>
            )
          })}
        </ol>
      ) : null}
    </section>
  )
}
