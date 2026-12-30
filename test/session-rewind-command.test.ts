import { readFile, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

type RewindResult = { sessionId: string; keptEventCount: number; removed: boolean }

type SessionCommandControllerConstructor = new (
  ctx: object,
  agents: object,
  defaultCwd: string
) => {
  rewind(request: { sessionId: string; atSeq: number }): Promise<RewindResult>
}

async function loadSessionCommandController(): Promise<SessionCommandControllerConstructor> {
  const modulePath = path.resolve('node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js')
  const source = await readFile(modulePath, 'utf8')
  const testModulePath = path.join(path.dirname(modulePath), `.session-command-controller-rewind-${randomUUID()}.mjs`)
  await writeFile(testModulePath, `${source}
export { SessionCommandController };
`)
  try {
    const module = await import(pathToFileURL(testModulePath).href)
    return module.SessionCommandController as SessionCommandControllerConstructor
  } finally {
    await rm(testModulePath, { force: true })
  }
}

// Two completed turns. seq: 0 turn/start, 1 user/message, 2 turn/end, 3 turn/start, 4 user/message, 5 turn/end.
function twoTurnEvents() {
  return [
    { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 1, time: 2, data: { content: [{ type: 'text', text: 'a' }] }, surfaceOp: 'append' },
    { type: 'turn/end', seq: 2, time: 3, data: { turn: 1 } },
    { type: 'turn/start', seq: 3, time: 4, data: { turn: 2 } },
    { type: 'user/message', seq: 4, time: 5, data: { content: [{ type: 'text', text: 'b' }] }, surfaceOp: 'append' },
    { type: 'turn/end', seq: 5, time: 6, data: { turn: 2 } }
  ]
}

function makeController(overrides: {
  events?: ReturnType<typeof twoTurnEvents>
  inheritedEventCount?: number
  isSeeded?: boolean
  liveAgent?: unknown
  liveSession?: unknown
  persistence?: unknown
}) {
  const events = overrides.events ?? twoTurnEvents()
  const handle = {
    truncateFrom: vi.fn(async () => {}),
    flush: vi.fn(async () => {}),
    close: vi.fn(async () => {})
  }
  const observation = {
    header: {
      id: 'session-rewind',
      origin: 'user',
      cwd: 'C:/workspace',
      isSeeded: overrides.isSeeded ?? false
    },
    inheritedEventCount: overrides.inheritedEventCount ?? 0,
    events,
    [Symbol.dispose]() {}
  }
  const disposeOwned = vi.fn(async () => true)
  const resolveAgent = vi.fn(async () => ({ id: 'session-rewind' }))
  const forgetSession = vi.fn(async () => {})
  const persistenceDelete = vi.fn(async () => true)
  const persistenceOpen = vi.fn(async () => handle)
  const emit = vi.fn()
  const persistence = overrides.persistence ?? {
    open: persistenceOpen,
    delete: persistenceDelete
  }
  const ctx = {
    sessionQuery: { observeSession: vi.fn(async () => observation) },
    agents: {
      get: () => ('liveAgent' in overrides ? overrides.liveAgent : undefined)
    },
    sessions: {
      get: () => ('liveSession' in overrides ? overrides.liveSession : undefined)
    },
    workspaceRegistry: { forgetSession },
    get: (name: string) => (name === 'sessionPersistence' ? persistence : undefined),
    effect: () => () => {},
    emit
  }
  const controller = new SessionCommandControllerConstructor(
    ctx,
    { disposeOwned, resolveAgent },
    process.cwd()
  )
  return {
    controller,
    handle,
    disposeOwned,
    resolveAgent,
    forgetSession,
    persistenceDelete,
    persistenceOpen,
    emit
  }
}

let SessionCommandControllerConstructor: SessionCommandControllerConstructor

describe('session rewind transaction', () => {
  it('truncates the cold log to the turn boundary just before the target user message', async () => {
    SessionCommandControllerConstructor = await loadSessionCommandController()
    const { controller, handle, disposeOwned, resolveAgent, persistenceOpen } = makeController({})
    const result = await controller.rewind({ sessionId: 'session-rewind', atSeq: 4 })
    expect(result).toEqual({ sessionId: 'session-rewind', keptEventCount: 3, removed: false })
    expect(disposeOwned).toHaveBeenCalledWith('session-rewind')
    expect(resolveAgent).toHaveBeenCalledWith('session-rewind')
    expect(persistenceOpen).toHaveBeenCalledWith('session-rewind', 'write')
    expect(handle.truncateFrom).toHaveBeenCalledWith(3)
    expect(handle.flush).toHaveBeenCalledTimes(1)
    expect(handle.close).toHaveBeenCalledTimes(1)
  })

  it('removes the session when rewinding before the first durable turn', async () => {
    SessionCommandControllerConstructor = await loadSessionCommandController()
    const { controller, forgetSession, persistenceDelete, emit, handle } = makeController({})
    const result = await controller.rewind({ sessionId: 'session-rewind', atSeq: 1 })
    expect(result).toEqual({ sessionId: 'session-rewind', keptEventCount: 0, removed: true })
    expect(forgetSession).toHaveBeenCalledWith('session-rewind')
    expect(persistenceDelete).toHaveBeenCalledWith('session-rewind')
    expect(emit).toHaveBeenCalledWith('api-session/removed', 'session-rewind')
    expect(handle.truncateFrom).not.toHaveBeenCalled()
  })

  it('rejects when the live Agent is still active after teardown', async () => {
    SessionCommandControllerConstructor = await loadSessionCommandController()
    const { controller } = makeController({ liveAgent: { id: 'session-rewind' } })
    await expect(controller.rewind({ sessionId: 'session-rewind', atSeq: 4 })).rejects.toThrow(/still active/)
  })

  it('rejects when the target event is not a rewindable user message', async () => {
    SessionCommandControllerConstructor = await loadSessionCommandController()
    const { controller, persistenceOpen } = makeController({})
    // seq 2 is a turn/end, not an append user message.
    await expect(controller.rewind({ sessionId: 'session-rewind', atSeq: 2 })).rejects.toThrow(/not a rewindable user message/)
    expect(persistenceOpen).not.toHaveBeenCalled()
  })

  it('rejects while a turn is still in progress', async () => {
    SessionCommandControllerConstructor = await loadSessionCommandController()
    const events = [
      ...twoTurnEvents(),
      { type: 'turn/start', seq: 6, time: 7, data: { turn: 3 } }
    ]
    const { controller, persistenceOpen, persistenceDelete } = makeController({ events })
    await expect(controller.rewind({ sessionId: 'session-rewind', atSeq: 4 })).rejects.toThrow(/in-progress turn/)
    expect(persistenceOpen).not.toHaveBeenCalled()
    expect(persistenceDelete).not.toHaveBeenCalled()
  })

  it('truncates a resumed session whose inherited event count sits above the cut', async () => {
    SessionCommandControllerConstructor = await loadSessionCommandController()
    // A resumed session records the resume point as its inherited event count even though
    // nothing was forked from it. That count must not be read as a fork-inherited prefix.
    const { controller, forgetSession, persistenceDelete, handle } = makeController({
      inheritedEventCount: 6
    })
    const result = await controller.rewind({ sessionId: 'session-rewind', atSeq: 4 })
    expect(result).toEqual({ sessionId: 'session-rewind', keptEventCount: 3, removed: false })
    expect(handle.truncateFrom).toHaveBeenCalledWith(3)
    expect(forgetSession).not.toHaveBeenCalled()
    expect(persistenceDelete).not.toHaveBeenCalled()
  })

  it('rejects a cut that lands inside the inherited prefix of a seeded session', async () => {
    SessionCommandControllerConstructor = await loadSessionCommandController()
    const { controller, persistenceDelete, persistenceOpen, handle } = makeController({
      inheritedEventCount: 2,
      isSeeded: true
    })
    // atSeq 1 (user message) maps to turn/start seq 0, inside the inherited prefix [0, 1].
    await expect(controller.rewind({ sessionId: 'session-rewind', atSeq: 1 })).rejects.toThrow(
      /fork-inherited prefix/
    )
    expect(persistenceDelete).not.toHaveBeenCalled()
    expect(persistenceOpen).not.toHaveBeenCalled()
    expect(handle.truncateFrom).not.toHaveBeenCalled()
  })
})
