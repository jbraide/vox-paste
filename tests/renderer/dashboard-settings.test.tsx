// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from '../../src/renderer/dashboard/App'
import { createFakeFlowApi, makeBootstrap, type FakeFlowApi } from './fake-flow-api'

afterEach(() => {
  cleanup()
})

function setup(api: FakeFlowApi): FakeFlowApi {
  window.flowApi = api
  return api
}

async function openSettings(api: FakeFlowApi): Promise<void> {
  setup(api)
  render(<App />)
  await screen.findByRole('heading', { name: 'Dictation' })
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  await screen.findByRole('heading', { name: 'Settings' })
}

describe('Dashboard settings', () => {
  it('explains unavailable hold-to-talk and paste, validates before the bridge, and saves valid fields', async () => {
    const api = createFakeFlowApi(
      makeBootstrap({
        settings: {
          ...makeBootstrap().settings,
          models: [
            {
              id: 'groq:transcription:whisper-test-model',
              provider: 'groq',
              task: 'transcription',
              model: 'whisper-test-model',
              enabled: true
            }
          ]
        },
        capabilities: {
          hotkeyRegistered: false,
          hotkeyDetail: 'The desktop shortcut portal is not available.',
          holdToTalkAvailable: false,
          pasteBackend: 'none',
          automaticPasteAvailable: false
        },
        autostartState: false
      })
    )
    await openSettings(api)

    expect(screen.getByText(/Hold-to-talk is not available on this desktop/)).toBeTruthy()
    expect(
      (screen.getByRole('option', { name: 'Hold to talk' }) as HTMLOptionElement).disabled
    ).toBe(true)
    expect(screen.getByLabelText('Automatic paste')).toHaveProperty('disabled', true)
    expect(screen.getByText(/Current shortcut is not registered/)).toBeTruthy()
    expect(screen.getByText(/No paste helper is available/)).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Shortcut'), { target: { value: 'Space+Ctrl' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(
      await screen.findByText(/Shortcut must list modifiers first and end with one key/)
    ).toBeTruthy()
    expect(api.updateSettings).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Shortcut'), { target: { value: 'Ctrl+Alt+K' } })
    fireEvent.change(screen.getByLabelText('Default cleanup mode'), {
      target: { value: 'formal' }
    })
    fireEvent.change(screen.getByLabelText('Spoken language'), { target: { value: 'en' } })
    fireEvent.change(screen.getByLabelText('Groq transcription model'), {
      target: { value: 'whisper-test-model' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.updateSettings).mock.calls[0]![0]).toMatchObject({
      hotkey: 'Ctrl+Alt+K',
      activationMode: 'toggle',
      defaultCleanupMode: 'formal',
      language: 'en',
      groqModel: 'whisper-test-model',
      automaticPaste: true,
      launchAtLogin: false
    })
    expect(await screen.findByText('Settings saved.')).toBeTruthy()
    await waitFor(() => expect(api.getBootstrap).toHaveBeenCalledTimes(2))
  })

  it('shows the main-process error when a save is rejected', async () => {
    const api = createFakeFlowApi(makeBootstrap())
    vi.mocked(api.updateSettings).mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'SHORTCUT_UNAVAILABLE',
        message: 'That shortcut could not be registered on this desktop.',
        retryable: true
      }
    })
    await openSettings(api)

    fireEvent.change(screen.getByLabelText('Shortcut'), { target: { value: 'Ctrl+Alt+J' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText('That shortcut could not be registered on this desktop.')).toBeTruthy()
    expect(screen.queryByText('Settings saved.')).toBeNull()
  })

  it('adds, validates, edits, and removes dictionary terms and replacement rules before saving', async () => {
    const api = createFakeFlowApi(
      makeBootstrap({
        settings: makeBootstrap().settings
      })
    )
    await openSettings(api)

    fireEvent.change(screen.getByLabelText('New dictionary term'), {
      target: { value: 'Fresha' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add term' }))
    expect((screen.getByLabelText('Dictionary term 1') as HTMLInputElement).value).toBe('Fresha')

    fireEvent.change(screen.getByLabelText('Dictionary term 1'), {
      target: { value: 'Fresha Health' }
    })
    fireEvent.change(screen.getByLabelText('New dictionary term'), {
      target: { value: 'fresha health' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add term' }))
    expect(await screen.findByText('Dictionary terms must be unique.')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('New dictionary term'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add term' }))
    expect(await screen.findByText('Enter a dictionary term first.')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('New replacement target'), { target: { value: 'gonna' } })
    fireEvent.change(screen.getByLabelText('New replacement value'), { target: { value: 'going to' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }))
    expect((screen.getByLabelText('Replacement target 1') as HTMLInputElement).value).toBe('gonna')
    expect((screen.getByLabelText('Replacement value 1') as HTMLInputElement).value).toBe('going to')

    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }))
    expect(await screen.findByText('Enter the words to find first.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('New replacement target'), { target: { value: 'wanna' } })
    fireEvent.change(screen.getByLabelText('New replacement value'), { target: { value: 'want to' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }))
    expect(screen.getAllByLabelText(/Replacement target/)).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Remove replacement rule 2' }))
    expect(screen.queryByLabelText('Replacement target 2')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.updateSettings).mock.calls[0]![0]).toMatchObject({
      dictionaryTerms: [{ value: 'Fresha Health' }],
      replacementRules: [{ from: 'gonna', to: 'going to' }]
    })
    expect(await screen.findByText('Settings saved.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Remove dictionary term 1' }))
    expect(screen.queryByLabelText('Dictionary term 1')).toBeNull()
  })

  it('pulls models, switches one on, and saves provider and model choices', async () => {
    const api = createFakeFlowApi(makeBootstrap())
    vi.mocked(api.listModels).mockResolvedValueOnce({
      ok: true,
      value: [
        {
          provider: 'openrouter',
          task: 'transcription',
          model: 'openai/whisper-large-v3',
          name: 'Whisper Large v3'
        },
        {
          provider: 'openrouter',
          task: 'cleanup',
          model: 'openai/gpt-4o-mini',
          name: 'GPT-4o mini'
        }
      ]
    })
    await openSettings(api)

    fireEvent.click(screen.getByRole('button', { name: 'Pull models from OpenRouter' }))
    expect(await screen.findByText(/Pulled 2 models from OpenRouter/)).toBeTruthy()
    expect(api.listModels).toHaveBeenCalledWith('openrouter')

    const useCleanup = screen.getByRole('checkbox', {
      name: 'Use openai/gpt-4o-mini for cleanup'
    }) as HTMLInputElement
    expect(useCleanup.checked).toBe(false)
    fireEvent.click(useCleanup)
    expect(useCleanup.checked).toBe(true)

    fireEvent.change(screen.getByLabelText('Transcription provider'), {
      target: { value: 'openrouter' }
    })
    fireEvent.change(screen.getByLabelText('Cleanup provider'), {
      target: { value: 'openrouter' }
    })
    expect(screen.queryByLabelText('OpenRouter transcription model')).toBeTruthy()
    expect(screen.queryByLabelText('OpenRouter cleanup model')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.updateSettings).mock.calls[0]![0]).toMatchObject({
      transcriptionProvider: 'openrouter',
      cleanupProvider: 'openrouter',
      openrouterTranscriptionModel: 'openai/whisper-large-v3',
      openrouterCleanupModel: 'openai/gpt-4o-mini'
    })
  })

  it('shows the main-process error when pulling models fails', async () => {
    const api = createFakeFlowApi(makeBootstrap())
    vi.mocked(api.listModels).mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'GROQ_KEY_MISSING',
        message: 'Add a Groq API key in Setup to pull models.',
        retryable: false
      }
    })
    await openSettings(api)

    fireEvent.click(screen.getByRole('button', { name: 'Pull models from Groq' }))
    expect(await screen.findByText('Add a Groq API key in Setup to pull models.')).toBeTruthy()
  })

  it('saves start on login changes through the bridge', async () => {
    const api = createFakeFlowApi(makeBootstrap({ autostartState: false }))
    await openSettings(api)
    const checkbox = screen.getByLabelText('Start on login') as HTMLInputElement
    expect(checkbox.checked).toBe(false)
    fireEvent.click(checkbox)
    expect(checkbox.checked).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() =>
      expect(vi.mocked(api.updateSettings).mock.calls[0]?.[0]).toMatchObject({ launchAtLogin: true })
    )
  })
})
