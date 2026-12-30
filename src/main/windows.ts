import { BrowserWindow } from 'electron'
import { join } from 'node:path'
import { APP_NAME } from '../shared/defaults'
import { hardenWebContents, secureWebPreferences } from './security'

export type RendererPage = 'index.html' | 'overlay.html'

function preloadPath(): string {
  return join(__dirname, '../preload/index.js')
}

export function resolveRendererUrl(
  page: RendererPage,
  devServerUrl: string | undefined = process.env['ELECTRON_RENDERER_URL']
): string | null {
  if (!devServerUrl) {
    return null
  }
  const base = devServerUrl.endsWith('/') ? devServerUrl : `${devServerUrl}/`
  return new URL(page, base).toString()
}

async function loadRendererPage(window: BrowserWindow, page: RendererPage): Promise<void> {
  const devUrl = resolveRendererUrl(page)
  if (devUrl) {
    await window.loadURL(devUrl)
  } else {
    await window.loadFile(join(__dirname, '../renderer', page))
  }
}

export function createDashboardWindow(options: { showOnReady?: boolean } = {}): BrowserWindow {
  const window = new BrowserWindow({
    width: 480,
    height: 680,
    minWidth: 400,
    minHeight: 520,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#141415',
    title: APP_NAME,
    webPreferences: secureWebPreferences(preloadPath())
  })

  hardenWebContents(window.webContents)

  if (options.showOnReady ?? true) {
    window.once('ready-to-show', () => {
      if (!window.isDestroyed()) {
        window.show()
      }
    })
  }

  void loadRendererPage(window, 'index.html')
  return window
}

export function createOverlayWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 360,
    height: 64,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    focusable: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    webPreferences: secureWebPreferences(preloadPath())
  })

  hardenWebContents(window.webContents)
  window.setAlwaysOnTop(true, 'floating')

  void loadRendererPage(window, 'overlay.html')
  return window
}
