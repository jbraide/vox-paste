import { shell, type WebContents, type WebPreferences } from 'electron'
import { isAllowedExternalUrl, TRUSTED_EXTERNAL_ORIGINS } from '../shared/security'

export function secureWebPreferences(preloadPath: string): WebPreferences {
  return {
    preload: preloadPath,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    spellcheck: false
  }
}

/**
 * Deny page navigation and embedded webviews. New-window attempts are always
 * denied; only allowlisted HTTPS links may open in the system browser.
 */
export function hardenWebContents(
  contents: WebContents,
  allowedExternalOrigins: readonly string[] = TRUSTED_EXTERNAL_ORIGINS
): void {
  contents.on('will-navigate', (event) => {
    event.preventDefault()
  })

  contents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })

  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url, allowedExternalOrigins)) {
      void shell.openExternal(url).catch(() => undefined)
    }
    return { action: 'deny' }
  })
}
