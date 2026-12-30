// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from '../../src/renderer/dashboard/App'
import { createFakeFlowApi, makeBootstrap, makeHistoryEntry, type FakeFlowApi } from './fake-flow-api'

afterEach(() => {
  cleanup()
})

function setup(api: FakeFlowApi): FakeFlowApi {
  window.flowApi = api
  return api
}

describe('Dashboard setup and missing keys', () => {
  it('starts on Setup when no Groq key is configured, shows notices, saves and clears keys', async () => {
    const api = setup(
      createFakeFlowApi(
        makeBootstrap({
          secrets: {
            groqConfigured: false,
            deepseekConfigured: false,
            openrouterConfigured: false,
            storage: 'memory-only'
          },
          notices: ['The settings file could not be read. A backup was kept.']
        })
      )
    )

    render(<App />)

    expect(await screen.findByRole('heading', { name: 'Connect your API keys' })).toBeTruthy()
    expect(screen.getByText(/The settings file could not be read/)).toBeTruthy()
    expect(screen.getByText(/API keys stay in memory for this session only/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Go to Dictation' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Save Groq key' }))
    expect(await screen.findByText('Enter your Groq API key first.')).toBeTruthy()
    expect(api.setSecret).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Groq API key'), {
      target: { value: '  gsk_test_key  ' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Groq key' }))

    expect(await screen.findByText('Groq key saved.')).toBeTruthy()
    expect(api.setSecret).toHaveBeenCalledWith('groq', 'gsk_test_key')
    expect((screen.getByLabelText('Groq API key') as HTMLInputElement).value).toBe('')
    expect(screen.getAllByText('Configured')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Go to Dictation' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Clear Groq key' }))
    expect(await screen.findByText('Groq key cleared.')).toBeTruthy()
    expect(api.clearSecret).toHaveBeenCalledWith('groq')
    expect(screen.queryByText('Configured')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Go to Dictation' })).toBeNull()
  })

  it('shows secret errors without hiding the form', async () => {
    const api = setup(createFakeFlowApi(makeBootstrap({ secrets: {
      groqConfigured: false,
      deepseekConfigured: false,
      openrouterConfigured: false,
      storage: 'encrypted'
    } })))
    vi.mocked(api.setSecret).mockResolvedValueOnce({
      ok: false,
      error: { code: 'SECRET_STORAGE_FAILED', message: 'Could not save the API key.', retryable: true }
    })

    render(<App />)
    await screen.findByRole('heading', { name: 'Connect your API keys' })
    fireEvent.change(screen.getByLabelText('Groq API key'), { target: { value: 'gsk_test' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Groq key' }))

    expect(await screen.findByText('Could not save the API key.')).toBeTruthy()
    expect((screen.getByLabelText('Groq API key') as HTMLInputElement).value).toBe('gsk_test')
  })

  it('sends the user to Setup when starting dictation without a Groq key', async () => {
    const api = setup(
      createFakeFlowApi(makeBootstrap({ secrets: {
      groqConfigured: false,
      deepseekConfigured: false,
      openrouterConfigured: false,
      storage: 'encrypted'
    } }))
    )

    render(<App />)
    await screen.findByRole('heading', { name: 'Connect your API keys' })

    fireEvent.click(screen.getByRole('button', { name: 'Dictation' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }))

    expect(await screen.findByRole('heading', { name: 'Connect your API keys' })).toBeTruthy()
    expect(api.dictationCommand).not.toHaveBeenCalled()
  })
})

describe('Dashboard dictation controls', () => {
  it('starts, stops, recovers failures, and shows the latest result', async () => {
    const api = setup(createFakeFlowApi(makeBootstrap()))
    render(<App />)

    await screen.findByRole('heading', { name: 'Dictation' })
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }))
    await waitFor(() => expect(api.dictationCommand).toHaveBeenCalledWith('start'))

    await act(async () => {
      api.emitDictationState({ phase: 'recording', sessionId: 'sess-1', elapsedMs: 2000 })
    })
    expect(screen.getByRole('button', { name: 'Stop dictation' })).toBeTruthy()
    expect(screen.getByText(/Recording in progress/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Stop dictation' }))
    await waitFor(() => expect(api.dictationCommand).toHaveBeenCalledWith('stop'))

    await act(async () => {
      api.emitDictationState({
        phase: 'transcription_failed',
        sessionId: 'sess-1',
        pending: {
          durationMs: 1200,
          error: { code: 'GROQ_TIMEOUT', message: 'Groq took too long to answer.', retryable: true }
        }
      })
    })
    expect(screen.getByText('Groq took too long to answer.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry transcription' }))
    await waitFor(() => expect(api.dictationCommand).toHaveBeenCalledWith('retry'))
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }))
    await waitFor(() => expect(api.dictationCommand).toHaveBeenCalledWith('discard'))

    await act(async () => {
      api.emitDictationState({
        phase: 'idle',
        message: 'Copied. Press Ctrl+V.',
        resultPreview: 'Final dictated text.',
        warning: 'DeepSeek is not configured. The raw transcript was used.',
        insertion: 'copied',
        clipboardWritten: true
      })
    })
    expect(screen.getByText('Final dictated text.')).toBeTruthy()
    expect(screen.getByText('Copied. Press Ctrl+V.')).toBeTruthy()
    expect(screen.getByText(/DeepSeek is not configured/)).toBeTruthy()
  })

  it('shows command errors from the main process', async () => {
    const api = setup(createFakeFlowApi(makeBootstrap()))
    vi.mocked(api.dictationCommand).mockResolvedValueOnce({
      ok: false,
      error: { code: 'GROQ_KEY_MISSING', message: 'Add a Groq API key in Setup.', retryable: false }
    })
    render(<App />)
    await screen.findByRole('heading', { name: 'Dictation' })
    fireEvent.click(screen.getByRole('button', { name: 'Start dictation' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText('Add a Groq API key in Setup.')).toBeTruthy()
  })

  it('switches views when the tray sends a navigation event and applies bootstrap updates', async () => {
    const api = setup(createFakeFlowApi(makeBootstrap()))
    render(<App />)
    await screen.findByRole('heading', { name: 'Dictation' })

    await act(async () => {
      api.emitNavigate('history')
    })
    expect(await screen.findByRole('heading', { name: 'History' })).toBeTruthy()

    await act(async () => {
      api.emitNavigate('settings')
    })
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeTruthy()

    await act(async () => {
      api.emitBootstrap(makeBootstrap({ notices: ['History file recovered.'] }))
    })
    expect(await screen.findByText('History file recovered.')).toBeTruthy()
  })
})

