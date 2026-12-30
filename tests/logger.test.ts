import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LOG_BACKUP_FILE_NAME,
  LOG_FILE_NAME,
  createLogger,
  type FlowLogEvent,
  type LogFields
} from '../src/main/logging/logger'

const tempDirs: string[] = []

function makeLogDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'flow-logger-'))
  tempDirs.push(dir)
  return dir
}

function readLines(path: string): Array<Record<string, unknown>> {
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('metadata logger', () => {
  it('writes allowed metadata as JSON lines and creates the log folder', () => {
    const root = makeLogDir()
    const logDir = join(root, 'nested', 'logs')
    const logger = createLogger({
      logDir,
      now: () => new Date('2026-12-17T10:00:00.000Z')
    })

    logger.info('groq_request', {
      provider: 'groq',
      model: 'whisper-large-v3-turbo',
      durationMs: 1234.6,
      attempt: 1,
      outcome: 'request_sent'
    })

    const lines = readLines(join(logDir, LOG_FILE_NAME))
    expect(lines).toEqual([
      {
        ts: '2026-12-17T10:00:00.000Z',
        level: 'info',
        event: 'groq_request',
        provider: 'groq',
        model: 'whisper-large-v3-turbo',
        durationMs: 1235,
        outcome: 'request_sent',
        attempt: 1
      }
    ])
  })

  it('drops keys, prompts, transcripts, final text, audio, and other non-allowlisted fields', () => {
    const logDir = makeLogDir()
    const logger = createLogger({ logDir, now: () => new Date('2026-12-17T10:00:00.000Z') })

    logger.warn('groq_failure', {
      provider: 'groq',
      errorCode: 'GROQ_TIMEOUT',
      apiKey: 'sk-live-secret-value',
      authorization: 'Bearer sk-live-secret-value',
      prompt: 'private prompt text',
      transcript: 'private transcript text',
      finalText: 'private final text',
      audio: new Uint8Array([1, 2, 3]),
      text: 'other private text',
      headers: { Authorization: 'Bearer sk-live-secret-value' },
      nested: { secret: 'sk-live-secret-value' }
    } as unknown as LogFields)

    const raw = readFileSync(join(logDir, LOG_FILE_NAME), 'utf8')
    expect(raw).not.toContain('sk-live-secret-value')
    expect(raw).not.toContain('private prompt text')
    expect(raw).not.toContain('private transcript text')
    expect(raw).not.toContain('private final text')
    expect(raw).not.toContain('other private text')
    expect(raw).not.toContain('Authorization')

    const line = readLines(join(logDir, LOG_FILE_NAME))[0]
    expect(line).toEqual({
      ts: '2026-12-17T10:00:00.000Z',
      level: 'warn',
      event: 'groq_failure',
      provider: 'groq',
      errorCode: 'GROQ_TIMEOUT'
    })
  })

  it('omits invalid field values and replaces unknown event names', () => {
    const logDir = makeLogDir()
    const logger = createLogger({ logDir })

    logger.error('raw secret prompt as event' as FlowLogEvent, {
      provider: 'anthropic',
      model: 'm'.repeat(101),
      durationMs: -5,
      errorCode: 'not valid',
      outcome: 'Has Spaces',
      attempt: 0,
      apiKey: 'sk-should-not-appear'
    } as unknown as LogFields)

    const raw = readFileSync(join(logDir, LOG_FILE_NAME), 'utf8')
    expect(raw).not.toContain('raw secret prompt as event')
    expect(raw).not.toContain('sk-should-not-appear')
    expect(raw).not.toContain('anthropic')

    const line = readLines(join(logDir, LOG_FILE_NAME))[0]
    expect(Object.keys(line ?? {}).sort()).toEqual(['event', 'level', 'ts'])
    expect(line?.event).toBe('unknown_event')
  })

  it('rotates at the size cap and keeps one backup', () => {
    const logDir = makeLogDir()
    const maxBytes = 600
    const logger = createLogger({
      logDir,
      maxBytes,
      now: () => new Date('2026-12-17T10:00:00.000Z')
    })

    for (let index = 0; index < 40; index += 1) {
      logger.info('history_updated', {
        provider: 'deepseek',
        model: 'deepseek-chat',
        durationMs: index,
        outcome: 'saved'
      })
    }

    expect(readdirSync(logDir).sort()).toEqual([LOG_BACKUP_FILE_NAME, LOG_FILE_NAME].sort())

    const currentPath = join(logDir, LOG_FILE_NAME)
    const backupPath = join(logDir, LOG_BACKUP_FILE_NAME)
    expect(statSync(currentPath).size).toBeLessThanOrEqual(maxBytes)
    expect(statSync(backupPath).size).toBeLessThanOrEqual(maxBytes)
    expect(statSync(currentPath).size).toBeGreaterThan(0)

    const currentLines = readLines(currentPath)
    const backupLines = readLines(backupPath)
    expect(currentLines.length).toBeGreaterThan(0)
    expect(backupLines.length).toBeGreaterThan(0)
    expect(currentLines.at(-1)?.durationMs).toBe(39)
  })

  it('does not throw when the log directory cannot be written', () => {
    const root = makeLogDir()
    const logger = createLogger({ logDir: join(root, 'missing-parent-file', 'logs') })

    expect(() => logger.info('app_started')).not.toThrow()
  })
})
