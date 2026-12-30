import { readFile, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

type SessionCommandControllerConstructor = new (
  ctx: object,
  agents: object,
  defaultCwd: string
) => {
  delete(request: { sessionId: string }): Promise<{ deleted: true }>
}

async function loadSessionCommandController(): Promise<SessionCommandControllerConstructor> {
  const modulePath = path.resolve('node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js')
  const source = await readFile(modulePath, 'utf8')
  const testModulePath = path.join(path.dirname(modulePath), `.session-command-controller-test-${randomUUID()}.mjs`)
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

function createContext(
  sessionId: string,
  origin: 'user' | 'subagent'
): {
  ctx: object
  forgetSession: ReturnType<typeof vi.fn>
  removePersistedSession: ReturnType<typeof vi.fn>
  listSessions: ReturnType<typeof vi.fn>
} {
  const forgetSession = vi.fn(async () => undefined)
  const removePersistedSession = vi.fn(async () => true)
  const listSessions = vi.fn(async () => [{ header: { id: sessionId, origin } }])
  const ctx = {
    agents: { get: () => undefined },
    sessions: { get: () => undefined },
    workspaceRegistry: { forgetSession },
    sessionQuery: {
      readSession: vi.fn(async () => {
        throw new Error('SESSION_QUERY_CORRUPT_SESSION: trailing bytes after the last event')
      }),
      listSessions
    },
    get: (name: string) => name === 'sessionPersistence' ? { delete: removePersistedSession } : undefined,
    effect: () => () => {},
    emit: vi.fn()
  }
  return { ctx, forgetSession, removePersistedSession, listSessions }
}

describe('deleting a session with a damaged log', () => {
  it('falls back to the listed header and removes the stored session', async () => {
    const SessionCommandController = await loadSessionCommandController()
    const sessionId = 'session-damaged-log'
    const { ctx, forgetSession, removePersistedSession, listSessions } = createContext(sessionId, 'user')
    const controller = new SessionCommandController(ctx, {
      disposeOwned: vi.fn(async () => false)
    }, process.cwd())

    await expect(controller.delete({ sessionId })).resolves.toEqual({ deleted: true })
    expect(listSessions).toHaveBeenCalledTimes(1)
    expect(forgetSession).toHaveBeenCalledWith(sessionId)
    expect(removePersistedSession).toHaveBeenCalledWith(sessionId)
  })

  it('still refuses a damaged subagent session from the listed header', async () => {
    const SessionCommandController = await loadSessionCommandController()
    const sessionId = 'session-damaged-subagent'
    const { ctx, forgetSession, removePersistedSession } = createContext(sessionId, 'subagent')
    const controller = new SessionCommandController(ctx, {
      disposeOwned: vi.fn(async () => false)
    }, process.cwd())

    await expect(controller.delete({ sessionId })).rejects.toMatchObject({ code: 'session/agent-busy' })
    expect(forgetSession).not.toHaveBeenCalled()
    expect(removePersistedSession).not.toHaveBeenCalled()
  })
})
