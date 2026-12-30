import { describe, expect, it } from 'vitest'
import { TextInserter } from '../src/main/insertion/text-inserter'
import type {
  ClipboardLike,
  PasteAdapter,
  PasteResult
} from '../src/main/insertion/types'

function makeInserter(options: ConstructorParameters<typeof TextInserter>[0]): TextInserter {
  return new TextInserter({ settleDelayMs: 0, ...options })
}

class FakeClipboard implements ClipboardLike {
  text = ''
  writes = 0
  failWrites = false

  writeText(text: string): void {
    this.writes += 1
    if (this.failWrites) {
      throw new Error('clipboard unavailable')
    }
    this.text = text
  }

  readText(): string {
    return this.text
  }
}

class FakeAdapter implements PasteAdapter {
  probeCalls = 0
  pasteCalls = 0
  throwOnProbe = false
  throwOnPaste = false

  constructor(
    readonly id: PasteAdapter['id'],
    private probeResult = true,
    private pasteResult: PasteResult = { ok: true }
  ) {}

  async probe(): Promise<boolean> {
    this.probeCalls += 1
    if (this.throwOnProbe) {
      throw new Error('probe failed')
    }
    return this.probeResult
  }

  async paste(): Promise<PasteResult> {
    this.pasteCalls += 1
    if (this.throwOnPaste) {
      throw new Error('paste failed')
    }
    return this.pasteResult
  }
}

