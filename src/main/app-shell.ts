import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  Tray
} from 'electron'
import { join } from 'node:path'
import { existsSync, renameSync, rmSync } from 'node:fs'
import { APP_ID, APP_NAME } from '../shared/defaults'
import { IPC_CHANNELS } from '../shared/ipc'
import { CLEANUP_MODE_IDS } from '../shared/modes'
import type {
  AIProvider,
  AppError,
  Bootstrap,
  Capabilities,
  DashboardView,
  DictationCommand,
  DictationState,
  ErrorCode,
  ModelCatalogItem,
  Result,
  SecretProvider,
  SecretStatus,
  SettingsPatch,
  SettingsUpdateResult
} from '../shared/types'
import { validateSettingsPatch } from '../shared/validation'
import { LinuxAutostart } from './autostart/linux-autostart'
import {
  buildToggleCommand,
  createInputService,
  TOGGLE_DICTATION_FLAG,
  ToggleDedupe,
  type InputService
} from './input'
import { createTextInserter, type TextInserter } from './insertion'
import { IpcRouter } from './ipc'
import { createLogger, type FlowLogger } from './logging/logger'
import { computeOverlayDisplay } from './overlay-visibility'
import { DeepSeekClient } from './providers/deepseek-client'
import { GroqClient } from './providers/groq-client'
import { listProviderModels } from './providers/model-catalog'
import { OpenRouterClient } from './providers/openrouter-client'
import { CleanupService } from './services/cleanup-service'
import { DictationController } from './services/dictation-controller'
import {
  HistoryStore,
  SecretStore,
  SettingsStore,
  SettingsStoreError,
  createElectronSecretStore,
  type SettingsSideEffects
} from './storage'
import { RecordingStore } from './storage/recording-store'
import { createDashboardWindow, createOverlayWindow } from './windows'

const DESKTOP_NAME = 'vox-paste.desktop'
const LEGACY_APP_ID = 'wispr-flow-alternative'
const OVERLAY_BOTTOM_MARGIN = 24
const TRAY_ICON_SIZE = 22
// Electron's native Wayland clipboard does not reach the Wayland apps on
// Pantheon, while the X11 (XWayland) clipboard syncs correctly and keeps
// focusable:false overlays from stealing focus. Force the X11 backend.
const LINUX_OZONE_ARGS = ['--ozone-platform=x11'] as const

function appError(code: ErrorCode, message: string, retryable = false): AppError {
  return { code, message, retryable }
}

function resultFailure<T>(code: ErrorCode, message: string, retryable = false): Result<T> {
  return { ok: false, error: appError(code, message, retryable) }
}

/**
 * Move the old app profile once so existing settings, encrypted API keys, and
 * history survive the rename from Wispr Flow Alternative to VoxPaste.
 */
function migrateLegacyUserData(appData: string, nextUserData: string): void {
  if (existsSync(nextUserData)) {
    return
  }
  const legacyUserData = join(appData, LEGACY_APP_ID)
  if (!existsSync(legacyUserData)) {
    return
  }
  try {
    renameSync(legacyUserData, nextUserData)
    for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
      try {
        rmSync(join(nextUserData, name), { force: true })
      } catch {
        // Stale Chromium singleton links are safe to ignore.
      }
    }
  } catch {
    // If the profile cannot be moved, start with a fresh one instead of failing.
  }
}

/**
 * Owns app lifecycle, windows, tray, service wiring, and graceful shutdown.
 */
export class AppShell {
  private dashboard: BrowserWindow | null = null
  private overlay: BrowserWindow | null = null
  private tray: Tray | null = null
  private logger: FlowLogger | null = null
  private settingsStore: SettingsStore | null = null
  private secretStore: SecretStore | null = null
  private historyStore: HistoryStore | null = null
  private recordingStore: RecordingStore | null = null
  private autostart: LinuxAutostart | null = null
  private inputService: InputService | null = null
  private textInserter: TextInserter | null = null
  private controller: DictationController | null = null
  private router: IpcRouter | null = null
  private pasteBackend = 'none'
  private autostartState = false
  private notices: string[] = []
  private overlayHideTimer: ReturnType<typeof setTimeout> | null = null
  private isQuitting = false
  private cleanupDone = false
  private shutdownStarted = false
  private startHidden = false
  private pendingToggle = false
  private shellReady = false
  private readonly externalToggleDedupe = new ToggleDedupe()

