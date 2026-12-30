import type { AppError, InsertionOutcome } from '../../shared/types'

export type PasteAdapterId = 'wtype' | 'ydotool' | 'xdotool' | 'none'

export interface PasteResult {
  ok: boolean
  reason?: string
}

export interface PasteAdapter {
  readonly id: Exclude<PasteAdapterId, 'none'>
  probe(): Promise<boolean>
  paste(): Promise<PasteResult>
}

export interface ClipboardLike {
  writeText(text: string): void | Promise<void>
  readText?(): string | Promise<string>
}

export interface TextInsertResult {
  outcome: InsertionOutcome
  clipboardWritten: boolean
  warning?: string
  /** Set when writing the clipboard itself failed. The text is still in history. */
  error?: AppError
}

export interface TextInserterOptions {
  clipboard: ClipboardLike
  adapters: readonly PasteAdapter[]
  /** Runs after the clipboard write and before hiding/pasting. */
  beforePaste?: () => void | Promise<void>
  /** Delay before sending the paste shortcut; tests can pass 0. */
  settleDelayMs?: number
  wait?: (ms: number) => Promise<void>
}

export type CommandRunner = (
  command: string,
  args: readonly string[]
) => Promise<PasteResult>
