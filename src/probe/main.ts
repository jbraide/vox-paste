import { execFileSync } from 'node:child_process'
import { accessSync, constants, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, clipboard, globalShortcut } from 'electron'
import { DEFAULT_HOTKEY } from '../shared/defaults'
import { createLinuxPasteAdapters } from '../main/insertion/paste-adapters'
import { TextInserter } from '../main/insertion/text-inserter'
import { isExecutableOnPath } from '../main/insertion/paste-adapters'

const DESKTOP_NAME = 'vox-paste.desktop'
const MIC_PROBE_TIMEOUT_MS = 15_000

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

interface ProbeResult {
  probeVersion: 1
  timestamp: string
  environment: {
    platform: string
    arch: string
    sessionType: string | null
    desktop: string | null
    waylandDisplay: string | null
    display: string | null
    electron: string
    chrome: string
    node: string
    desktopIdentityRequested: string
  }
  checks: {
    globalShortcut: {
      accelerator: string
      portalFeatureRequested: true
      portalFrontendInterface: boolean | null
      registerReturned: boolean
      isRegistered: boolean
      activationWaitMs: number
      waitedForActivation: boolean
      activationObserved: boolean
      detail: string
    }
    holdToTalk: {
      available: boolean
      keyReleaseBackend: 'none'
      electronGlobalShortcutSupportsKeyRelease: false
      eventDevicesTotal: number
      eventDevicesReadable: number
      uinputWritable: boolean
      ydotoolOnPath: boolean
      detail: string
    }
    paste: {
      adapters: Record<
        string,
        { binaryOnPath: boolean; environmentReady: boolean; probePassed: boolean }
      >
      selectedBackend: string
      pasteCommandInvoked: false
      clipboardRoundTrip: boolean
      clipboardRestored: boolean
      detail: string
    }
    microphone: MicProbeResult
  }
}

const probeUserDataDir = mkdtempSync(join(tmpdir(), 'flow-wayland-probe-'))
app.setPath('userData', probeUserDataDir)
// The probe destroys its prompt and hidden microphone windows before it writes
// results. Keep Electron alive until the explicit app.exit() at the end.
app.on('window-all-closed', () => undefined)
app.commandLine.appendSwitch(
  'enable-features',
  'GlobalShortcutsPortal,GlobalShortcutsPortalPreferredTrigger'
)

try {
  app.setDesktopName(DESKTOP_NAME)
} catch {
  // The desktop identity is best effort for this diagnostic run.
}

function detectPortalFrontendInterface(): boolean | null {
  try {
    const output = execFileSync(
      'gdbus',
      [
        'introspect',
        '--session',
        '--dest',
        'org.freedesktop.portal.Desktop',
        '--object-path',
        '/org/freedesktop/portal/desktop'
      ],
      { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }
    )
    return output.includes('interface org.freedesktop.portal.GlobalShortcuts')
  } catch {
    return null
  }
}

function inspectEventDevices(): { total: number; readable: number } {
  try {
    const names = readdirSync('/dev/input').filter((name) => /^event\d+$/.test(name))
    let readable = 0
    for (const name of names) {
      try {
        accessSync(join('/dev/input', name), constants.R_OK)
        readable += 1
      } catch {
        // This event device is not readable by the current user.
      }
    }
    return { total: names.length, readable }
  } catch {
    return { total: 0, readable: 0 }
  }
}

function canWriteUinput(): boolean {
  try {
    accessSync('/dev/uinput', constants.W_OK)
    return true
  } catch {
    return false
  }
}

function readShortcutWaitMs(): number {
  const raw = Number.parseInt(process.env['FLOW_PROBE_SHORTCUT_WAIT_MS'] ?? '0', 10)
  if (!Number.isFinite(raw)) {
    return 0
  }
  return Math.min(Math.max(raw, 0), 30_000)
}

