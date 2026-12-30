import { execFile } from 'node:child_process'
import { clipboard } from 'electron'
import { createLinuxPasteAdapters } from './paste-adapters'
import { TextInserter } from './text-inserter'
import type { CommandRunner, PasteResult } from './types'

export { TextInserter } from './text-inserter'
export {
  createLinuxPasteAdapters,
  isExecutableOnPath
} from './paste-adapters'
export type {
  ClipboardLike,
  CommandRunner,
  PasteAdapter,
  PasteAdapterId,
  PasteResult,
  TextInsertResult,
  TextInserterOptions
} from './types'

const PASTE_COMMAND_TIMEOUT_MS = 2500

/**
 * Run a paste helper without a shell. Only fixed adapter commands and fixed
 * arguments reach this runner, so no transcript text is ever passed to a shell.
 */
export function runPasteCommand(
  command: string,
  args: readonly string[]
): Promise<PasteResult> {
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { timeout: PASTE_COMMAND_TIMEOUT_MS, windowsHide: true },
      (error) => {
        resolve(
          error
            ? { ok: false, reason: 'Paste command failed or timed out.' }
            : { ok: true }
        )
      }
    )
  })
}

export function createTextInserter(options: { beforePaste?: () => void | Promise<void> } = {}): TextInserter {
  return new TextInserter({
    clipboard,
    beforePaste: options.beforePaste,
    adapters: createLinuxPasteAdapters({ runCommand: runPasteCommand })
  })
}