describe('Dashboard history', () => {
  const entryTwo = makeHistoryEntry({
    id: 'entry-2',
    createdAt: '2026-12-17T11:00:00.000Z',
    rawTranscript: 'raw transcript two',
    finalText: 'Final text two.',
    requestedMode: 'clean'
  })
  const entryOne = makeHistoryEntry({
    id: 'entry-1',
    createdAt: '2026-12-17T10:00:00.000Z',
    rawTranscript: 'raw transcript one',
    finalText: 'Final text one.',
    requestedMode: 'formal',
    insertion: 'pasted',
    cleanupStatus: 'fallback',
    warning: 'DeepSeek fallback was used.'
  })

  it('lists newest first, copies, expands raw text, recleans, deletes, and clears with confirmation', async () => {
    const api = setup(createFakeFlowApi(makeBootstrap(), [entryTwo, entryOne]))
    render(<App />)
    await screen.findByRole('heading', { name: 'Dictation' })
    fireEvent.click(screen.getByRole('button', { name: 'History' }))

    await screen.findByText('Final text two.')
    const items = screen.getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]!.textContent).toContain('Final text two.')
    expect(items[1]!.textContent).toContain('Final text one.')
    expect(items[1]!.textContent).toContain('DeepSeek fallback was used.')

    fireEvent.click(screen.getByRole('button', { name: 'Copy final text for entry 1' }))
    await waitFor(() => expect(api.copyText).toHaveBeenCalledWith('Final text two.'))
    expect(await screen.findByText('Final text copied.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Copy raw transcript for entry 1' }))
    await waitFor(() => expect(api.copyText).toHaveBeenCalledWith('raw transcript two'))

    expect(screen.queryByText('raw transcript two')).toBeNull()
    const toggle = screen.getByRole('button', { name: 'Show raw transcript for entry 1' })
    fireEvent.click(toggle)
    expect(screen.getByText('raw transcript two')).toBeTruthy()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Hide raw transcript for entry 1' }))
    expect(screen.queryByText('raw transcript two')).toBeNull()

    vi.mocked(api.recleanHistoryEntry).mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'DEEPSEEK_KEY_MISSING',
        message: 'Add a DeepSeek API key to rerun cleanup.',
        retryable: false
      }
    })
    fireEvent.change(screen.getByLabelText('Rerun cleanup mode for entry 1'), {
      target: { value: 'formal' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Rerun cleanup for entry 1' }))
    expect(await screen.findByText('Add a DeepSeek API key to rerun cleanup.')).toBeTruthy()
    expect(api.recleanHistoryEntry).toHaveBeenCalledWith('entry-2', 'formal')
    expect(screen.getByText('Final text two.')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Rerun cleanup mode for entry 1'), {
      target: { value: 'concise' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Rerun cleanup for entry 1' }))
    expect(await screen.findByText('Recleaned (concise): raw transcript two')).toBeTruthy()
    expect(screen.queryByText('Final text two.')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Delete history entry 2' }))
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1))
    expect(screen.getByText('Recleaned (concise): raw transcript two')).toBeTruthy()
    expect(screen.queryByText('Final text one.')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Clear all history' }))
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(api.clearHistory).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Clear all history' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm clear all' }))
    await waitFor(() => expect(api.clearHistory).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('No dictations yet')).toBeTruthy()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('keeps the dialog and shows the error when clearing fails', async () => {
    const api = setup(createFakeFlowApi(makeBootstrap(), [entryTwo]))
    vi.mocked(api.clearHistory).mockResolvedValueOnce({
      ok: false,
      error: { code: 'HISTORY_WRITE_FAILED', message: 'Could not clear history.', retryable: true }
    })
    render(<App />)
    await screen.findByRole('heading', { name: 'Dictation' })
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    await screen.findByText('Final text two.')

    fireEvent.click(screen.getByRole('button', { name: 'Clear all history' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm clear all' }))
    expect(await screen.findByText('Could not clear history.')).toBeTruthy()
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    expect(screen.getByText('Final text two.')).toBeTruthy()
  })

  it('shows a load error with a working retry', async () => {
    const api = setup(createFakeFlowApi(makeBootstrap(), [entryTwo]))
    vi.mocked(api.listHistory).mockRejectedValueOnce(new Error('disk error'))
    render(<App />)
    await screen.findByRole('heading', { name: 'Dictation' })
    fireEvent.click(screen.getByRole('button', { name: 'History' }))

    expect(await screen.findByText('Could not load history. Try again.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Final text two.')).toBeTruthy()
  })
})