async function probeGlobalShortcut(
  portalFrontendInterface: boolean | null
): Promise<ProbeResult['checks']['globalShortcut']> {
  const activationWaitMs = readShortcutWaitMs()
  let registerReturned = false
  let isRegistered = false
  let activationObserved = false
  let waitedForActivation = false
  let signalActivation: (() => void) | null = null
  let promptWindow: BrowserWindow | null = null

  try {
    registerReturned = globalShortcut.register(DEFAULT_HOTKEY, () => {
      activationObserved = true
      signalActivation?.()
    })
    isRegistered = registerReturned && globalShortcut.isRegistered(DEFAULT_HOTKEY)
  } catch {
    registerReturned = false
    isRegistered = false
  }

  // With FLOW_PROBE_SHORTCUT_WAIT_MS set, show a prompt and wait for one real
  // keypress. Without it, activation is not tested and no synthetic key is sent.
  if (registerReturned && activationWaitMs > 0) {
    waitedForActivation = true
    promptWindow = new BrowserWindow({
      width: 520,
      height: 220,
      show: false,
      alwaysOnTop: true,
      backgroundColor: '#101216',
      title: 'Shortcut probe',
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false
      }
    })

    promptWindow.once('ready-to-show', () => {
      if (promptWindow && !promptWindow.isDestroyed()) {
        promptWindow.show()
        promptWindow.focus()
      }
    })

    try {
      await promptWindow.loadFile(join(__dirname, '../renderer/shortcut-probe.html'))
    } catch {
      // The timed wait still runs even if the prompt page cannot load.
    }

    await new Promise<void>((resolve) => {
      let finished = false
      const finish = (): void => {
        if (finished) {
          return
        }
        finished = true
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(finish, activationWaitMs)
      signalActivation = finish
    })

    signalActivation = null
    if (!promptWindow.isDestroyed()) {
      promptWindow.destroy()
    }
  }

  // Unregister after the optional interactive check.
  if (registerReturned) {
    try {
      globalShortcut.unregister(DEFAULT_HOTKEY)
    } catch {
      // Ignore cleanup errors.
    }
  }

  let detail: string
  if (waitedForActivation && activationObserved) {
    detail =
      'globalShortcut.register returned true and the activation callback fired for the shortcut press.'
  } else if (waitedForActivation && !activationObserved) {
    detail = `globalShortcut.register returned true, but no activation callback arrived during the ${activationWaitMs} ms wait. Electron can report success before the portal bind fails.`
  } else if (registerReturned) {
    detail =
      'globalShortcut.register returned true. No key was pressed during the probe, so activation is not verified.'
  } else {
    detail =
      'globalShortcut.register returned false. This Wayland session did not bind the shortcut.'
    if (portalFrontendInterface === false) {
      detail +=
        ' The session bus does not expose org.freedesktop.portal.GlobalShortcuts, so Electron has no portal path for global shortcuts.'
    }
  }

  return {
    accelerator: DEFAULT_HOTKEY,
    portalFeatureRequested: true,
    portalFrontendInterface,
    registerReturned,
    isRegistered,
    activationWaitMs,
    waitedForActivation,
    activationObserved,
    detail
  }
}

function probeHoldToTalk(): ProbeResult['checks']['holdToTalk'] {
  const eventDevices = inspectEventDevices()
  const uinputWritable = canWriteUinput()
  const ydotoolOnPath = isExecutableOnPath('ydotool', process.env['PATH'])

  let detail = 'No global key-release backend is available on this desktop.'
  detail += ' Electron globalShortcut reports activation only, not key release.'
  if (eventDevices.readable === 0) {
    detail += ` The user cannot read any of the ${eventDevices.total} /dev/input event devices.`
  } else {
    detail += ` Only ${eventDevices.readable} of ${eventDevices.total} /dev/input event devices are readable, and no reader backend is included.`
  }
  if (!uinputWritable) {
    detail += ' /dev/uinput is not writable by this user.'
  }
  detail += ' Hold-to-talk falls back to toggle mode.'

  return {
    available: false,
    keyReleaseBackend: 'none',
    electronGlobalShortcutSupportsKeyRelease: false,
    eventDevicesTotal: eventDevices.total,
    eventDevicesReadable: eventDevices.readable,
    uinputWritable,
    ydotoolOnPath,
    detail
  }
}

async function probePaste(): Promise<ProbeResult['checks']['paste']> {
  const env = process.env
  const adapters = createLinuxPasteAdapters({
    env,
    runCommand: async () => ({ ok: false, reason: 'The probe does not send paste shortcuts.' })
  })

  const adapterResults: ProbeResult['checks']['paste']['adapters'] = {}
  for (const adapter of adapters) {
    const binaryOnPath = isExecutableOnPath(adapter.id, env['PATH'])
    const environmentReady =
      adapter.id === 'wtype'
        ? Boolean(env['WAYLAND_DISPLAY'])
        : adapter.id === 'xdotool'
          ? Boolean(env['DISPLAY'])
          : true
    let probePassed = false
    try {
      probePassed = await adapter.probe()
    } catch {
      probePassed = false
    }
    adapterResults[adapter.id] = { binaryOnPath, environmentReady, probePassed }
  }

  const inserter = new TextInserter({ clipboard, adapters })
  const selectedBackend = await inserter.probe()

  const sentinel = `flow-wayland-probe-${Date.now()}`
  let previousClipboard = ''
  let clipboardRoundTrip = false
  let clipboardRestored = false

  try {
    previousClipboard = await clipboard.readText()
    await clipboard.writeText(sentinel)
    clipboardRoundTrip = (await clipboard.readText()) === sentinel
  } catch {
    clipboardRoundTrip = false
  }

  try {
    await clipboard.writeText(previousClipboard)
    clipboardRestored = (await clipboard.readText()) === previousClipboard
  } catch {
    clipboardRestored = false
  }

  const detail =
    selectedBackend === 'none'
      ? 'No paste helper is installed and usable. Dictation falls back to copying text and asking for Ctrl+V.'
      : `Helper "${selectedBackend}" passed the installation probe. The probe did not send a paste shortcut, so real paste behavior remains untested.`

  return {
    adapters: adapterResults,
    selectedBackend,
    pasteCommandInvoked: false,
    clipboardRoundTrip,
    clipboardRestored,
    detail
  }
}

