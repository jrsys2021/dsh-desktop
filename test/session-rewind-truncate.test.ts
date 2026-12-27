import { appendFile, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import '@deepseek-ai/dsh-session-persistence'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

type SessionIdValue = ReturnType<typeof SessionId>

// One complete turn is a turn/start + turn/end pair; a rewind boundary always
// lands at such a boundary (just before a turn/start), so the kept prefix is
// always a valid session lifecycle.
const turnPair = (turn: number, seq: number) => [
  { type: 'turn/start' as const, seq: SessionSeq(seq), time: seq + 1, data: { turn } },
  { type: 'turn/end' as const, seq: SessionSeq(seq + 1), time: seq + 2, data: { turn, reason: { kind: 'completed' as const } } }
]

describe('destructive rewind truncation (truncateFrom)', () => {
  let root: string
  let ctx: Context
  let fiber: Awaited<ReturnType<Context['plugin']>>

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'dsh-desktop-rewind-'))
    ctx = new Context()
    await ctx.plugin(SessionStore)
    fiber = await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  })

  afterEach(async () => {
    await fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })

  const persistence = () => ctx.sessionPersistence

  // Seed `turns` complete turns, i.e. 2*turns events (seqs 0..2*turns-1).
  const seedTurns = async (id: SessionIdValue, turns: number): Promise<void> => {
    const handle = await persistence().create({ version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false })
    try {
      for (let t = 0; t < turns; t++) await handle.append(turnPair(t + 1, t * 2))
      await handle.flush()
    } finally {
      await handle.close()
    }
  }

  const readSeqs = async (id: SessionIdValue): Promise<number[]> => {
    const handle = await persistence().open(id, 'read')
    try {
      const { events } = await handle.read()
      return events.map((e) => e.seq as number)
    } finally {
      await handle.close()
    }
  }

  it('drops the committed tail and keeps a contiguous prefix', async () => {
    const id = SessionId('rewind-middle')
    await seedTurns(id, 4) // seqs 0..7

    const handle = await persistence().open(id, 'write')
    try {
      await handle.truncateFrom(4) // keep turns 1-2 (seqs 0..3)
      const { events } = await handle.read()
      expect(events.map((e) => e.seq as number)).toEqual([0, 1, 2, 3])
    } finally {
      await handle.close()
    }

    // Survives reopen: the discarded tail is gone on disk, not just in memory.
    expect(await readSeqs(id)).toEqual([0, 1, 2, 3])
  })

  it('treats a seq at the current end as a no-op', async () => {
    const id = SessionId('rewind-noop')
    await seedTurns(id, 3) // seqs 0..5
    const handle = await persistence().open(id, 'write')
    try {
      await handle.truncateFrom(6)
      const { events } = await handle.read()
      expect(events.map((e) => e.seq as number)).toEqual([0, 1, 2, 3, 4, 5])
    } finally {
      await handle.close()
    }
  })

  it('can truncate to an empty log (keep nothing)', async () => {
    const id = SessionId('rewind-empty')
    await seedTurns(id, 3)
    const handle = await persistence().open(id, 'write')
    try {
      await handle.truncateFrom(0)
      const { events } = await handle.read()
      expect(events).toEqual([])
    } finally {
      await handle.close()
    }
    expect(await readSeqs(id)).toEqual([])
    // The session still exists and is listable after an empty truncation.
    expect((await persistence().list()).map((s) => s.header.id)).toContain(id)
  })

  it('can append fresh events after a truncation', async () => {
    const id = SessionId('rewind-reappend')
    await seedTurns(id, 4) // seqs 0..7
    const handle = await persistence().open(id, 'write')
    try {
      await handle.truncateFrom(4) // keep turns 1-2
      await handle.append(turnPair(3, 4)) // new turn 3 at seqs 4..5
      await handle.flush()
      const { events } = await handle.read()
      expect(events.map((e) => e.seq as number)).toEqual([0, 1, 2, 3, 4, 5])
      expect(events.map((e) => (e.data as { turn: number }).turn)).toEqual([1, 1, 2, 2, 3, 3])
    } finally {
      await handle.close()
    }
    expect(await readSeqs(id)).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('rejects truncation on a read handle', async () => {
    const id = SessionId('rewind-readonly')
    await seedTurns(id, 2)
    const handle = await persistence().open(id, 'read')
    try {
      await expect(
        (handle as unknown as { truncateFrom(seq: number): Promise<void> }).truncateFrom(2)
      ).rejects.toThrow()
    } finally {
      await handle.close()
    }
    // The log is untouched after a refused read-handle truncation.
    expect(await readSeqs(id)).toEqual([0, 1, 2, 3])
  })

  it('rejects a seq beyond the current log length or a bad seq', async () => {
    const id = SessionId('rewind-oob')
    await seedTurns(id, 2) // seqs 0..3
    const handle = await persistence().open(id, 'write')
    try {
      await expect(handle.truncateFrom(5)).rejects.toThrow(RangeError)
      await expect(handle.truncateFrom(-1)).rejects.toThrow(TypeError)
      await expect(handle.truncateFrom(1.5)).rejects.toThrow(TypeError)
      // The log is untouched after rejected truncations.
      const { events } = await handle.read()
      expect(events.map((e) => e.seq as number)).toEqual([0, 1, 2, 3])
    } finally {
      await handle.close()
    }
  })

  it('leaves no staging temp file behind after an atomic rewrite', async () => {
    const id = SessionId('rewind-no-tmp')
    await seedTurns(id, 3)
    const handle = await persistence().open(id, 'write')
    try {
      await handle.truncateFrom(2)
    } finally {
      await handle.close()
    }
    // Exactly one generation file remains; no .tmp staging artifact survives.
    const dir = path.join(root, '_no-cwd', id)
    const entries = await readdir(dir)
    expect(entries.filter((n) => n.endsWith('.tmp'))).toEqual([])
    expect(entries.filter((n) => n.endsWith('.jsonl'))).toEqual(['session.v4.jsonl'])
  })

  it('bumps the persistence revision so revision-keyed caches re-index', async () => {
    const id = SessionId('rewind-revision')
    await seedTurns(id, 3)
    const revOf = async () => (await persistence().list()).find((s) => s.header.id === id)?.revision
    const before = await revOf()
    const handle = await persistence().open(id, 'write')
    try {
      await handle.truncateFrom(2) // keep the first turn only
    } finally {
      await handle.close()
    }
    const after = await revOf()
    expect(before).toBeDefined()
    expect(after).toBeDefined()
    // A different stat identity (size/mtime/ctime/inode) after the rewrite makes
    // the revision token change, so query/index caches keyed by revision reload.
    expect(after).not.toBe(before)
    expect(await readSeqs(id)).toEqual([0, 1])
  })

  it('discards a pre-existing torn physical tail when rewriting', async () => {
    const id = SessionId('rewind-torn')
    await seedTurns(id, 3) // seqs 0..5
    // Simulate a crash mid-append: a trailing line with no newline terminator.
    const logFile = path.join(root, '_no-cwd', id, 'session.v4.jsonl')
    await appendFile(logFile, '{"type":"turn/start","seq":6,"time":99,"data":{"turn":4}}')

    // Opening for write recovers the committed prefix (seqs 0..5) and arms the
    // torn-tail repair; truncateFrom then rewrites cleanly to the kept prefix.
    const handle = await persistence().open(id, 'write')
    try {
      await handle.truncateFrom(4) // keep turns 1-2
      const { events } = await handle.read()
      expect(events.map((e) => e.seq as number)).toEqual([0, 1, 2, 3])
    } finally {
      await handle.close()
    }
    expect(await readSeqs(id)).toEqual([0, 1, 2, 3])
  })
})
