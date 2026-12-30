// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Overlay from '../../src/renderer/overlay/Overlay'
import { createFakeFlowApi, type FakeFlowApi } from './fake-flow-api'

const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
const originalMediaRecorder = (globalThis as { MediaRecorder?: unknown }).MediaRecorder

interface FakeTrack {
  stop: ReturnType<typeof vi.fn>
}

class FakeMediaRecorder {
  static isTypeSupported = vi.fn(() => true)
  static instances: FakeMediaRecorder[] = []
  mimeType: string
  state: 'inactive' | 'recording' = 'inactive'
  private listeners = new Map<string, Array<(event: unknown) => void>>()

  constructor(_stream: unknown, options?: { mimeType?: string }) {
    this.mimeType = options?.mimeType ?? 'audio/webm'
    FakeMediaRecorder.instances.push(this)
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  start(): void {
    this.state = 'recording'
  }

  stop(): void {
    if (this.state === 'inactive') {
      return
    }
    this.state = 'inactive'
    const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: this.mimeType })
    this.dispatch('dataavailable', { data: blob })
    this.dispatch('stop', {})
  }

  dispatch(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event)
    }
  }
}

function installCaptureMocks(
  getUserMedia: ReturnType<typeof vi.fn>,
  tracks: FakeTrack[] = [{ stop: vi.fn() }]
): FakeTrack[] {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia }
  })
  ;(globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeMediaRecorder
  FakeMediaRecorder.instances = []
  return tracks
}

afterEach(() => {
  cleanup()
  FakeMediaRecorder.instances = []
  if (originalMediaDevices) {
    Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices)
  } else {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
  }
  if (originalMediaRecorder === undefined) {
    delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder
  } else {
    ;(globalThis as { MediaRecorder?: unknown }).MediaRecorder = originalMediaRecorder
  }
})

function setup(): FakeFlowApi {
  const api = createFakeFlowApi()
  window.flowApi = api
  return api
}

