import type {
  ClipboardLike,
  PasteAdapter,
  PasteAdapterId,
  TextInserterOptions,
  TextInsertResult
} from './types'

const COPY_FALLBACK_WARNING = 'Automatic paste is not available. Press Ctrl+V to paste.'
const PASTE_FAILED_WARNING = 'Automatic paste failed. Press Ctrl+V to paste.'
const CLIPBOARD_FAILED_WARNING = 'Could not copy the text to the clipboard.'
const CLIPBOARD_FAILED_MESSAGE =
  'Could not copy the text to the clipboard. Use the copy action to try again.'

/** Let the compositor restore focus and settle the new clipboard before pasting. */
export const PASTE_SETTLE_MS = 150

function defaultWait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Writes the final text to the clipboard, then tries the first usable paste
 * adapter when automatic paste is enabled. The clipboard copy always happens
 * first, so every paste failure still leaves the text ready for Ctrl+V.
 */
export class TextInserter {
  private readonly clipboard: ClipboardLike
  private readonly adapters: readonly PasteAdapter[]
  private readonly beforePaste?: () => void | Promise<void>
  private readonly wait: (ms: number) => Promise<void>
  private readonly settleDelayMs: number
  private selected: PasteAdapter | null | undefined = undefined

  constructor(options: TextInserterOptions) {
    this.clipboard = options.clipboard
    this.adapters = options.adapters
    this.beforePaste = options.beforePaste
    this.wait = options.wait ?? defaultWait
    this.settleDelayMs = options.settleDelayMs ?? PASTE_SETTLE_MS
  }

  /** Probe adapters once (first probe wins) and return the selected backend id. */
  async probe(): Promise<PasteAdapterId> {
    if (this.selected !== undefined) {
      return this.selected?.id ?? 'none'
    }

    let selected: PasteAdapter | null = null
    for (const adapter of this.adapters) {
      try {
        if (await adapter.probe()) {
          selected = adapter
          break
        }
      } catch {
        // A broken probe means the adapter is not usable.
      }
    }

    this.selected = selected
    return selected?.id ?? 'none'
  }

  async getBackendId(): Promise<PasteAdapterId> {
    if (this.selected === undefined) {
      await this.probe()
    }
    return this.selected?.id ?? 'none'
  }

  async insert(text: string, options: { automaticPaste: boolean }): Promise<TextInsertResult> {
    try {
      // Electron 45's clipboard API is asynchronous; fake clipboard adapters may be synchronous.
      await this.clipboard.writeText(text)
    } catch {
      return {
        outcome: 'copied',
        clipboardWritten: false,
        warning: CLIPBOARD_FAILED_WARNING,
        error: {
          code: 'CLIPBOARD_FAILED',
          message: CLIPBOARD_FAILED_MESSAGE,
          retryable: true
        }
      }
    }

    if (!options.automaticPaste) {
      return { outcome: 'copied', clipboardWritten: true }
    }

    await this.probe()
    if (this.selected === null || this.selected === undefined) {
      return {
        outcome: 'copied',
        clipboardWritten: true,
        warning: COPY_FALLBACK_WARNING
      }
    }

    // Try the selected helper first, then any other usable helper. A helper
    // can probe as installed but still fail on a given compositor (for example
    // wtype without the virtual keyboard protocol).
    const primary = this.selected
    const attemptOrder: PasteAdapter[] = [
      primary,
      ...this.adapters.filter((adapter) => adapter !== primary)
    ]
    // On Wayland the clipboard write only takes effect while the app has a
    // focused window. Keep the overlay visible through writeText, then hide it
    // so the target field regains focus before the paste shortcut is sent.
    try {
      await this.beforePaste?.()
    } catch {
      // A failed pre-paste hook must not block the paste attempt.
    }
    if (this.settleDelayMs > 0) {
      await this.wait(this.settleDelayMs)
    }
    for (const adapter of attemptOrder) {
      if (adapter !== primary) {
        let usable = false
        try {
          usable = await adapter.probe()
        } catch {
          usable = false
        }
        if (!usable) {
          continue
        }
      }
      let pasted = false
      try {
        pasted = (await adapter.paste()).ok
      } catch {
        pasted = false
      }
      if (pasted) {
        this.selected = adapter
        return { outcome: 'pasted', clipboardWritten: true }
      }
    }

    return {
      outcome: 'copied',
      clipboardWritten: true,
      warning: PASTE_FAILED_WARNING
    }
  }
}
