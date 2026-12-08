import { readFile } from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'
import * as zod from 'zod'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { TypertCodec } from '@deepseek-ai/dsh-typert-protocol'
import { Context } from '@deepseek-ai/cordis'
import * as gateway from '../node_modules/@deepseek-ai/dsh-api-gateway/lib/types/client/index.js'
import * as registry from '../node_modules/@deepseek-ai/dsh-typert-registry/lib/types/client/index.js'
import sessionRemote from '@deepseek-ai/dsh-api-session-controller/remote'
import { describe, expect, it, vi } from 'vitest'

// Load the browser assembly itself: its inlined descriptors can drift from
// session-controller/remote even when the Host and TypeScript declarations agree.
async function browserRemotes() {
  const source = await readFile(path.resolve('node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'), 'utf8')
  let plugin!: { apply(ctx: unknown): Promise<() => Promise<void>> }
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(definition: { factory(require: unknown): typeof plugin }) {
      plugin = definition.factory((id: string) => {
        if (id === 'zod') return zod
        throw new Error(`Unexpected dependency: ${id}`)
      })
    } } }
  })
  return plugin
}

function accepts(codec: TypertCodec, value: unknown) {
  if (codec.mode !== 'strict') throw new Error('Expected strict Remote codec')
  try { codec.create().parse(value); return true } catch { return false }
}

describe('browser session rewind Remote', () => {
  it('registers the rewind contract and sends the request through the real gateway', async () => {
    const ctx = new Context()
    const call = vi.fn().mockResolvedValue({ ok: true, value: { sessionId: 'rewind-regression-session', keptEventCount: 3, removed: false } })
    ctx.provide('connection', {
      rpc: { call, open: vi.fn() },
      start: () => ({ stop() {} }),
      registerGenerationSource: () => () => {},
      generation: { getSnapshot: () => undefined }
    })
    const registryFiber = await ctx.plugin(registry)
    const gatewayFiber = await ctx.plugin(gateway)
    const plugin = await browserRemotes()
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await plugin.apply(ctx)
      expect(typeof ctx.remote.session.rewind).toBe('function')
      const request = { sessionId: SessionId('rewind-regression-session'), atSeq: 4 }
      await expect(ctx.remote.session.rewind(request)).resolves.toEqual({ ok: true, value: { sessionId: 'rewind-regression-session', keptEventCount: 3, removed: false } })
      expect(call).toHaveBeenCalledWith('/api', 'session/rewind', { args: { request } }, expect.any(AbortSignal))
      call.mockResolvedValueOnce({ ok: false, error: { code: 'SESSION_BUSY', message: 'Session is running' } })
      await expect(ctx.remote.session.rewind(request)).resolves.toMatchObject({ ok: false, error: { code: 'SESSION_BUSY' } })
    } finally {
      await dispose?.()
      await gatewayFiber.dispose()
      await registryFiber.dispose()
    }
  })

  it('keeps browser rewind codecs aligned with the standalone Remote contribution', async () => {
    const contributions: Array<typeof sessionRemote> = []
    await (await browserRemotes()).apply({ remote: { $mount: async (value: typeof sessionRemote) => {
      contributions.push(value)
      return async () => {}
    } } })
    const browser = contributions.flatMap(value => value.descriptors).find(value => value.namespace === 'session' && value.method === 'rewind')
    const standalone = sessionRemote.descriptors.find(value => value.namespace === 'session' && value.method === 'rewind')!
    expect(browser).toBeDefined()
    expect(standalone).toBeDefined()
    expect(browser!.id).toBe(standalone.id)
    for (const value of [{ sessionId: 'one', atSeq: 1 }, {}, { sessionId: 12, atSeq: 1 }, { sessionId: 'one' }, { sessionId: 'one', atSeq: '1' }]) {
      expect(accepts(browser!.parameters[0]!.codec, value)).toBe(accepts(standalone.parameters[0]!.codec, value))
    }
    for (const value of [{ sessionId: 's', keptEventCount: 0, removed: false }, {}, { keptEventCount: 3, removed: true }, { sessionId: 's', keptEventCount: 3, removed: 'no' }]) {
      expect(accepts(browser!.result, value)).toBe(accepts(standalone.result, value))
    }
  })
})