async function probeMicrophone(): Promise<MicProbeResult> {
  const window = new BrowserWindow({
    width: 480,
    height: 320,
    show: false,
    backgroundColor: '#101216',
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })

  const probeContents = window.webContents
  const probeSession = probeContents.session

  probeSession.setPermissionCheckHandler((webContents, permission, _origin, details) => {
    return (
      webContents === probeContents &&
      permission === 'media' &&
      details.mediaType !== 'video'
    )
  })

  probeSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const mediaTypes = 'mediaTypes' in details ? details.mediaTypes : undefined
    const audioOnly =
      !Array.isArray(mediaTypes) ||
      (mediaTypes.length > 0 && mediaTypes.every((type) => type === 'audio'))
    callback(webContents === probeContents && permission === 'media' && audioOnly)
  })

  const failed = (errorName: string, errorMessage: string): MicProbeResult => ({
    status: 'failed',
    errorName,
    errorMessage,
    bytes: 0,
    durationMs: 0,
    mimeType: '',
    chosenMimeType: null,
    audioInputsBefore: 0,
    audioInputsAfter: 0,
    supportedMimeTypes: []
  })

  try {
    await window.loadFile(join(__dirname, '../renderer/probe.html'))

    const runPromise = probeContents.executeJavaScript(
      'window.__flowProbe.runMicProbe()'
    ) as Promise<MicProbeResult>

    const timeoutPromise = new Promise<MicProbeResult>((resolve) => {
      setTimeout(() => {
        resolve(failed('ProbeTimeout', 'The microphone probe exceeded 15 seconds.'))
      }, MIC_PROBE_TIMEOUT_MS)
    })

    return await Promise.race([runPromise, timeoutPromise])
  } catch {
    return failed('ProbePageFailed', 'The microphone probe page failed to load or run.')
  } finally {
    if (!window.isDestroyed()) {
      window.destroy()
    }
  }
}

async function runProbe(): Promise<ProbeResult> {
  await app.whenReady()

  const portalFrontendInterface = detectPortalFrontendInterface()
  const globalShortcutResult = await probeGlobalShortcut(portalFrontendInterface)
  const holdToTalk = probeHoldToTalk()
  const paste = await probePaste()
  const microphone = await probeMicrophone()

  return {
    probeVersion: 1,
    timestamp: new Date().toISOString(),
    environment: {
      platform: process.platform,
      arch: process.arch,
      sessionType: process.env['XDG_SESSION_TYPE'] ?? null,
      desktop: process.env['XDG_CURRENT_DESKTOP'] ?? null,
      waylandDisplay: process.env['WAYLAND_DISPLAY'] ?? null,
      display: process.env['DISPLAY'] ?? null,
      electron: process.versions.electron ?? 'unknown',
      chrome: process.versions.chrome ?? 'unknown',
      node: process.versions.node,
      desktopIdentityRequested: DESKTOP_NAME
    },
    checks: {
      globalShortcut: globalShortcutResult,
      holdToTalk,
      paste,
      microphone
    }
  }
}

function cleanup(): void {
  try {
    globalShortcut.unregisterAll()
  } catch {
    // Ignore cleanup errors.
  }
  try {
    rmSync(probeUserDataDir, { recursive: true, force: true })
  } catch {
    // Temporary data lives in the OS temp folder and can be removed later.
  }
}

void (async () => {
  try {
    const result = await runProbe()
    const json = JSON.stringify(result, null, 2)
    const outputPath = process.env['FLOW_PROBE_OUT']
    if (outputPath) {
      writeFileSync(outputPath, `${json}\n`, 'utf8')
    }
    process.stdout.write(`${json}\n`)
    cleanup()
    app.exit(0)
  } catch {
    process.stderr.write('The Wayland probe failed before it could finish.\n')
    cleanup()
    app.exit(1)
  }
})()
