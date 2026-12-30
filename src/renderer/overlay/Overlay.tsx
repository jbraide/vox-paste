import { useCallback, useEffect, useRef, useState } from 'react'
import type { DictationCommand, DictationState, RecorderFailedPayload } from '../../shared/types'

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'] as const

const PHASE_LABELS: Record<DictationState['phase'], string> = {
  idle: 'Ready',
  recording: 'Recording',
  transcribing: 'Transcribing...',
  cleaning: 'Cleaning up...',
  inserting: 'Inserting...',
  transcription_failed: 'Transcription failed'
}

function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function classifyMicError(error: unknown): RecorderFailedPayload['code'] {
  const name = error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return 'MIC_DENIED'
  }
  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError'
  ) {
    return 'MIC_UNAVAILABLE'
  }
  return 'CAPTURE_FAILED'
}

function chooseMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') {
    return undefined
  }
  for (const candidate of MIME_CANDIDATES) {
    if (typeof MediaRecorder.isTypeSupported !== 'function' || MediaRecorder.isTypeSupported(candidate)) {
      return candidate
    }
  }
  return undefined
}

export default function Overlay() {
  const [state, setState] = useState<DictationState>({ phase: 'idle' })
  const [elapsedMs, setElapsedMs] = useState(0)
  const [level, setLevel] = useState(0)
  const [localMessage, setLocalMessage] = useState<string | null>(null)
  const [copyMessage, setCopyMessage] = useState<string | null>(null)
  const activeCaptureSession = useRef<string | null>(null)

  useEffect(() => {
    let active = true
    let receivedEvent = false
    const unsubscribe = window.flowApi.onDictationState((next) => {
      if (!active) {
        return
      }
      receivedEvent = true
      setState(next)
      if (next.phase === 'recording') {
        setLocalMessage(null)
        setCopyMessage(null)
      }
    })

    // Sync after subscribing so a state change sent while this page was
    // loading is picked up instead of being lost.
    void window.flowApi
      .syncDictationState()
      .then((result) => {
        if (!active || receivedEvent || !result.ok) {
          return
        }
        setState(result.value)
      })
      .catch(() => undefined)

    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const recordingSessionId = state.phase === 'recording' ? state.sessionId ?? null : null

  useEffect(() => {
    if (recordingSessionId === null) {
      return
    }
    if (activeCaptureSession.current === recordingSessionId) {
      return
    }
    activeCaptureSession.current = recordingSessionId

    const sessionId = recordingSessionId
    let stopped = false
    let terminalSent = false
    let stream: MediaStream | null = null
    let recorder: MediaRecorder | null = null
    let audioContext: AudioContext | null = null
    let animationFrame: number | null = null
    let elapsedTimer: ReturnType<typeof setInterval> | null = null
    let startedAt = 0
    const chunks: Blob[] = []

    const stopMeter = (): void => {
      if (elapsedTimer !== null) {
        clearInterval(elapsedTimer)
        elapsedTimer = null
      }
      if (animationFrame !== null) {
        cancelAnimationFrame(animationFrame)
        animationFrame = null
      }
      if (audioContext) {
        try {
          void audioContext.close()
        } catch {
          // Ignore audio graph cleanup errors.
        }
        audioContext = null
      }
    }

    const stopTracks = (): void => {
      if (stream) {
        for (const track of stream.getTracks()) {
          try {
            track.stop()
          } catch {
            // Ignore track cleanup errors.
          }
        }
        stream = null
      }
    }

    const cleanupMedia = (): void => {
      stopMeter()
      stopTracks()
      if (activeCaptureSession.current === sessionId) {
        activeCaptureSession.current = null
      }
    }

    const reportFailure = async (code: RecorderFailedPayload['code']): Promise<void> => {
      if (terminalSent) {
        return
      }
      terminalSent = true
      try {
        const result = await window.flowApi.recorderFailed({ sessionId, code })
        if (!result.ok) {
          setLocalMessage(result.error.message)
        }
      } catch {
        setLocalMessage('Could not send the recording error.')
      }
    }

    const sendComplete = async (): Promise<void> => {
      if (terminalSent) {
        cleanupMedia()
        return
      }
      terminalSent = true
      stopMeter()
      const durationMs = Math.max(0, Math.round(performance.now() - startedAt))
      const mimeType = recorder?.mimeType || chooseMimeType() || 'audio/webm'
      const blob = new Blob(chunks, { type: mimeType })
      if (blob.size === 0) {
        cleanupMedia()
        try {
          const result = await window.flowApi.recorderFailed({ sessionId, code: 'NO_AUDIO' })
          if (!result.ok) {
            setLocalMessage(result.error.message)
          }
        } catch {
          setLocalMessage('Could not send the recording error.')
        }
        return
      }

      try {
        const buffer = await blob.arrayBuffer()
        const result = await window.flowApi.recorderComplete({
          sessionId,
          bytes: new Uint8Array(buffer),
          mimeType,
          durationMs
        })
        if (!result.ok) {
          setLocalMessage(result.error.message)
        }
      } catch {
        setLocalMessage('Could not send the recording. Try again.')
      } finally {
        cleanupMedia()
      }
    }

    void (async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function' ||
        typeof MediaRecorder === 'undefined'
      ) {
        await reportFailure('CAPTURE_FAILED')
        cleanupMedia()
        return
      }

      let mediaStream: MediaStream
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      } catch (error) {
        await reportFailure(classifyMicError(error))
        cleanupMedia()
        return
      }

      if (stopped) {
        for (const track of mediaStream.getTracks()) {
          try {
            track.stop()
          } catch {
            // Ignore.
          }
        }
        await reportFailure('NO_AUDIO')
        cleanupMedia()
        return
      }

      stream = mediaStream
      const chosen = chooseMimeType()
      try {
        recorder = chosen
          ? new MediaRecorder(mediaStream, { mimeType: chosen, audioBitsPerSecond: 64_000 })
          : new MediaRecorder(mediaStream)
      } catch {
        try {
          recorder = new MediaRecorder(mediaStream)
        } catch {
          await reportFailure('CAPTURE_FAILED')
          cleanupMedia()
          return
        }
      }

      recorder.addEventListener('dataavailable', (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          chunks.push(event.data)
        }
      })
      recorder.addEventListener('error', () => {
        void reportFailure('CAPTURE_FAILED')
        cleanupMedia()
      })

      // Level meter is analyser-only and never connected to the speakers.
      try {
        if (typeof AudioContext !== 'undefined') {
          audioContext = new AudioContext()
          const source = audioContext.createMediaStreamSource(mediaStream)
          const analyser = audioContext.createAnalyser()
          analyser.fftSize = 256
          source.connect(analyser)
          const data = new Uint8Array(analyser.fftSize)
          const tick = (): void => {
            analyser.getByteTimeDomainData(data)
            let sum = 0
            for (const value of data) {
              const centered = (value - 128) / 128
              sum += centered * centered
            }
            const rms = Math.sqrt(sum / data.length)
            setLevel(Math.min(1, rms * 4))
            animationFrame = requestAnimationFrame(tick)
          }
          tick()
        }
      } catch {
        // The meter is optional; recording still works without it.
      }

      startedAt = performance.now()
      setElapsedMs(0)
      setLevel(0)
      elapsedTimer = setInterval(() => {
        setElapsedMs(Math.round(performance.now() - startedAt))
      }, 200)

      try {
        recorder.start()
      } catch {
        await reportFailure('CAPTURE_FAILED')
        cleanupMedia()
        return
      }
    })()

    return () => {
      stopped = true
      stopMeter()
      if (!recorder || terminalSent) {
        stopTracks()
        if (activeCaptureSession.current === sessionId) {
          activeCaptureSession.current = null
        }
        // If getUserMedia is still pending, the async block reports NO_AUDIO
        // after it resolves. If the recorder never started, report it now.
        if (!stream && !terminalSent) {
          // Do not send a failure here when getUserMedia is still pending;
          // the pending promise handles it once it settles.
          const mediaAvailable =
            typeof navigator !== 'undefined' &&
            navigator.mediaDevices &&
            typeof navigator.mediaDevices.getUserMedia === 'function'
          if (!mediaAvailable) {
            void reportFailure('CAPTURE_FAILED')
          }
        }
        return
      }

      if (recorder.state === 'inactive') {
        void sendComplete()
        return
      }

      recorder.addEventListener(
        'stop',
        () => {
          void sendComplete()
        },
        { once: true }
      )
      try {
        recorder.stop()
      } catch {
        void sendComplete()
      }
    }
  }, [recordingSessionId])

  const runCommand = useCallback(async (action: DictationCommand) => {
    setLocalMessage(null)
    setCopyMessage(null)
    try {
      const result = await window.flowApi.dictationCommand(action)
      if (!result.ok) {
        setLocalMessage(result.error.message)
      }
    } catch {
      setLocalMessage('The request failed. Try again.')
    }
  }, [])

  const copyResult = useCallback(async () => {
    if (state.resultPreview === undefined) {
      return
    }
    setCopyMessage(null)
    try {
      const result = await window.flowApi.copyText(state.resultPreview)
      setCopyMessage(result.ok ? 'Copied.' : result.error.message)
    } catch {
      setCopyMessage('Could not copy the text. Try again.')
    }
  }, [state.resultPreview])

  const phase = state.phase
  const isRecording = phase === 'recording'
  const isBusy = phase === 'transcribing' || phase === 'cleaning' || phase === 'inserting'
  const isFailed = phase === 'transcription_failed'
  const hasResult = phase === 'idle' && typeof state.resultPreview === 'string' && state.resultPreview.length > 0
  const label = phase === 'idle' ? state.message ?? 'Dictation is ready' : PHASE_LABELS[phase]
  const showWarning = state.warning !== undefined && state.warning !== state.message

  const meterHeights = [0.35, 0.65, 1, 0.8, 0.55, 0.9, 0.4]

  return (
    <section
      className={`overlay overlay--${phase}${isRecording ? ' overlay--active' : ''}`}
      aria-label="Dictation status"
      aria-live="polite"
    >
      <div className="overlay__row">
        <span
          className={`overlay__dot${isRecording ? ' overlay__dot--recording' : ''}`}
          aria-hidden="true"
        />
        <div className="overlay__body">
          {isRecording ? (
            <div className="overlay__recording-line">
              <span className="overlay__label">Recording</span>
              <span className="overlay__timer" aria-label="Recording time">
                {formatElapsed(elapsedMs)}
              </span>
              <div className="overlay__meter" aria-hidden="true">
                {meterHeights.map((weight, index) => (
                  <span
                    key={index}
                    className="overlay__meter-bar"
                    style={{ transform: `scaleY(${Math.max(0.18, weight * (0.35 + level * 0.9))})` }}
                  />
                ))}
              </div>
            </div>
          ) : (
            <div className="overlay__message-line">
              <span className="overlay__label">{label}</span>
            </div>
          )}

          {hasResult ? (
            <p className="overlay__result" title={state.resultPreview}>
              {state.resultPreview}
            </p>
          ) : null}

          {isFailed && state.pending?.error.message ? (
            <p className="overlay__warning" role="alert">
              {state.pending.error.message}
            </p>
          ) : null}

          {showWarning && state.warning ? (
            <p className="overlay__warning">{state.warning}</p>
          ) : null}

          {localMessage ? (
            <p className="overlay__warning" role="alert">
              {localMessage}
            </p>
          ) : null}
          {copyMessage ? (
            <p className="overlay__warning" role="status">
              {copyMessage}
            </p>
          ) : null}
        </div>

        <div className="overlay__actions">
          {isRecording ? (
            <button
              type="button"
              className="overlay__button overlay__button--stop"
              onClick={() => void runCommand('stop')}
            >
              Stop
            </button>
          ) : null}

          {isBusy ? <span className="overlay__busy">Working...</span> : null}

          {isFailed ? (
            <>
              <button
                type="button"
                className="overlay__button overlay__button--primary"
                onClick={() => void runCommand('retry')}
              >
                Retry
              </button>
              <button
                type="button"
                className="overlay__button"
                onClick={() => void runCommand('discard')}
              >
                Discard
              </button>
            </>
          ) : null}

          {phase === 'idle' ? (
            <>
              {hasResult && state.clipboardWritten === false ? (
                <button
                  type="button"
                  className="overlay__button overlay__button--primary"
                  onClick={() => void copyResult()}
                >
                  Copy
                </button>
              ) : null}
              <button
                type="button"
                className="overlay__button overlay__button--primary"
                onClick={() => void runCommand('start')}
              >
                Start
              </button>
            </>
          ) : null}
        </div>
      </div>
    </section>
  )
}
