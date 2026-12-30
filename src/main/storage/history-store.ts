import { MAX_COPY_TEXT_LENGTH, MAX_HISTORY_ENTRIES } from '../../shared/defaults'
import { isCleanupMode } from '../../shared/modes'
import type {
  CleanupStatus,
  HistoryEntry,
  InsertionOutcome,
  CleanupMode
} from '../../shared/types'
import { JsonFileStore } from './json-file-store'

interface HistoryFile {
  version: 1
  entries: HistoryEntry[]
}

export interface HistoryLoadResult {
  recovered: boolean
  backupPath?: string
}

export interface HistoryEntryUpdate {
  finalText?: string
  requestedMode?: CleanupMode
  cleanupStatus?: CleanupStatus
  /** Use null to clear an old warning after a successful cleanup rerun. */
  warning?: string | null
}

const CLEANUP_STATUSES: ReadonlySet<string> = new Set(['applied', 'skipped', 'fallback'])
const INSERTION_OUTCOMES: ReadonlySet<string> = new Set(['pasted', 'copied'])
const MAX_WARNING_LENGTH = 1000

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isHistoryEntry(value: unknown): value is HistoryEntry {
  if (!isPlainRecord(value)) {
    return false
  }
  if (
    typeof value['id'] !== 'string' ||
    value['id'].length === 0 ||
    value['id'].length > 100 ||
    typeof value['createdAt'] !== 'string' ||
    Number.isNaN(Date.parse(value['createdAt'])) ||
    typeof value['durationMs'] !== 'number' ||
    !Number.isInteger(value['durationMs']) ||
    value['durationMs'] < 0 ||
    typeof value['rawTranscript'] !== 'string' ||
    typeof value['finalText'] !== 'string' ||
    value['finalText'].length > MAX_COPY_TEXT_LENGTH * 2 ||
    !isCleanupMode(value['requestedMode']) ||
    typeof value['cleanupStatus'] !== 'string' ||
    !CLEANUP_STATUSES.has(value['cleanupStatus']) ||
    typeof value['insertion'] !== 'string' ||
    !INSERTION_OUTCOMES.has(value['insertion'])
  ) {
    return false
  }
  if (value['warning'] !== undefined) {
    if (typeof value['warning'] !== 'string' || value['warning'].length > MAX_WARNING_LENGTH) {
      return false
    }
  }
  return true
}

function isHistoryFile(value: unknown): value is HistoryFile {
  return (
    isPlainRecord(value) &&
    value['version'] === 1 &&
    Array.isArray(value['entries']) &&
    value['entries'].every(isHistoryEntry)
  )
}

function cloneEntry(entry: HistoryEntry): HistoryEntry {
  return entry.warning === undefined
    ? { ...entry }
    : { ...entry, warning: entry.warning }
}

/**
 * Local dictation history, stored oldest to newest on disk and returned
 * newest first. The cap keeps the newest 100 entries.
 */
export class HistoryStore {
  private readonly fileStore: JsonFileStore<HistoryFile>
  private entries: HistoryEntry[] = []
  private queue: Promise<void> = Promise.resolve()

  constructor(options: { filePath: string; now?: () => Date }) {
    this.fileStore = new JsonFileStore<HistoryFile>({
      filePath: options.filePath,
      isValid: isHistoryFile,
      now: options.now
    })
  }

  load(): Promise<HistoryLoadResult> {
    return this.enqueue(async () => {
      const result = await this.fileStore.read()
      if (result.recovery !== null) {
        this.entries = []
        return { recovered: true, backupPath: result.recovery.backupPath }
      }
      const entries = result.value?.entries ?? []
      this.entries = entries.slice(-MAX_HISTORY_ENTRIES).map(cloneEntry)
      return { recovered: false }
    })
  }

  /** Newest entry first. */
  list(): HistoryEntry[] {
    return this.entries
      .slice()
      .reverse()
      .map(cloneEntry)
  }

  get(id: string): HistoryEntry | null {
    const entry = this.entries.find((item) => item.id === id)
    return entry ? cloneEntry(entry) : null
  }

  add(entry: HistoryEntry): Promise<HistoryEntry> {
    return this.enqueue(async () => {
      if (!isHistoryEntry(entry)) {
        throw new Error('History entry is invalid.')
      }
      let next = [...this.entries, cloneEntry(entry)]
      if (next.length > MAX_HISTORY_ENTRIES) {
        next = next.slice(next.length - MAX_HISTORY_ENTRIES)
      }
      await this.persist(next)
      this.entries = next
      return cloneEntry(entry)
    })
  }

  update(id: string, patch: HistoryEntryUpdate): Promise<HistoryEntry | null> {
    return this.enqueue(async () => {
      const index = this.entries.findIndex((item) => item.id === id)
      if (index === -1) {
        return null
      }
      const current = this.entries[index]
      if (!current) {
        return null
      }

      const updated: HistoryEntry = { ...current }
      if (patch.finalText !== undefined) {
        updated.finalText = patch.finalText
      }
      if (patch.requestedMode !== undefined) {
        updated.requestedMode = patch.requestedMode
      }
      if (patch.cleanupStatus !== undefined) {
        updated.cleanupStatus = patch.cleanupStatus
      }
      if (patch.warning === null) {
        delete updated.warning
      } else if (patch.warning !== undefined) {
        updated.warning = patch.warning
      }

      if (!isHistoryEntry(updated)) {
        throw new Error('Updated history entry is invalid.')
      }

      const next = [...this.entries]
      next[index] = updated
      await this.persist(next)
      this.entries = next
      return cloneEntry(updated)
    })
  }

  delete(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const index = this.entries.findIndex((entry) => entry.id === id)
      if (index === -1) {
        return false
      }
      const next = this.entries.filter((entry) => entry.id !== id)
      await this.persist(next)
      this.entries = next
      return true
    })
  }

  clear(): Promise<void> {
    return this.enqueue(async () => {
      await this.persist([])
      this.entries = []
    })
  }

  private persist(entries: HistoryEntry[]): Promise<void> {
    return this.fileStore.write({ version: 1, entries })
  }

  private enqueue<R>(task: () => Promise<R>): Promise<R> {
    const run = this.queue.then(task, task)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
}