  start(): void {
    // Keep local files at ~/.config/vox-paste on Linux, as designed.
    const appData = app.getPath('appData')
    const userData = join(appData, APP_ID)
    migrateLegacyUserData(appData, userData)
    app.setPath('userData', userData)

    try {
      app.setDesktopName(DESKTOP_NAME)
    } catch {
      // Desktop identity is best effort for the Wayland portal.
    }

    // Explicitly request the GlobalShortcuts portal feature. The preflight in
    // InputService still blocks a false success when the portal is absent.
    app.commandLine.appendSwitch(
      'enable-features',
      'GlobalShortcutsPortal,GlobalShortcutsPortalPreferredTrigger'
    )

    const hasSingleInstanceLock = app.requestSingleInstanceLock()
    if (!hasSingleInstanceLock) {
      app.quit()
      return
    }

    this.startHidden = process.argv.includes('--hidden') || process.argv.includes(TOGGLE_DICTATION_FLAG)
    this.pendingToggle = process.argv.includes(TOGGLE_DICTATION_FLAG)

    // A desktop custom shortcut starts a second instance with the toggle flag.
    // The running app receives that flag here and toggles dictation.
    app.on('second-instance', (_event, argv) => {
      if (argv.includes(TOGGLE_DICTATION_FLAG)) {
        this.handleExternalToggle()
      } else {
        this.showDashboard()
      }
    })

    app.on('before-quit', (event) => {
      if (this.cleanupDone) {
        return
      }
      event.preventDefault()
      if (this.shutdownStarted) {
        return
      }
      this.shutdownStarted = true
      this.isQuitting = true
      this.logger?.info('app_quit')
      void this.shutdown().finally(() => {
        this.cleanupDone = true
        // Resume quitting after the current before-quit call stack finishes.
        // Calling app.quit() inside the same tick can be swallowed while the
        // first quit is still being canceled.
        setImmediate(() => app.quit())
      })
    })

    // The app stays available in the tray when all windows are hidden.
    app.on('window-all-closed', () => undefined)

    app.on('activate', () => {
      this.showDashboard()
    })

    void app
      .whenReady()
      .then(() => this.onReady())
      .catch(() => {
        this.cleanupDone = true
        app.quit()
      })
  }