describe('TextInserter', () => {
  it('writes the clipboard and uses the first usable paste adapter', async () => {
    const clipboard = new FakeClipboard()
    const wtype = new FakeAdapter('wtype', false)
    const ydotool = new FakeAdapter('ydotool', true)
    const xdotool = new FakeAdapter('xdotool', true)
    const inserter = makeInserter({ clipboard, adapters: [wtype, ydotool, xdotool] })

    const result = await inserter.insert('Final text.', { automaticPaste: true })

    expect(result).toEqual({ outcome: 'pasted', clipboardWritten: true })
    expect(clipboard.text).toBe('Final text.')
    expect(await inserter.getBackendId()).toBe('ydotool')
    expect(wtype.probeCalls).toBe(1)
    expect(ydotool.probeCalls).toBe(1)
    expect(ydotool.pasteCalls).toBe(1)
    // The adapter list stops at the first usable backend.
    expect(xdotool.probeCalls).toBe(0)
    expect(xdotool.pasteCalls).toBe(0)
  })

  it('caches the selected adapter across insertions', async () => {
    const clipboard = new FakeClipboard()
    const adapter = new FakeAdapter('wtype', true)
    const inserter = makeInserter({ clipboard, adapters: [adapter] })

    await inserter.insert('one', { automaticPaste: true })
    await inserter.insert('two', { automaticPaste: true })

    expect(adapter.probeCalls).toBe(1)
    expect(adapter.pasteCalls).toBe(2)
    expect(clipboard.text).toBe('two')
  })

  it('copies only when automatic paste is disabled', async () => {
    const clipboard = new FakeClipboard()
    const adapter = new FakeAdapter('wtype', true)
    const inserter = makeInserter({ clipboard, adapters: [adapter] })

    const result = await inserter.insert('Copy me', { automaticPaste: false })

    expect(result).toEqual({ outcome: 'copied', clipboardWritten: true })
    expect(clipboard.text).toBe('Copy me')
    expect(adapter.probeCalls).toBe(0)
    expect(adapter.pasteCalls).toBe(0)
  })

  it('falls back to copied with a Ctrl+V hint when no adapter is usable', async () => {
    const clipboard = new FakeClipboard()
    const adapter = new FakeAdapter('wtype', false)
    const inserter = makeInserter({ clipboard, adapters: [adapter] })

    const result = await inserter.insert('Keep this', { automaticPaste: true })

    expect(result.outcome).toBe('copied')
    expect(result.clipboardWritten).toBe(true)
    expect(result.warning).toContain('Press Ctrl+V')
    expect(clipboard.text).toBe('Keep this')
    expect(await inserter.probe()).toBe('none')
    expect(adapter.pasteCalls).toBe(0)
  })

  it('skips an adapter whose probe throws', async () => {
    const clipboard = new FakeClipboard()
    const broken = new FakeAdapter('wtype', true)
    broken.throwOnProbe = true
    const working = new FakeAdapter('xdotool', true)
    const inserter = makeInserter({ clipboard, adapters: [broken, working] })

    const result = await inserter.insert('Text', { automaticPaste: true })

    expect(result.outcome).toBe('pasted')
    expect(await inserter.getBackendId()).toBe('xdotool')
    expect(working.pasteCalls).toBe(1)
  })

  it('keeps the clipboard copy when the paste command fails', async () => {
    const clipboard = new FakeClipboard()
    const adapter = new FakeAdapter('wtype', true, { ok: false, reason: 'helper failed' })
    const inserter = makeInserter({ clipboard, adapters: [adapter] })

    const result = await inserter.insert('Still copied', { automaticPaste: true })

    expect(result.outcome).toBe('copied')
    expect(result.clipboardWritten).toBe(true)
    expect(result.warning).toContain('Automatic paste failed')
    expect(result.warning).toContain('Press Ctrl+V')
    expect(clipboard.text).toBe('Still copied')
  })

  it('tries the next usable adapter when the selected helper fails to paste', async () => {
    const clipboard = new FakeClipboard()
    const ydotool = new FakeAdapter('ydotool', true, { ok: false, reason: 'uinput failed' })
    const wtype = new FakeAdapter('wtype', true)
    const inserter = makeInserter({ clipboard, adapters: [ydotool, wtype] })

    const result = await inserter.insert('Fallback paste', { automaticPaste: true })

    expect(result).toEqual({ outcome: 'pasted', clipboardWritten: true })
    expect(ydotool.pasteCalls).toBe(1)
    expect(wtype.pasteCalls).toBe(1)
    expect(await inserter.getBackendId()).toBe('wtype')
  })

  it('keeps the clipboard copy when the paste adapter throws', async () => {
    const clipboard = new FakeClipboard()
    const adapter = new FakeAdapter('ydotool', true)
    adapter.throwOnPaste = true
    const inserter = makeInserter({ clipboard, adapters: [adapter] })

    const result = await inserter.insert('Safe text', { automaticPaste: true })

    expect(result.outcome).toBe('copied')
    expect(result.warning).toContain('Press Ctrl+V')
    expect(clipboard.text).toBe('Safe text')
  })

  it('writes the clipboard before running the pre-paste hook and pasting', async () => {
    const order: string[] = []
    const clipboard: ClipboardLike = {
      writeText: (text) => {
        order.push(`clipboard:${text}`)
      }
    }
    const adapter: PasteAdapter = {
      id: 'ydotool',
      probe: async () => true,
      paste: async () => {
        order.push('paste')
        return { ok: true }
      }
    }
    const inserter = makeInserter({
      clipboard,
      adapters: [adapter],
      beforePaste: () => {
        order.push('beforePaste')
      }
    })

    expect(await inserter.insert('Ordered text', { automaticPaste: true })).toEqual({
      outcome: 'pasted',
      clipboardWritten: true
    })
    expect(order).toEqual(['clipboard:Ordered text', 'beforePaste', 'paste'])
  })

  it('still pastes when the pre-paste hook throws', async () => {
    const clipboard = new FakeClipboard()
    const adapter = new FakeAdapter('ydotool', true)
    const inserter = makeInserter({
      clipboard,
      adapters: [adapter],
      beforePaste: () => {
        throw new Error('hide failed')
      }
    })

    expect(await inserter.insert('Text', { automaticPaste: true })).toEqual({
      outcome: 'pasted',
      clipboardWritten: true
    })
  })

  it('reports a clipboard failure without probing or pasting', async () => {
    const clipboard = new FakeClipboard()
    clipboard.failWrites = true
    const adapter = new FakeAdapter('wtype', true)
    const inserter = makeInserter({ clipboard, adapters: [adapter] })

    const result = await inserter.insert('Not copied', { automaticPaste: true })

    expect(result.clipboardWritten).toBe(false)
    expect(result.outcome).toBe('copied')
    expect(result.warning).toContain('Could not copy')
    expect(result.error?.code).toBe('CLIPBOARD_FAILED')
    expect(adapter.probeCalls).toBe(0)
    expect(adapter.pasteCalls).toBe(0)
  })

  it('handles an asynchronous clipboard rejection', async () => {
    const clipboard: ClipboardLike = {
      writeText: async () => {
        throw new Error('clipboard permission denied')
      }
    }
    const adapter = new FakeAdapter('wtype', true)
    const inserter = makeInserter({ clipboard, adapters: [adapter] })

    const result = await inserter.insert('Not copied', { automaticPaste: true })

    expect(result.clipboardWritten).toBe(false)
    expect(result.warning).toContain('Could not copy')
    expect(result.error?.code).toBe('CLIPBOARD_FAILED')
    expect(adapter.pasteCalls).toBe(0)
  })
})