describe('Overlay states and actions', () => {
  it('shows idle ready state with a Start button', () => {
    setup()
    render(<Overlay />)
    expect(screen.getByText('Dictation is ready')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy()
  })

  it('shows recording status, timer, meter, and Stop button; Stop sends the command', async () => {
    const api = setup()
    const getUserMedia = vi.fn(
      async () =>
        ({
          getTracks: () => [{ stop: vi.fn() }]
        }) as unknown as MediaStream
    )
    installCaptureMocks(getUserMedia)
    render(<Overlay />)

    await act(async () => {
      api.emitDictationState({ phase: 'recording', sessionId: 'sess-ui' })
    })

    expect(screen.getByText('Recording')).toBeTruthy()
    expect(screen.getByLabelText('Recording time').textContent).toBe('00:00')
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull()

    await waitFor(() => expect(FakeMediaRecorder.instances.length).toBe(1))

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() =>
      expect(api.dictationCommand).toHaveBeenCalledWith('stop')
    )

    await act(async () => {
      api.emitDictationState({ phase: 'idle', message: 'Stopped.' })
    })
    await waitFor(() => expect(api.recorderComplete).toHaveBeenCalled())
  })

  it('syncs the current state on mount so events sent before load are not lost', async () => {
    const api = setup()
    vi.mocked(api.syncDictationState).mockResolvedValueOnce({
      ok: true,
      value: {
        phase: 'idle',
        message: 'Copied. Press Ctrl+V.',
        resultPreview: 'Synced text',
        insertion: 'copied',
        clipboardWritten: true
      }
    })

    render(<Overlay />)

    await waitFor(() => expect(screen.getByText('Synced text')).toBeTruthy())
    expect(api.syncDictationState).toHaveBeenCalledTimes(1)
  })

  it('shows busy phases without Start or Stop', async () => {
    const api = setup()
    render(<Overlay />)

    await act(async () => {
      api.emitDictationState({ phase: 'transcribing' })
    })
    expect(screen.getByText('Transcribing...')).toBeTruthy()

    await act(async () => {
      api.emitDictationState({ phase: 'cleaning' })
    })
    expect(screen.getByText('Cleaning up...')).toBeTruthy()

    await act(async () => {
      api.emitDictationState({ phase: 'inserting' })
    })
    expect(screen.getByText('Inserting...')).toBeTruthy()

    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
  })

  it('shows the copied hint for the result state', async () => {
    const api = setup()
    render(<Overlay />)
    await act(async () => {
      api.emitDictationState({
        phase: 'idle',
        message: 'Copied. Press Ctrl+V.',
        resultPreview: 'Hello from dictation',
        insertion: 'copied',
        clipboardWritten: true
      })
    })
    expect(screen.getByText('Copied. Press Ctrl+V.')).toBeTruthy()
    expect(screen.getByText('Hello from dictation')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy()
  })

  it('offers a Copy button when clipboard writing failed', async () => {
    const api = setup()
    render(<Overlay />)
    await act(async () => {
      api.emitDictationState({
        phase: 'idle',
        message: 'Clipboard copy failed. Use Copy.',
        resultPreview: 'Copy me',
        insertion: 'copied',
        clipboardWritten: false
      })
    })

    expect(screen.getByText('Clipboard copy failed. Use Copy.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(api.copyText).toHaveBeenCalledWith('Copy me'))
    await waitFor(() => expect(screen.getByText('Copied.')).toBeTruthy())
  })

  it('shows failure details and sends Retry and Discard commands', async () => {
    const api = setup()
    render(<Overlay />)
    await act(async () => {
      api.emitDictationState({
        phase: 'transcription_failed',
        sessionId: 'sess-fail',
        pending: {
          durationMs: 1200,
          error: {
            code: 'GROQ_NETWORK',
            message: 'Could not reach Groq.',
            retryable: true
          }
        }
      })
    })

    expect(screen.getByText('Could not reach Groq.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(api.dictationCommand).toHaveBeenCalledWith('retry'))
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(api.dictationCommand).toHaveBeenCalledWith('discard'))
  })

  it('shows local errors when a command fails', async () => {
    const api = setup()
    vi.mocked(api.dictationCommand).mockResolvedValueOnce({
      ok: false,
      error: { code: 'GROQ_KEY_MISSING', message: 'Add a Groq API key in Setup.', retryable: false }
    })
    render(<Overlay />)
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Add a Groq API key in Setup.'))
  })
})

describe('Overlay recording capture bridge', () => {
  it('streams recorded bytes to recorderComplete and stops the microphone track', async () => {
    const api = setup()
    const tracks: FakeTrack[] = [{ stop: vi.fn() }]
    const getUserMedia = vi.fn(
      async () =>
        ({
          getTracks: () => tracks
        }) as unknown as MediaStream
    )
    installCaptureMocks(getUserMedia, tracks)

    render(<Overlay />)
    await act(async () => {
      api.emitDictationState({ phase: 'recording', sessionId: 'sess-capture' })
    })
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: false }))
    await waitFor(() => expect(FakeMediaRecorder.instances[0]?.state).toBe('recording'))

    await act(async () => {
      api.emitDictationState({ phase: 'transcribing' })
    })

    await waitFor(() => expect(api.recorderComplete).toHaveBeenCalledTimes(1))
    const payload = vi.mocked(api.recorderComplete).mock.calls[0]![0]
    expect(payload.sessionId).toBe('sess-capture')
    expect(payload.mimeType).toBe('audio/webm;codecs=opus')
    expect(payload.bytes).toBeInstanceOf(Uint8Array)
    expect(Array.from(payload.bytes)).toEqual([1, 2, 3, 4])
    expect(typeof payload.durationMs).toBe('number')
    await waitFor(() => expect(tracks[0]!.stop).toHaveBeenCalled())
  })

  it('reports MIC_DENIED when the microphone permission is rejected', async () => {
    const api = setup()
    const denied = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
    const getUserMedia = vi.fn(async () => {
      throw denied
    })
    installCaptureMocks(getUserMedia)

    render(<Overlay />)
    await act(async () => {
      api.emitDictationState({ phase: 'recording', sessionId: 'sess-denied' })
    })

    await waitFor(() =>
      expect(api.recorderFailed).toHaveBeenCalledWith({ sessionId: 'sess-denied', code: 'MIC_DENIED' })
    )
    expect(api.recorderComplete).not.toHaveBeenCalled()
  })

  it('reports NO_AUDIO when the recording is empty', async () => {
    const api = setup()
    const getUserMedia = vi.fn(
      async () =>
        ({
          getTracks: () => [{ stop: vi.fn() }]
        }) as unknown as MediaStream
    )
    installCaptureMocks(getUserMedia)
    class EmptyRecorder extends FakeMediaRecorder {
      override stop(): void {
        this.state = 'inactive'
        const empty = new Blob([], { type: this.mimeType })
        this.dispatch('dataavailable', { data: empty })
        this.dispatch('stop', {})
      }
    }
    ;(globalThis as { MediaRecorder?: unknown }).MediaRecorder = EmptyRecorder

    render(<Overlay />)
    await act(async () => {
      api.emitDictationState({ phase: 'recording', sessionId: 'sess-empty' })
    })
    await waitFor(() => expect(getUserMedia).toHaveBeenCalled())
    await act(async () => {
      api.emitDictationState({ phase: 'transcribing' })
    })

    await waitFor(() =>
      expect(api.recorderFailed).toHaveBeenCalledWith({ sessionId: 'sess-empty', code: 'NO_AUDIO' })
    )
    expect(api.recorderComplete).not.toHaveBeenCalled()
  })
})