  private async onReady(): Promise<void> {
    const userData = app.getPath('userData')
    this.logger = createLogger({ logDir: join(userData, 'logs') })
    this.logger.info('app_started')
    this.notices = []

    // Settings
    this.settingsStore = new SettingsStore({ filePath: join(userData, 'settings.json') })
    const settingsLoaded = await this.settingsStore.load()
    if (settingsLoaded.recovered) {
      this.addNotice(
        'The settings file could not be read. A backup was kept and default settings were loaded.'
      )
      this.logger.warn('storage_recovered', { outcome: 'settings' })
    }

    // Secrets (safeStorage encrypted, or memory-only without writing a file)
    this.secretStore = createElectronSecretStore(join(userData, 'secrets.json'))
    const secretsLoaded = await this.secretStore.load()
    if (secretsLoaded.recovered) {
      this.addNotice(
        'The saved API keys could not be read. A backup was kept. Enter the keys again in Setup.'
      )
      this.logger.warn('storage_recovered', { outcome: 'secrets' })
    }

    // History
    this.historyStore = new HistoryStore({ filePath: join(userData, 'history.json') })
    const historyLoaded = await this.historyStore.load()
    if (historyLoaded.recovered) {
      this.addNotice('The history file could not be read. A backup was kept and history started empty.')
      this.logger.warn('storage_recovered', { outcome: 'history' })
    }

    // Leftover temporary recordings from a previous run
    this.recordingStore = new RecordingStore(join(userData, 'recordings'))
    try {
      const removed = await this.recordingStore.sweep()
      if (removed > 0) {
        this.logger.info('recording_discarded', { outcome: 'startup_sweep' })
      }
    } catch {
      this.logger.warn('storage_recovered', { outcome: 'recordings' })
    }

    // Autostart entry and real state
    const executablePath = process.env['APPIMAGE'] || process.execPath
    const autostartArgs =
      app.isPackaged || process.env['APPIMAGE']
        ? [...LINUX_OZONE_ARGS, '--hidden']
        : [...LINUX_OZONE_ARGS, app.getAppPath(), '--hidden']
    this.autostart = new LinuxAutostart({ executablePath, args: autostartArgs })
    let actualAutostart = false
    try {
      actualAutostart = await this.autostart.isEnabled()
    } catch {
      actualAutostart = false
    }
    this.autostartState = actualAutostart
    if (this.settingsStore.get().launchAtLogin !== actualAutostart) {
      try {
        await this.settingsStore.update({ launchAtLogin: actualAutostart })
        this.logger.info('autostart_changed', {
          outcome: actualAutostart ? 'reconciled_on' : 'reconciled_off'
        })
      } catch {
        this.autostartState = this.settingsStore.get().launchAtLogin
      }
    }

    // Text insertion
    this.textInserter = createTextInserter({
      beforePaste: () => {
        this.hideOverlayForPaste()
      }
    })
    try {
      this.pasteBackend = await this.textInserter.probe()
    } catch {
      this.pasteBackend = 'none'
    }
    this.logger.info('paste_backend', { outcome: this.pasteBackend })

    // Controller
    const groq = new GroqClient()
    const deepseek = new DeepSeekClient()
    const openrouter = new OpenRouterClient()
    const cleanup = new CleanupService({ deepseek, openrouter })
    this.controller = new DictationController({
      settingsStore: this.settingsStore,
      secretStore: this.secretStore,
      groq,
      openrouter,
      cleanup,
      inserter: this.textInserter,
      recordings: this.recordingStore,
      history: this.historyStore,
      logger: this.logger,
      onState: (state) => this.handleDictationState(state),
      onNeedsSetup: () => this.showDashboard('setup')
    })

    // Desktop shortcut fallback for Wayland desktops without the
    // GlobalShortcuts portal (for example Pantheon).
    const toggleCommand = buildToggleCommand({
      executablePath,
      appPath: app.isPackaged || process.env['APPIMAGE'] ? null : app.getAppPath(),
      args: ['--no-sandbox', ...LINUX_OZONE_ARGS, TOGGLE_DICTATION_FLAG]
    })

    // Input service
    this.inputService = createInputService({
      onToggle: () => {
        void this.controller?.toggle()
      },
      desktopShortcutCommand: toggleCommand
    })

    // A stale hold setting from another desktop falls back to toggle.
    if (
      this.settingsStore.get().activationMode === 'hold' &&
      !this.inputService.getCapabilities().holdToTalkAvailable
    ) {
      try {
        await this.settingsStore.update({ activationMode: 'toggle' })
      } catch {
        // InputService still falls back to toggle below.
      }
    }

    const settings = this.settingsStore.get()
    const inputState = await this.inputService.configure({
      hotkey: settings.hotkey,
      activationMode: settings.activationMode
    })
    this.logger.info('shortcut_registration', {
      outcome: inputState.hotkeyRegistered ? 'registered' : 'unavailable'
    })

    // Windows
    this.dashboard = this.createDashboard()
    this.overlay = this.createOverlay()

    // Tray
    this.createTray()

    // IPC + navigation
    this.router = new IpcRouter({
      ipcMain,
      getBootstrap: () => this.getBootstrap(),
      updateSettings: (patch) => this.applySettingsPatch(patch),
      setSecret: (provider, key) => this.setSecret(provider, key),
      clearSecret: (provider) => this.clearSecret(provider),
      listModels: (provider) => this.listModels(provider),
      controller: this.controller,
      history: this.historyStore,
      copyText: async (text) => {
        await clipboard.writeText(text)
      },
      getDashboardContentsId: () =>
        this.dashboard && !this.dashboard.isDestroyed() ? this.dashboard.webContents.id : null,
      getOverlayContentsId: () =>
        this.overlay && !this.overlay.isDestroyed() ? this.overlay.webContents.id : null,
      syncDictationState: (requester) => this.syncDictationState(requester),
      logger: this.logger
    })
    this.router.register()

    if (!this.startHidden) {
      this.showDashboard()
    }

    // Windows, tray, and IPC are ready now. Run a toggle that arrived during
    // startup directly, without passing through the duplicate filter again.
    this.shellReady = true
    if (this.pendingToggle) {
      this.pendingToggle = false
      this.logger?.info('shortcut_triggered', { outcome: 'desktop_shortcut' })
      void this.controller?.toggle()
    }
  }

