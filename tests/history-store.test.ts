import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HistoryStore } from '../src/main/storage/history-store'
import type { HistoryEntry } from '../src/shared/types'

const tempDirs: string[] = []

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'flow-history-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeEntry(index: number, overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    id: `entry-${index}`,
    createdAt: new Date(Date.UTC(2026, 11, 17, 10, 0, index)).toISOString(),
    durationMs: 1200 + index,
    rawTranscript: `raw ${index}`,
    finalText: `final ${index}`,
    requestedMode: 'clean',
    cleanupStatus: 'applied',
    insertion: 'copied',
    ...overrides
  }
}

describe('HistoryStore', () => {
  it('starts empty, adds entries, lists newest first, and persists across restarts', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'history.json')
    const store = new HistoryStore({ filePath })
    expect(await store.load()).toEqual({ recovered: false })

    const warning = makeEntry(1, { warning: 'Raw fallback used.', insertion: 'pasted' })
    await store.add(warning)
    await store.add(makeEntry(2))

    const list = store.list()
    expect(list.map((entry) => entry.id)).toEqual(['entry-2', 'entry-1'])
    expect(store.get('entry-1')).toEqual({ ...warning })

    const reloaded = new HistoryStore({ filePath })
    await reloaded.load()
    expect(reloaded.list().map((entry) => entry.id)).toEqual(['entry-2', 'entry-1'])
    expect(JSON.parse(readFileSync(filePath, 'utf8')).version).toBe(1)
  })

  it('keeps only the newest 100 entries and removes the oldest first', async () => {
    const dir = makeDir()
    const fineCapStore = new HistoryStore({ filePath: join(dir, 'history.json') })
    await fineCapStore.load()

    for (let index = 0; index < 105; index += 1) {
      await fineCapStore.add(makeEntry(index))
    }

    const entries = fineCapStore.list()
    expect(entries).toHaveLength(100)
    expect(entries[0]?.id).toBe('entry-104')
    expect(entries.at(-1)?.id).toBe('entry-5')
    expect(entries.some((entry) => entry.id === 'entry-4')).toBe(false)
  })

  it('handles concurrent adds in order without losing entries', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'history.json')
    const store = new HistoryStore({ filePath })
    await store.load()

    await Promise.all(Array.from({ length: 5 }, (_, index) => store.add(makeEntry(index))))

    expect(store.list().map((entry) => entry.id)).toEqual([
      'entry-4',
      'entry-3',
      'entry-2',
      'entry-1',
      'entry-0'
    ])
    const reloaded = new HistoryStore({ filePath })
    await reloaded.load()
    expect(reloaded.list()).toHaveLength(5)
  })

  it('updates an entry in place without changing its position', async () => {
    const dir = makeDir()
    const store = new HistoryStore({ filePath: join(dir, 'history.json') })
    await store.load()
    await store.add(makeEntry(1, { warning: 'Old warning.' }))
    await store.add(makeEntry(2))
    await store.add(makeEntry(3))

    const updated = await store.update('entry-2', {
      finalText: 'Cleaned again',
      requestedMode: 'formal',
      cleanupStatus: 'applied',
      warning: null
    })

    expect(updated).toMatchObject({
      id: 'entry-2',
      finalText: 'Cleaned again',
      requestedMode: 'formal',
      cleanupStatus: 'applied'
    })
    expect(updated?.warning).toBeUndefined()
    expect(store.list().map((entry) => entry.id)).toEqual(['entry-3', 'entry-2', 'entry-1'])
    expect(await store.update('missing', { finalText: 'x' })).toBeNull()
  })

  it('deletes one entry or clears all entries', async () => {
    const dir = makeDir()
    const store = new HistoryStore({ filePath: join(dir, 'history.json') })
    await store.load()
    await store.add(makeEntry(1))
    await store.add(makeEntry(2))

    expect(await store.delete('entry-1')).toBe(true)
    expect(await store.delete('entry-1')).toBe(false)
    expect(store.list().map((entry) => entry.id)).toEqual(['entry-2'])

    await store.clear()
    expect(store.list()).toEqual([])
    expect(JSON.parse(readFileSync(store['fileStore'].filePath, 'utf8'))).toEqual({
      version: 1,
      entries: []
    })
  })

  it('backs up corrupt history files and starts empty', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'history.json')
    writeFileSync(filePath, '{not json', 'utf8')
    const store = new HistoryStore({ filePath })

    const result = await store.load()

    expect(result.recovered).toBe(true)
    expect(result.backupPath).toContain('.corrupt-')
    expect(existsSync(filePath)).toBe(false)
    expect(store.list()).toEqual([])
  })

  it('backs up a history file with invalid entry shapes', async () => {
    const dir = makeDir()
    const filePath = join(dir, 'history.json')
    writeFileSync(filePath, JSON.stringify({ version: 1, entries: [{ id: 42 }] }), 'utf8')
    const store = new HistoryStore({ filePath })

    const result = await store.load()

    expect(result.recovered).toBe(true)
    expect(store.list()).toEqual([])
  })
})
