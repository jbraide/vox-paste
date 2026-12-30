const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4'
] as const

const RECORD_MS = 1200

interface MicProbeResult {
  status: 'ok' | 'denied' | 'unavailable' | 'unsupported' | 'failed'
  errorName?: string
  errorMessage?: string
  bytes: number
  durationMs: number
  mimeType: string
  chosenMimeType: string | null
  audioInputsBefore: number
  audioInputsAfter: number
  supportedMimeTypes: string[]
}

declare global {
  interface Window {
    __flowProbe: {
      runMicProbe: () => Promise<MicProbeResult>
    }
  }
}

function classifyMicrophoneError(name: string): MicProbeResult['status'] {
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return 'denied'
  }
  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError'
  ) {
    return 'unavailable'
  }
  if (name === 'NotSupportedError') {
    return 'unsupported'
  }
  return 'failed'
}

async function countAudioInputs(): Promise<number> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    return devices.filter((device) => device.kind === 'audioinput').length
  } catch {
    return -1
  }
}

function setStatus(text: string): void {
  const node = document.getElementById('status')
  if (node) {
    node.textContent = text
  }
}

async function runMicProbe(): Promise<MicProbeResult> {
  const supportedMimeTypes =
    typeof MediaRecorder === 'undefined'
      ? []
      : MIME_CANDIDATES.filter((candidate) => MediaRecorder.isTypeSupported(candidate))

  const base = {
    bytes: 0,
    durationMs: 0,
    mimeType: '',
    chosenMimeType: supportedMimeTypes[0] ?? null,
    audioInputsBefore: 0,
    audioInputsAfter: 0,
    supportedMimeTypes: [...supportedMimeTypes]
  }

  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function' ||
    typeof MediaRecorder === 'undefined'
  ) {
    setStatus('MediaDevices or MediaRecorder is unavailable.')
    return {
      ...base,
      status: 'unsupported',
      errorName: 'NotSupportedError',
      errorMessage: 'MediaDevices or MediaRecorder is unavailable.'
    }
  }

  base.audioInputsBefore = await countAudioInputs()
  let stream: MediaStream | null = null

  try {
    setStatus('Requesting the microphone...')
    stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })

    const chosen = base.chosenMimeType
    const recorder = chosen
      ? new MediaRecorder(stream, { mimeType: chosen, audioBitsPerSecond: 64_000 })
      : new MediaRecorder(stream)

    const chunks: Blob[] = []
    const stopped = new Promise<void>((resolve, reject) => {
      recorder.addEventListener('dataavailable', (event: BlobEvent) => {
        if (event.data.size > 0) {
          chunks.push(event.data)
        }
      })
      recorder.addEventListener('stop', () => resolve(), { once: true })
      recorder.addEventListener('error', () => reject(new Error('MediaRecorder error.')), {
        once: true
      })
    })

    setStatus('Recording a short sample...')
    const startedAt = performance.now()
    recorder.start()
    await new Promise<void>((resolve) => setTimeout(resolve, RECORD_MS))
    if (recorder.state !== 'inactive') {
      recorder.stop()
    }
    await stopped

    const durationMs = Math.round(performance.now() - startedAt)
    const blob = new Blob(chunks, {
      type: recorder.mimeType || chosen || 'application/octet-stream'
    })
    const buffer = await blob.arrayBuffer()
    base.audioInputsAfter = await countAudioInputs()

    if (buffer.byteLength === 0) {
      setStatus('Microphone opened, but MediaRecorder produced no bytes.')
      return {
        ...base,
        status: 'failed',
        errorName: 'EmptyRecording',
        errorMessage: 'MediaRecorder produced no bytes.'
      }
    }

    setStatus(`Captured ${buffer.byteLength} bytes with ${blob.type || 'unknown type'}.`)
    return {
      ...base,
      status: 'ok',
      bytes: buffer.byteLength,
      durationMs,
      mimeType: blob.type
    }
  } catch (error) {
    base.audioInputsAfter = await countAudioInputs()
    const errorName = error instanceof Error ? error.name : 'UnknownError'
    const errorMessage = (error instanceof Error ? error.message : String(error)).slice(0, 200)
    const status = classifyMicrophoneError(errorName)
    setStatus(`Microphone check failed: ${errorName}`)
    return {
      ...base,
      status,
      errorName,
      errorMessage
    }
  } finally {
    stream?.getTracks().forEach((track) => track.stop())
  }
}

window.__flowProbe = { runMicProbe }

export {}
