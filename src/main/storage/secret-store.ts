import { safeStorage } from 'electron'
import { MAX_API_KEY_LENGTH } from '../../shared/defaults'
import type { SecretProvider, SecretStatus, SecretStorageMode } from '../../shared/types'
import { JsonFileStore } from './json-file-store'

export interface SecretCipher {
  isEncryptionAvailable(): boolean
  getSelectedStorageBackend?(): string
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

interface StoredSecretsFile {
  version: 1
  groq?: string
  deepseek?: string
  openrouter?: string
}

export interface SecretStoreOptions {
  filePath: string
  cipher: SecretCipher
  now?: () => Date
  platform?: NodeJS.Platform
}

export interface SecretLoadResult {
  recovered: boolean
  backupPath?: string
}

const PROVIDERS: readonly SecretProvider[] = ['groq', 'deepseek', 'openrouter']
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

function isStoredSecretsFile(value: unknown): value is StoredSecretsFile {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const record = value as Record<string, unknown>
  if (record['version'] !== 1) {
    return false
  }
  for (const key of Object.keys(record)) {
    if (key !== 'version' && key !== 'groq' && key !== 'deepseek' && key !== 'openrouter') {
      return false
    }
  }
  for (const provider of PROVIDERS) {
    const encoded = record[provider]
    if (encoded === undefined) {
      continue
    }
    if (typeof encoded !== 'string' || encoded.length === 0 || !BASE64_PATTERN.test(encoded)) {
      return false
    }
  }
  return true
}

function determineMode(cipher: SecretCipher, platform: NodeJS.Platform): SecretStorageMode {
  let available = false
  try {
    available = cipher.isEncryptionAvailable()
  } catch {
    available = false
  }
  if (!available) {
    return 'memory-only'
  }

  if (platform === 'linux') {
    let backend = ''
    try {
      backend = cipher.getSelectedStorageBackend?.() ?? ''
    } catch {
      backend = ''
    }
    // Electron's basic_text backend is not encryption.
    if (backend.length === 0 || backend === 'basic_text') {
      return 'memory-only'
    }
  }

  return 'encrypted'
}

/**
 * Holds API keys in the main process only.
 * Encrypted mode writes base64 ciphertext through safeStorage. Memory-only
 * mode never reads or writes secrets.json and keys disappear on quit.
 */
export class SecretStore {
  readonly mode: SecretStorageMode
  private readonly cipher: SecretCipher
  private readonly fileStore: JsonFileStore<StoredSecretsFile>
  private values = new Map<SecretProvider, string>()
  private queue: Promise<void> = Promise.resolve()

  constructor(options: SecretStoreOptions) {
    this.cipher = options.cipher
    this.mode = determineMode(options.cipher, options.platform ?? process.platform)
    this.fileStore = new JsonFileStore<StoredSecretsFile>({
      filePath: options.filePath,
      isValid: isStoredSecretsFile,
      now: options.now
    })
  }

  async load(): Promise<SecretLoadResult> {
    if (this.mode !== 'encrypted') {
      // Memory-only keys live for this process; loading never clears them.
      return { recovered: false }
    }

    this.values.clear()
    const result = await this.fileStore.read()
    if (result.recovery !== null) {
      return { recovered: true, backupPath: result.recovery.backupPath }
    }
    if (result.value === null) {
      return { recovered: false }
    }

    const loaded = new Map<SecretProvider, string>()
    try {
      for (const provider of PROVIDERS) {
        const encoded = result.value[provider]
        if (encoded === undefined) {
          continue
        }
        const plain = this.cipher.decryptString(Buffer.from(encoded, 'base64'))
        if (typeof plain !== 'string' || plain.length === 0) {
          throw new Error('Decrypted secret is invalid.')
        }
        loaded.set(provider, plain)
      }
    } catch {
      // A file that cannot be decrypted is unusable. Move it aside and start
      // with no keys so the user can enter them again.
      const backupPath = await this.fileStore.quarantine('corrupt')
      return { recovered: true, backupPath }
    }

    this.values = loaded
    return { recovered: false }
  }

  get(provider: SecretProvider): string | null {
    return this.values.get(provider) ?? null
  }

  getStatus(): SecretStatus {
    return {
      groqConfigured: this.values.has('groq'),
      deepseekConfigured: this.values.has('deepseek'),
      openrouterConfigured: this.values.has('openrouter'),
      storage: this.mode
    }
  }

  set(provider: SecretProvider, key: string): Promise<void> {
    const normalized = key.trim()
    if (
      normalized.length === 0 ||
      normalized.length > MAX_API_KEY_LENGTH ||
      /[\u0000-\u001f\u007f]/.test(normalized)
    ) {
      return Promise.reject(new Error('API key is empty or invalid.'))
    }

    return this.enqueue(async () => {
      const next = new Map(this.values)
      next.set(provider, normalized)

      if (this.mode === 'encrypted') {
        await this.persist(next)
      }
      this.values = next
    })
  }

  clear(provider: SecretProvider): Promise<void> {
    return this.enqueue(async () => {
      if (!this.values.has(provider)) {
        return
      }
      const next = new Map(this.values)
      next.delete(provider)
      if (this.mode === 'encrypted') {
        await this.persist(next)
      }
      this.values = next
    })
  }

  private async persist(values: Map<SecretProvider, string>): Promise<void> {
    const record: StoredSecretsFile = { version: 1 }
    for (const provider of PROVIDERS) {
      const plain = values.get(provider)
      if (plain === undefined) {
        continue
      }
      const encrypted = this.cipher.encryptString(plain)
      record[provider] = encrypted.toString('base64')
    }
    await this.fileStore.write(record)
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task, task)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
}

export function createElectronSecretStore(filePath: string): SecretStore {
  const cipher: SecretCipher = {
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    getSelectedStorageBackend: () => safeStorage.getSelectedStorageBackend(),
    encryptString: (plainText) => safeStorage.encryptString(plainText),
    decryptString: (encrypted) => safeStorage.decryptString(encrypted)
  }
  return new SecretStore({ filePath, cipher })
}
