import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { JsonFileStore } from '../src/main/storage/json-file-store'

const tempDirs: string[] = []

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'flow-json-store-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      chmodSync(dir, 0o700)
    } catch {
      // Ignore.
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('JsonFileStore', () => {
  it('writes JSON atomically and reads it back without leaving a temp file', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'nested', 'data.json')
    const store = new JsonFileStore<{ items: string[] }>({ filePath })

    expect(await store.read()).toEqual({ value: null, recovery: null })
    await store.write({ items: ['one', 'two'] })

    expect(await store.read()).toEqual({ value: { items: ['one', 'two'] }, recovery: null })
    expect(readdirSync(join(dir, 'nested'))).toEqual(['data.json'])
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ items: ['one', 'two'] })
  })

  it('serializes concurrent updates without losing writes', async () => {
    const dir = makeDir()
    const store = new JsonFileStore<number[]>({ filePath: join(dir, 'data.json') })

    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        store.update((current) => [...(current ?? []), index])
      )
    )

    const result = await store.read()
    expect(result.value).toEqual(Array.from({ length: 20 }, (_, index) => index))
  })

  it('moves corrupt JSON aside and returns a null value with recovery details', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'data.json')
    writeFileSync(filePath, '{ not valid json', 'utf8')
    const store = new JsonFileStore<unknown>({
      filePath,
      now: () => new Date('2026-12-17T12:00:00.000Z')
    })

    const result = await store.read()

    expect(result.value).toBeNull()
    expect(result.recovery?.reason).toBe('corrupt')
    expect(result.recovery?.backupPath).toContain('data.json.corrupt-2026-12-17T12-00-00-000Z')
    expect(existsSync(filePath)).toBe(false)
    expect(readFileSync(result.recovery!.backupPath, 'utf8')).toBe('{ not valid json')
  })

  it('backs up parsed JSON that fails structure validation', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'data.json')
    writeFileSync(filePath, JSON.stringify({ version: 99 }), 'utf8')
    const store = new JsonFileStore<{ version: 1 }>({
      filePath,
      isValid: (value) => (value as { version?: unknown }).version === 1
    })

    const result = await store.read()

    expect(result.value).toBeNull()
    expect(result.recovery?.reason).toBe('corrupt')
    expect(existsSync(result.recovery!.backupPath)).toBe(true)
  })

  it('moves an unreadable file aside', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'data.json')
    writeFileSync(filePath, JSON.stringify({ ok: true }), 'utf8')
    chmodSync(filePath, 0o000)
    const store = new JsonFileStore<{ ok: boolean }>({ filePath })

    const result = await store.read()

    expect(result.value).toBeNull()
    expect(result.recovery?.reason).toBe('unreadable')
    expect(existsSync(filePath)).toBe(false)
    expect(existsSync(result.recovery!.backupPath)).toBe(true)
    chmodSync(result.recovery!.backupPath, 0o600)
  })

  it('keeps separate backups when corrupt files are quarantined in the same second', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'data.json')
    const now = () => new Date('2026-12-17T12:00:00.000Z')
    const store = new JsonFileStore<unknown>({ filePath, now })

    writeFileSync(filePath, 'first corrupt file', 'utf8')
    const first = await store.read()
    writeFileSync(filePath, 'second corrupt file', 'utf8')
    const second = await store.read()

    expect(first.recovery!.backupPath).not.toBe(second.recovery!.backupPath)
    expect(readFileSync(first.recovery!.backupPath, 'utf8')).toBe('first corrupt file')
    expect(readFileSync(second.recovery!.backupPath, 'utf8')).toBe('second corrupt file')
  })

  it('quarantines the current file on request', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'data.json')
    writeFileSync(filePath, '{"still":"here"}', 'utf8')
    const store = new JsonFileStore<unknown>({ filePath })

    const backupPath = await store.quarantine()

    expect(existsSync(filePath)).toBe(false)
    expect(readFileSync(backupPath, 'utf8')).toBe('{"still":"here"}')
    expect(backupPath).toContain('.corrupt-')
  })
})
