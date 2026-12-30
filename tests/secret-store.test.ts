import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SecretStore, type SecretCipher } from '../src/main/storage/secret-store'

const tempDirs: string[] = []

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'flow-secrets-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeCipher(options: {
  available?: boolean
  backend?: string
  failEncrypt?: boolean
  failDecrypt?: boolean
} = {}): SecretCipher {
  return {
    isEncryptionAvailable: () => options.available ?? true,
    getSelectedStorageBackend: () => options.backend ?? 'gnome_libsecret',
    encryptString: (plain) => {
      if (options.failEncrypt) {
        throw new Error('keyring locked')
      }
      return Buffer.from(`enc:${plain}`, 'utf8')
    },
    decryptString: (encrypted) => {
      if (options.failDecrypt) {
        throw new Error('cannot decrypt')
      }
      const text = encrypted.toString('utf8')
      if (!text.startsWith('enc:')) {
        throw new Error('bad ciphertext')
      }
      return text.slice(4)
    }
  }
}

describe('SecretStore encrypted mode', () => {
  it('stores only base64 ciphertext and loads keys again', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'secrets.json')
    const store = new SecretStore({ filePath, cipher: makeCipher(), platform: 'linux' })

    expect(store.mode).toBe('encrypted')
    expect(store.getStatus()).toEqual({
      groqConfigured: false,
      deepseekConfigured: false,
      openrouterConfigured: false,
      storage: 'encrypted'
    })

    await store.set('groq', '  gsk-secret-value  ')
    await store.set('deepseek', 'dsk-secret-value')
    await store.set('openrouter', 'or-secret-value')

    expect(store.get('groq')).toBe('gsk-secret-value')
    expect(store.getStatus()).toEqual({
      groqConfigured: true,
      deepseekConfigured: true,
      openrouterConfigured: true,
      storage: 'encrypted'
    })
    const raw = readFileSync(filePath, 'utf8')
    expect(raw).not.toContain('gsk-secret-value')
    expect(raw).not.toContain('dsk-secret-value')
    expect(raw).not.toContain('or-secret-value')
    expect(JSON.parse(raw)).toEqual({
      version: 1,
      groq: Buffer.from('enc:gsk-secret-value').toString('base64'),
      deepseek: Buffer.from('enc:dsk-secret-value').toString('base64'),
      openrouter: Buffer.from('enc:or-secret-value').toString('base64')
    })

    const reloaded = new SecretStore({ filePath, cipher: makeCipher(), platform: 'linux' })
    expect(await reloaded.load()).toEqual({ recovered: false })
    expect(reloaded.get('groq')).toBe('gsk-secret-value')
    expect(reloaded.get('deepseek')).toBe('dsk-secret-value')
    expect(reloaded.get('openrouter')).toBe('or-secret-value')

    await reloaded.clear('groq')
    expect(reloaded.get('groq')).toBeNull()
    expect(reloaded.getStatus()).toEqual({
      groqConfigured: false,
      deepseekConfigured: true,
      openrouterConfigured: true,
      storage: 'encrypted'
    })
    expect(readFileSync(filePath, 'utf8')).not.toContain('gsk-secret-value')
  })

  it('rejects empty or invalid keys without changing stored keys', async () => {
    const dir = makeDir()
    const store = new SecretStore({
      filePath: join(dir, 'secrets.json'),
      cipher: makeCipher(),
      platform: 'linux'
    })
    await store.set('groq', 'good-key')

    await expect(store.set('groq', '   ')).rejects.toThrow('empty or invalid')
    await expect(store.set('groq', 'bad\nkey')).rejects.toThrow('empty or invalid')
    expect(store.get('groq')).toBe('good-key')
  })

  it('backs up corrupt secret files and starts empty', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'secrets.json')
    writeFileSync(filePath, '{broken', 'utf8')
    const store = new SecretStore({ filePath, cipher: makeCipher(), platform: 'linux' })

    const result = await store.load()

    expect(result.recovered).toBe(true)
    expect(result.backupPath).toBeTruthy()
    expect(existsSync(filePath)).toBe(false)
    expect(store.getStatus().groqConfigured).toBe(false)
  })

  it('quarantines a file that cannot be decrypted', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'secrets.json')
    writeFileSync(
      filePath,
      JSON.stringify({ version: 1, groq: Buffer.from('not-our-cipher').toString('base64') }),
      'utf8'
    )
    const store = new SecretStore({
      filePath,
      cipher: makeCipher({ failDecrypt: true }),
      platform: 'linux'
    })

    const result = await store.load()

    expect(result.recovered).toBe(true)
    expect(result.backupPath).toContain('.corrupt-')
    expect(store.get('groq')).toBeNull()
  })

  it('keeps existing keys when encryption or writing fails', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'secrets.json')
    const store = new SecretStore({ filePath, cipher: makeCipher(), platform: 'linux' })
    await store.set('groq', 'first-key')

    chmodSync(dir, 0o500)
    const lockedStore = new SecretStore({
      filePath,
      cipher: makeCipher(),
      platform: 'linux'
    })
    await lockedStore.load()
    await expect(lockedStore.set('deepseek', 'second-key')).rejects.toThrow()
    expect(lockedStore.get('deepseek')).toBeNull()
    chmodSync(dir, 0o700)

    const encryptFails = new SecretStore({
      filePath,
      cipher: makeCipher({ failEncrypt: true }),
      platform: 'linux'
    })
    await expect(encryptFails.set('groq', 'new-key')).rejects.toThrow('keyring locked')
    expect(encryptFails.get('groq')).toBeNull()
  })
})

describe('SecretStore memory-only mode', () => {
  it('treats Linux basic_text as not encrypted and never writes a file', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'secrets.json')
    const store = new SecretStore({
      filePath,
      cipher: makeCipher({ backend: 'basic_text' }),
      platform: 'linux'
    })

    expect(store.mode).toBe('memory-only')
    await store.set('groq', 'session-only-key')
    expect(store.get('groq')).toBe('session-only-key')
    expect(store.getStatus()).toEqual({
      groqConfigured: true,
      deepseekConfigured: false,
      openrouterConfigured: false,
      storage: 'memory-only'
    })
    expect(existsSync(filePath)).toBe(false)
    expect(readdirSync(dir)).toEqual([])

    await store.clear('groq')
    expect(store.get('groq')).toBeNull()
    expect(existsSync(filePath)).toBe(false)
  })

  it('uses memory-only mode when safeStorage is unavailable', async () => {
    const dir = makeDir()
    const store = new SecretStore({
      filePath: join(dir, 'secrets.json'),
      cipher: makeCipher({ available: false }),
      platform: 'linux'
    })

    expect(store.mode).toBe('memory-only')
    await store.set('deepseek', 'temp-key')
    expect(await store.load()).toEqual({ recovered: false })
    expect(store.get('deepseek')).toBe('temp-key')
  })
})