  private handleExternalToggle(): void {
    // Pantheon can run the desktop shortcut command twice for one key press.
    // Drop the duplicate so a quick start is not stopped at once.
    if (!this.externalToggleDedupe.accept(Date.now())) {
      this.logger?.info('shortcut_triggered', { outcome: 'duplicate_ignored' })
      return
    }
    this.logger?.info('shortcut_triggered', { outcome: 'desktop_shortcut' })
    // Before the windows exist, a toggle would create a throwaway overlay.
    // Hold it until startup finishes, then run it once.
    if (this.controller && this.shellReady) {
      void this.controller.toggle()
    } else {
      this.pendingToggle = true
    }
  }

  private addNotice(message: string): void {
    if (!this.notices.includes(message)) {
      this.notices.push(message)
    }
  }

  private createDashboard(): BrowserWindow {
    const window = createDashboardWindow({ showOnReady: false })

    window.on('close', (event) => {
      if (!this.isQuitting) {
        event.preventDefault()
        window.hide()
      }
    })

    window.webContents.on('did-fail-load', () => {
      this.logger?.warn('window_load_failed', { outcome: 'dashboard' })
    })

    window.webContents.on('render-process-gone', () => {
      if (this.dashboard !== window || this.isQuitting) {
        return
      }
      this.logger?.warn('window_load_failed', { outcome: 'dashboard_crash' })
      if (!window.isDestroyed()) {
        window.destroy()
      }
      this.dashboard = null
    })

    return window
  }

  private createOverlay(): BrowserWindow {
    const window = createOverlayWindow()

    window.on('close', (event) => {
      if (!this.isQuitting) {
        event.preventDefault()
        window.hide()
      }
    })

    window.webContents.on('did-fail-load', () => {
      this.logger?.warn('window_load_failed', { outcome: 'overlay' })
    })

    window.webContents.on('did-finish-load', () => {
      if (window !== this.overlay || window.isDestroyed()) {
        return
      }
      const state = this.controller?.getState() ?? { phase: 'idle' as const }
      this.sendDictationStateToOverlay(state)
      this.applyOverlayVisibility(state)
    })

    window.webContents.on('render-process-gone', () => {
      if (window !== this.overlay) {
        return
      }
      void this.handleOverlayCrash()
    })

    return window
  }

  private async handleOverlayCrash(): Promise<void> {
    this.clearOverlayHideTimer()
    if (this.overlay && !this.overlay.isDestroyed()) {
      this.overlay.destroy()
    }
    this.overlay = null
    try {
      await this.controller?.cancelForOverlayFailure()
    } catch {
      // Recovery continues even if cleanup fails.
    }
    if (!this.isQuitting) {
      this.overlay = this.createOverlay()
    }
  }

  private loadTrayIcon(): Electron.NativeImage {
    const candidates = [
      join(app.getAppPath(), 'build', 'icon.png'),
      join(__dirname, '../../build/icon.png')
    ]
    for (const candidate of candidates) {
      const image = nativeImage.createFromPath(candidate)
      if (!image.isEmpty()) {
        return image.resize({ width: TRAY_ICON_SIZE, height: TRAY_ICON_SIZE })
      }
    }
    return nativeImage.createEmpty()
  }

  private createTray(): void {
    try {
      const tray = new Tray(this.loadTrayIcon())
      tray.setToolTip(APP_NAME)
      tray.on('click', () => this.showDashboard())
      this.tray = tray
      this.updateTray(this.controller?.getState() ?? { phase: 'idle' })
    } catch {
      this.tray = null
      this.logger?.warn('tray_failed', { outcome: 'create_failed' })
    }
  }

