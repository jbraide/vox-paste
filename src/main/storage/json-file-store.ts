import { access, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

export interface RecoveryInfo {
  /** The damaged file that was moved aside. */
  backupPath: string
  reason: 'corrupt' | 'unreadable'
}

export interface JsonReadResult<T> {
  value: T | null
  recovery: RecoveryInfo | null
}

export interface JsonFileStoreOptions<T> {
  filePath: string
  /** Return false when parsed JSON is structurally invalid. */
  isValid?: (value: unknown) => boolean
  now?: () => Date
  /** File mode for new files. Defaults to 0600. */
  mode?: number
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  )
}

function backupStamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-')
}

/**
 * Small JSON file helper with serialized atomic writes.
 * A corrupt, invalid, or unreadable file is renamed to a sibling backup and
 * reported so callers can start from safe defaults and notify the user.
 */
export class JsonFileStore<T> {
  readonly filePath: string
  private readonly isValid?: (value: unknown) => boolean
  private readonly now: () => Date
  private readonly mode: number
  private queue: Promise<void> = Promise.resolve()

  constructor(options: JsonFileStoreOptions<T>) {
    this.filePath = options.filePath
    this.isValid = options.isValid
    this.now = options.now ?? ((): Date => new Date())
    this.mode = options.mode ?? 0o600
  }

  read(): Promise<JsonReadResult<T>> {
    return this.enqueue(() => this.readUnsafe())
  }

  write(value: T): Promise<void> {
    return this.enqueue(() => this.writeUnsafe(value))
  }

  /**
   * Read, transform, and write as one serialized step. Do not call read/write
   * on this same store inside the mutator.
   */
  update(mutator: (current: T | null) => T | Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      const current = await this.readUnsafe()
      const next = await mutator(current.value)
      await this.writeUnsafe(next)
      return next
    })
  }

  /** Move the current file aside as a backup. Returns the backup path. */
  quarantine(reason: RecoveryInfo['reason'] = 'corrupt'): Promise<string> {
    return this.enqueue(() => this.quarantineUnsafe(reason))
  }

  private enqueue<R>(task: () => Promise<R>): Promise<R> {
    const run = this.queue.then(task, task)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async readUnsafe(): Promise<JsonReadResult<T>> {
    let raw: string
    try {
      raw = await readFile(this.filePath, 'utf8')
    } catch (error) {
      if (isErrno(error, 'ENOENT')) {
        return { value: null, recovery: null }
      }
      const backupPath = await this.quarantineUnsafe('unreadable')
      return { value: null, recovery: { backupPath, reason: 'unreadable' } }
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      const backupPath = await this.quarantineUnsafe('corrupt')
      return { value: null, recovery: { backupPath, reason: 'corrupt' } }
    }

    if (this.isValid && !this.isValid(parsed)) {
      const backupPath = await this.quarantineUnsafe('corrupt')
      return { value: null, recovery: { backupPath, reason: 'corrupt' } }
    }

    return { value: parsed as T, recovery: null }
  }

  private async quarantineUnsafe(reason: RecoveryInfo['reason']): Promise<string> {
    const stamp = backupStamp(this.now())
    const base = `${this.filePath}.${reason}-${stamp}`
    let backupPath = base
    let counter = 1

    // Avoid overwriting an earlier backup made in the same second. On Linux
    // rename() replaces an existing target without an error, so check the
    // backup name first instead of relying on EEXIST.
    for (;;) {
      let backupExists = true
      try {
        await access(backupPath)
      } catch (error) {
        if (isErrno(error, 'ENOENT')) {
          backupExists = false
        } else {
          return ''
        }
      }
      if (backupExists) {
        backupPath = `${base}-${counter}`
        counter += 1
        continue
      }
      try {
        await rename(this.filePath, backupPath)
        return backupPath
      } catch (error) {
        if (isErrno(error, 'ENOENT')) {
          return ''
        }
        // The backup name was taken in the meantime or rename is blocked.
        // Try the next name; the source file is still in place.
        backupPath = `${base}-${counter}`
        counter += 1
        if (counter > 100) {
          return ''
        }
      }
    }
  }

  private async writeUnsafe(value: T): Promise<void> {
    const directory = dirname(this.filePath)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const tempPath = `${this.filePath}.tmp`
    const data = `${JSON.stringify(value, null, 2)}\n`

    let handle: Awaited<ReturnType<typeof open>> | null = null
    try {
      handle = await open(tempPath, 'w', this.mode)
      await handle.writeFile(data, 'utf8')
      await handle.sync()
      await handle.close()
      handle = null
      await rename(tempPath, this.filePath)
    } catch (error) {
      if (handle) {
        try {
          await handle.close()
        } catch {
          // Ignore close errors during cleanup.
        }
      }
      try {
        await rm(tempPath, { force: true })
      } catch {
        // Ignore temp cleanup errors.
      }
      throw error
    }
  }
}
