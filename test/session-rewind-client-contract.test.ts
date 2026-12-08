import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Source contract for the Session rewind client path. The bundles below are shipped minified
// runtime artifacts (patched by patch-package); the behaviour they encode is otherwise only
// reachable through a full Electron UI run, so these assertions pin the three properties the
// on-machine regression exposed: no silent error swallowing, projection reload after a
// truncation, and a fresh conversation after a removed Session.
async function readBundle(packageName: string): Promise<string> {
  return readFile(path.resolve('node_modules/@deepseek-ai', packageName, 'lib/client.js'), 'utf8')
}

describe('session rewind client contract', () => {
  it('reloads the truncated session projection instead of only refreshing the list', async () => {
    const source = await readBundle('dsh-api-session-controller')
    const manager = source.slice(source.indexOf('async rewind(opts)'), source.indexOf('async fork(', source.indexOf('async rewind(opts)')))
    expect(manager).toContain('this.projectionStores.get(opts.sessionId)')
    expect(manager).toContain('store?.clear()')
    expect(manager).toContain('await session.resync()')
    expect(manager).toContain('this.refreshProjections(opts.sessionId)')
    // A removed Session leaves the projection path through the ordinary list mutation.
    expect(manager).toContain('this.recordMutation({kind:`remove`,sessionId:opts.sessionId})')
  })

  it('surfaces whether the rewind removed the session', async () => {
    const source = await readBundle('dsh-api-session-controller')
    expect(source).toContain('return result.value.removed===true')
    expect(source).toContain('async rewind(sessionId,atSeq)')
  })

  it('keeps rewind failures visible and opens a fresh conversation after a removal', async () => {
    const source = await readBundle('dsh-client-ui-chat')
    const applyIndex = source.indexOf('rewindAt:seq=>')
    expect(applyIndex).toBeGreaterThan(-1)
    const apply = source.slice(applyIndex, applyIndex + 400)
    expect(apply).toContain('ctx.sessions.rewind(sessionId,seq)')
    expect(apply).toContain('ctx.uiWorkspace.startSession(workspaceId)')
    // The UI owns the failure dialog, so the call must not swallow its rejection.
    expect(apply.slice(0, apply.indexOf('forkAt:'))).not.toContain('.catch(()=>{})')
    expect(source).toContain('rewind.failed.title')
    expect(source).toContain('rewind.failed.busy')
    expect(source).toContain('rewind.failed.unavailable')
  })
})