  private buildTrayMenu(state: DictationState): Menu {
    const template: Electron.MenuItemConstructorOptions[] = []

    if (state.phase === 'idle') {
      template.push({
        label: 'Start dictation',
        click: () => this.runCommand('start')
      })
    } else if (state.phase === 'recording') {
      template.push({
        label: 'Stop dictation',
        click: () => this.runCommand('stop')
      })
    } else if (state.phase === 'transcription_failed') {
      template.push({
        label: 'Retry transcription',
        click: () => this.runCommand('retry')
      })
      template.push({
        label: 'Discard recording',
        click: () => this.runCommand('discard')
      })
    } else {
      template.push({ label: 'Processing...', enabled: false })
    }

    template.push(
      { type: 'separator' },
      { label: 'Open Dashboard', click: () => this.showDashboard() },
      { label: 'History', click: () => this.showDashboard('history') },
      { label: 'Settings', click: () => this.showDashboard('settings') },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() }
    )

    return Menu.buildFromTemplate(template)
  }

  private updateTray(state: DictationState): void {
    if (!this.tray) {
      return
    }
    const statusByPhase: Record<DictationState['phase'], string> = {
      idle: 'Idle',
      recording: 'Recording',
      transcribing: 'Transcribing',
      cleaning: 'Cleaning up',
      inserting: 'Inserting',
      transcription_failed: 'Needs attention'
    }
    try {
      this.tray.setToolTip(`${APP_NAME} - ${statusByPhase[state.phase]}`)
      this.tray.setContextMenu(this.buildTrayMenu(state))
    } catch {
      // A failed tray refresh must not stop dictation.
    }
  }

  private runCommand(action: DictationCommand): void {
    void this.controller?.command(action)
  }

  private showDashboard(view?: DashboardView): void {
    if (!app.isReady()) {
      return
    }

    if (!this.dashboard || this.dashboard.isDestroyed()) {
      this.dashboard = this.createDashboard()
    }

    const window = this.dashboard
    if (window.isMinimized()) {
      window.restore()
    }
    window.show()
    window.focus()

    if (view) {
      const send = (): void => {
        if (!window.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.navigate, view)
        }
      }
      if (window.webContents.isLoading()) {
        window.webContents.once('did-finish-load', () => setTimeout(send, 50))
      } else {
        send()
      }
    }
  }

  private getCapabilities(): Capabilities {
    const input = this.inputService?.getCapabilities() ?? {
      hotkeyRegistered: false,
      hotkeyDetail: 'Input service is not ready.',
      holdToTalkAvailable: false
    }
    return {
      hotkeyRegistered: input.hotkeyRegistered,
      hotkeyDetail: input.hotkeyDetail,
      holdToTalkAvailable: input.holdToTalkAvailable,
      pasteBackend: this.pasteBackend,
      automaticPasteAvailable: this.pasteBackend !== 'none'
    }
  }

  private getBootstrap(): Bootstrap {
    if (!this.settingsStore || !this.secretStore) {
      throw new Error('Services are not ready.')
    }
    return {
      settings: this.settingsStore.get(),
      secrets: this.secretStore.getStatus(),
      capabilities: this.getCapabilities(),
      appVersion: app.getVersion(),
      modes: [...CLEANUP_MODE_IDS],
      autostartState: this.autostartState,
      notices: [...this.notices]
    }
  }

  private broadcastBootstrap(): void {
    if (!this.dashboard || this.dashboard.isDestroyed()) {
      return
    }
    try {
      this.dashboard.webContents.send(IPC_CHANNELS.bootstrapChanged, this.getBootstrap())
    } catch {
      // The dashboard may be navigating; the next getBootstrap() refreshes it.
    }
  }

  private async applySettingsPatch(
    patch: SettingsPatch
  ): Promise<Result<SettingsUpdateResult>> {
    if (!this.settingsStore || !this.inputService || !this.autostart) {
      return resultFailure('UNKNOWN', 'Settings are not ready.')
    }

    const validated = validateSettingsPatch(patch)
    if (!validated.ok) {
      return resultFailure(
        'SETTINGS_INVALID',
        validated.errors[0]?.message ?? 'Settings are invalid.'
      )
    }

    if (
      validated.value.activationMode === 'hold' &&
      !this.inputService.getCapabilities().holdToTalkAvailable
    ) {
      return resultFailure(
        'SETTINGS_INVALID',
        'Hold-to-talk is not available on this desktop. Toggle mode is the only available input mode.'
      )
    }

    const previous = this.settingsStore.get()
    const effects: SettingsSideEffects = {
      apply: async (prev, next) => {
        const shortcutChanged =
          prev.hotkey !== next.hotkey || prev.activationMode !== next.activationMode
        if (shortcutChanged && this.inputService) {
          const state = await this.inputService.configure({
            hotkey: next.hotkey,
            activationMode: next.activationMode
          })
          if (!state.hotkeyRegistered) {
            throw new SettingsStoreError(
              'SHORTCUT_UNAVAILABLE',
              state.hotkeyDetail || 'The shortcut could not be registered.'
            )
          }
        }

        if (prev.launchAtLogin !== next.launchAtLogin && this.autostart) {
          try {
            await this.autostart.apply(next.launchAtLogin)
          } catch {
            throw new SettingsStoreError(
              'AUTOSTART_FAILED',
              'Start on login could not be changed. The setting stays off.'
            )
          }
        }
      },
      rollback: async (prev, next) => {
        if (prev.launchAtLogin !== next.launchAtLogin && this.autostart) {
          try {
            await this.autostart.apply(prev.launchAtLogin)
          } catch {
            // Best effort.
          }
        }
        const shortcutChanged =
          prev.hotkey !== next.hotkey || prev.activationMode !== next.activationMode
        if (shortcutChanged && this.inputService) {
          try {
            await this.inputService.configure({
              hotkey: prev.hotkey,
              activationMode: prev.activationMode
            })
          } catch {
            // Best effort.
          }
        }
      }
    }

    try {
      const saved = await this.settingsStore.update(validated.value, effects)
      this.autostartState = saved.launchAtLogin
      try {
        this.autostartState = await this.autostart.isEnabled()
      } catch {
        // Fall back to the applied value.
      }

      this.logger?.info('settings_updated', { outcome: 'saved' })
      if (previous.hotkey !== saved.hotkey || previous.activationMode !== saved.activationMode) {
        const state = this.inputService.getCapabilities()
        this.logger?.info('shortcut_registration', {
          outcome: state.hotkeyRegistered ? 'registered' : 'unavailable'
        })
      }
      if (previous.launchAtLogin !== saved.launchAtLogin) {
        this.logger?.info('autostart_changed', {
          outcome: saved.launchAtLogin ? 'enabled' : 'disabled'
        })
      }

      this.updateTray(this.controller?.getState() ?? { phase: 'idle' })
      this.broadcastBootstrap()
      return {
        ok: true,
        value: { settings: saved, capabilities: this.getCapabilities() }
      }
    } catch (error) {
      if (error instanceof SettingsStoreError) {
        return resultFailure(
          error.code,
          error.message,
          error.code === 'SETTINGS_SAVE_FAILED' || error.code === 'SHORTCUT_UNAVAILABLE'
        )
      }
      return resultFailure('SETTINGS_SAVE_FAILED', 'Could not save settings. Try again.', true)
    }
  }

  private async setSecret(
    provider: SecretProvider,
    key: string
  ): Promise<Result<SecretStatus>> {
    if (!this.secretStore) {
      return resultFailure('SECRET_STORAGE_FAILED', 'Secret storage is not ready.')
    }
    try {
      await this.secretStore.set(provider, key)
      this.logger?.info('secret_stored', { provider })
      this.broadcastBootstrap()
      return { ok: true, value: this.secretStore.getStatus() }
    } catch {
      return resultFailure(
        'SECRET_STORAGE_FAILED',
        'Could not save the API key securely. Try again.',
        true
      )
    }
  }

  private async listModels(provider: AIProvider): Promise<Result<ModelCatalogItem[]>> {
    const key = this.secretStore?.get(provider)?.trim() ?? ''
    const result = await listProviderModels(provider, key.length > 0 ? key : null)
    this.logger?.info('models_listed', {
      provider,
      outcome: result.ok ? 'listed' : 'failed'
    })
    return result
  }

  private async clearSecret(provider: SecretProvider): Promise<Result<SecretStatus>> {
    if (!this.secretStore) {
      return resultFailure('SECRET_STORAGE_FAILED', 'Secret storage is not ready.')
    }
    try {
      await this.secretStore.clear(provider)
      this.logger?.info('secret_cleared', { provider })
      this.broadcastBootstrap()
      return { ok: true, value: this.secretStore.getStatus() }
    } catch {
      return resultFailure('SECRET_STORAGE_FAILED', 'Could not clear the API key. Try again.', true)
    }
  }

  private handleDictationState(state: DictationState): void {
    for (const window of [this.dashboard, this.overlay]) {
      if (!window || window.isDestroyed()) {
        continue
      }
      try {
        window.webContents.send(IPC_CHANNELS.dictationState, state)
      } catch {
        // A hidden or reloading window must not break dictation.
      }
    }
    this.applyOverlayVisibility(state)
    this.updateTray(state)
  }

  /**
   * A renderer asks for the current state right after subscribing, so state
   * events sent while its page was loading are never lost.
   */
  private syncDictationState(requester: 'dashboard' | 'overlay'): DictationState {
    const state = this.controller?.getState() ?? { phase: 'idle' as const }
    if (requester === 'overlay') {
      this.sendDictationStateToOverlay(state)
      this.applyOverlayVisibility(state)
    }
    return state
  }

  private sendDictationStateToOverlay(state: DictationState): void {
    if (!this.overlay || this.overlay.isDestroyed()) {
      return
    }
    try {
      this.overlay.webContents.send(IPC_CHANNELS.dictationState, state)
    } catch {
      // did-finish-load and the renderer's ready sync both retry delivery.
    }
  }

  private clearOverlayHideTimer(): void {
    if (this.overlayHideTimer !== null) {
      clearTimeout(this.overlayHideTimer)
      this.overlayHideTimer = null
    }
  }

  /**
   * Called after the clipboard write and before the paste shortcut. The
   * overlay must be focused while Electron writes the clipboard on Wayland,
   * then hidden so the user's field regains focus before Ctrl+V is sent.
   */
  private hideOverlayForPaste(): void {
    this.clearOverlayHideTimer()
    if (this.overlay && !this.overlay.isDestroyed() && this.overlay.isVisible()) {
      this.overlay.hide()
    }
  }

  private applyOverlayVisibility(state: DictationState): void {
    this.clearOverlayHideTimer()
    const display = computeOverlayDisplay(state)

    if (!display.visible) {
      if (this.overlay && !this.overlay.isDestroyed() && this.overlay.isVisible()) {
        this.overlay.hide()
      }
      return
    }

    if (!this.overlay || this.overlay.isDestroyed()) {
      this.overlay = this.createOverlay()
      this.sendDictationStateToOverlay(state)
    }

    const window = this.overlay
    if (window.webContents.isLoading()) {
      return
    }

    this.positionOverlay(window, display.width, display.height)
    if (!window.isVisible()) {
      window.showInactive()
    }
    window.setAlwaysOnTop(true, 'floating')

    if (display.hideDelayMs !== null) {
      this.overlayHideTimer = setTimeout(() => {
        this.overlayHideTimer = null
        if (this.overlay && !this.overlay.isDestroyed() && this.overlay.isVisible()) {
          this.overlay.hide()
        }
      }, display.hideDelayMs)
    }
  }

  private positionOverlay(window: BrowserWindow, width: number, height: number): void {
    try {
      const workArea = screen.getPrimaryDisplay().workArea
      window.setBounds({
        x: Math.round(workArea.x + (workArea.width - width) / 2),
        y: Math.round(workArea.y + workArea.height - height - OVERLAY_BOTTOM_MARGIN),
        width,
        height
      })
    } catch {
      // Keep the existing bounds if the display cannot be queried.
    }
  }

  private async shutdown(): Promise<void> {
    this.clearOverlayHideTimer()
    try {
      this.tray?.destroy()
    } catch {
      // Best effort.
    }
    this.tray = null

    try {
      await this.inputService?.unregister()
    } catch {
      // Best effort.
    }

    try {
      await this.controller?.shutdown()
    } catch {
      // Best effort.
    }
  }
}
