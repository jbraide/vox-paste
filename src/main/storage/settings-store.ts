import { createDefaultSettings } from '../../shared/defaults'
import type { ErrorCode, PublicSettings, SettingsPatch } from '../../shared/types'
import { validateSettings, validateSettingsPatch } from '../../shared/validation'
import { JsonFileStore } from './json-file-store'

export class SettingsStoreError extends Error {
  readonly code: ErrorCode

  constructor(code: ErrorCode, message: string) {
    super(message)
    this.name = 'SettingsStoreError'
    this.code = code
  }
}

export interface SettingsSideEffects {
  /** Apply the new settings to live services. Throw on failure. */
  apply(prev: PublicSettings, next: PublicSettings): Promise<void>
  /** Best-effort restore after a failed apply or failed save. */
  rollback(prev: PublicSettings, next: PublicSettings): Promise<void>
}

export interface SettingsStoreOptions {
  filePath: string
  now?: () => Date
}

export interface SettingsLoadResult {
  settings: PublicSettings
  recovered: boolean
  backupPath?: string
}

type SettingsListener = (settings: PublicSettings, previous: PublicSettings) => void

function cloneSettings(settings: PublicSettings): PublicSettings {
  return {
    ...settings,
    dictionaryTerms: settings.dictionaryTerms.map((term) => ({ ...term })),
    replacementRules: settings.replacementRules.map((rule) => ({ ...rule }))
  }
}

function settingsEqual(a: PublicSettings, b: PublicSettings): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function validationMessage(errors: readonly { message: string }[]): string {
  return errors.map((error) => error.message).join(' ')
}

/**
 * Fill fields missing from older settings files with defaults so an upgrade
 * does not treat the file as corrupt.
 */
function withDefaultFields(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return value
  }
  const defaults = createDefaultSettings()
  const stored = value as Record<string, unknown>
  const merged: Record<string, unknown> = { ...defaults }
  for (const key of Object.keys(defaults)) {
    if (key in stored) {
      merged[key] = stored[key]
    }
  }
  return merged
}

/**
 * Owns validated public settings. Side effects run before the commit; if one
 * fails, the rollback runs and the previous settings stay active on disk and
 * in memory.
 */
export class SettingsStore {
  private readonly fileStore: JsonFileStore<PublicSettings>
  private readonly listeners = new Set<SettingsListener>()
  private current: PublicSettings = createDefaultSettings()
  private queue: Promise<void> = Promise.resolve()

  constructor(options: SettingsStoreOptions) {
    this.fileStore = new JsonFileStore<PublicSettings>({
      filePath: options.filePath,
      isValid: (value) => validateSettings(withDefaultFields(value)).ok,
      now: options.now
    })
  }

  load(): Promise<SettingsLoadResult> {
    return this.enqueue(async () => {
      const result = await this.fileStore.read()
      if (result.recovery !== null) {
        this.current = createDefaultSettings()
        return {
          settings: this.get(),
          recovered: true,
          backupPath: result.recovery.backupPath
        }
      }

      if (result.value !== null) {
        const validated = validateSettings(withDefaultFields(result.value))
        this.current = validated.ok ? validated.value : createDefaultSettings()
      } else {
        this.current = createDefaultSettings()
      }

      return { settings: this.get(), recovered: false }
    })
  }

  get(): PublicSettings {
    return cloneSettings(this.current)
  }

  subscribe(listener: SettingsListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  update(patch: SettingsPatch, sideEffects?: SettingsSideEffects): Promise<PublicSettings> {
    return this.enqueue(async () => {
      const validatedPatch = validateSettingsPatch(patch)
      if (!validatedPatch.ok) {
        throw new SettingsStoreError('SETTINGS_INVALID', validationMessage(validatedPatch.errors))
      }

      const previous = this.current
      const candidate: PublicSettings = { ...previous, ...validatedPatch.value }
      const checked = validateSettings(candidate)
      if (!checked.ok) {
        throw new SettingsStoreError('SETTINGS_INVALID', validationMessage(checked.errors))
      }
      const next = checked.value

      if (settingsEqual(previous, next)) {
        return this.get()
      }

      if (sideEffects) {
        try {
          await sideEffects.apply(previous, next)
        } catch (error) {
          try {
            await sideEffects.rollback(previous, next)
          } catch {
            // Rollback is best effort. The old settings are still stored.
          }
          if (error instanceof SettingsStoreError) {
            throw error
          }
          throw new SettingsStoreError(
            'SETTINGS_SAVE_FAILED',
            'The settings change could not be applied. The previous settings are still active.'
          )
        }
      }

      try {
        await this.fileStore.write(next)
      } catch {
        if (sideEffects) {
          try {
            await sideEffects.rollback(previous, next)
          } catch {
            // Rollback is best effort.
          }
        }
        throw new SettingsStoreError(
          'SETTINGS_SAVE_FAILED',
          'Could not save settings. Check that the app data folder is writable.'
        )
      }

      this.current = next
      const snapshot = this.get()
      const previousSnapshot = cloneSettings(previous)
      for (const listener of [...this.listeners]) {
        try {
          listener(snapshot, previousSnapshot)
        } catch {
          // A listener must not break a saved settings change.
        }
      }
      return snapshot
    })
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
