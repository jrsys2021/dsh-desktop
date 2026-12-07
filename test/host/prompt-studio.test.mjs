import { beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const plugin = await import('../../packages/dsh-desktop-prompt-studio/index.js')

const BASE = {
  sections: [
    { name: 'harness:identity', order: -1000, text: 'base identity' },
    { name: 'tool:bash', order: 1000, text: '' }
  ],
  contexts: [{ name: 'working-directory', order: 100, text: 'C:\\work', required: true }],
  tools: [{ name: 'bash', description: 'Run a command', parameters: { type: 'object' } }]
}

function createHarness(assembly) {
  const routes = new Map()
  const listeners = []
  const agentCtx = {
    systemPrompt: { assemble: async () => assembly }
  }
  const ctx = {
    on(name, listener) {
      listeners.push({ name, listener })
    },
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        }
      }
    },
    agents: {
      list: () => [{ id: 'a1', ctx: agentCtx }]
    },
    agentPresets: {
      list: async () => [{ id: 'standard', name: 'Standard', order: 1 }],
      defaultId: 'standard'
    }
  }
  return { ctx, routes, listeners, agentCtx }
}

async function runAssembly(listeners, assembly) {
  const listener = listeners.find((entry) => entry.name === 'system-prompt/assemble').listener
  if (!listener) throw new Error('plugin registered no assembly listener')
  return listener(assembly, { agent: { id: 'a1' } }, async () => assembly)
}

let home
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'dsh-prompt-studio-'))
  process.env.DSH_HOME = home
})

describe('prompt studio host', () => {
  it('reports the assembled inventory and applies overrides', async () => {
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    const inventory = harness.routes.get('/api/desktop-prompt-studio/inventory')
    const rule = harness.routes.get('/api/desktop-prompt-studio/rule')
    expect(inventory).toBeDefined()
    expect(rule).toBeDefined()

    // The Host carrier reads `requestBody` to decide how it builds the Fetch
    // request; a GET route that omits it is dispatched as a streaming request
    // with a body, which the Fetch constructor rejects with a 400.
    expect(inventory.methods).toEqual(['GET'])
    expect(inventory.requestBody).toBe('buffered')
    expect(rule.methods).toEqual(['POST'])
    expect(rule.requestBody).toBe('buffered')

    await runAssembly(harness.listeners, BASE)
    const listed = await (await inventory.fetch()).json()
    expect(listed.ready).toBe(true)
    expect(listed.source).toBe('live')
    expect(listed.sections.map((section) => section.name)).toEqual(['harness:identity', 'tool:bash'])
    expect(listed.sections[0].kind).toBe('identity')
    expect(listed.tools[0].overridden).toBe(false)

    const saved = await (await rule.fetch(new Request(`http://x${rule.path}`, {
      method: 'POST',
      body: JSON.stringify({ target: 'section', name: 'harness:identity', rule: { text: 'overridden identity' } })
    }))).json()
    expect(saved).toEqual({ saved: true, overridden: true, enabled: true })

    const assembly = await runAssembly(harness.listeners, BASE)
    expect(assembly.sections[0].text).toBe('overridden identity')
    // The page must show the text in effect so editing it again does not
    // silently fall back to the built-in version.
    const overriddenList = await (await inventory.fetch()).json()
    expect(overriddenList.sections[0]).toMatchObject({ text: 'overridden identity', overridden: true, enabled: true })
    const stored = JSON.parse(await readFile(join(home, '.desktop-prompt-studio.json'), 'utf8'))
    expect(stored.sections['harness:identity']).toEqual({ text: 'overridden identity' })

    await (await rule.fetch(new Request(`http://x${rule.path}`, {
      method: 'POST',
      body: JSON.stringify({ target: 'tool', name: 'bash', rule: { text: 'Run a command, and never the dangerous kind.' } })
    }))).json()
    const toolAssembly = await runAssembly(harness.listeners, BASE)
    expect(toolAssembly.tools[0].description).toBe('Run a command, and never the dangerous kind.')

    await (await rule.fetch(new Request(`http://x${rule.path}`, {
      method: 'POST',
      body: JSON.stringify({ target: 'section', name: 'harness:identity', rule: null })
    }))).json()
    const restored = await runAssembly(harness.listeners, BASE)
    expect(restored.sections[0].text).toBe('base identity')
  })

  it('switches a section, context or tool off and back on', async () => {
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    const rule = harness.routes.get('/api/desktop-prompt-studio/rule')
    const inventory = harness.routes.get('/api/desktop-prompt-studio/inventory')
    const post = (body) => rule.fetch(new Request(`http://x${rule.path}`, { method: 'POST', body: JSON.stringify(body) }))
    await runAssembly(harness.listeners, BASE)

    expect(await (await post({ target: 'section', name: 'harness:identity', enabled: false })).json())
      .toEqual({ saved: true, overridden: false, enabled: false })
    const dropped = await runAssembly(harness.listeners, BASE)
    expect(dropped.sections.map((section) => section.name)).toEqual(['tool:bash'])
    // Disabling without text still persists so the choice survives a restart.
    const stored = JSON.parse(await readFile(join(home, '.desktop-prompt-studio.json'), 'utf8'))
    expect(stored.sections['harness:identity']).toEqual({ enabled: false })

    // The inventory still lists a switched-off entry so the page can turn it
    // back on; it reports the flag rather than hiding the row.
    const listed = await (await inventory.fetch()).json()
    expect(listed.sections.find((section) => section.name === 'harness:identity')).toMatchObject({
      enabled: false,
      text: 'base identity'
    })

    await post({ target: 'section', name: 'harness:identity', enabled: true })
    const back = await runAssembly(harness.listeners, BASE)
    expect(back.sections.map((section) => section.name)).toEqual(['harness:identity', 'tool:bash'])

    await post({ target: 'context', name: 'working-directory', rule: { text: 'C:\\other' } })
    await post({ target: 'context', name: 'working-directory', enabled: false })
    const contextOff = await runAssembly(harness.listeners, BASE)
    expect(contextOff.contexts).toEqual([])

    await post({ target: 'tool', name: 'bash', rule: { text: 'custom description' } })
    await post({ target: 'tool', name: 'bash', enabled: false })
    const toolOff = await runAssembly(harness.listeners, BASE)
    expect(toolOff.tools[0].description).toBe('Run a command')
    const toolListed = await (await inventory.fetch()).json()
    expect(toolListed.tools[0]).toMatchObject({ overridden: true, enabled: false })
  })

  it('answers with an error payload instead of failing the request', async () => {
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    const inventory = harness.routes.get('/api/desktop-prompt-studio/inventory')
    await runAssembly(harness.listeners, BASE)
    harness.agentCtx.systemPrompt.assemble = async () => {
      throw new Error('assembly exploded')
    }
    const response = await inventory.fetch()
    expect(response.status).toBe(200)
    const body = await response.json()
    // A failed live assembly falls back to the last captured one, and the
    // failure reason still reaches the page instead of a 500.
    expect(body.source).toBe('captured')
    expect(body.error).toBe('assembly exploded')
    expect(body.sections.length).toBeGreaterThan(0)
  })

  it('rejects malformed rules and unknown targets', async () => {
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    const rule = harness.routes.get('/api/desktop-prompt-studio/rule')
    const badTarget = await rule.fetch(new Request(`http://x${rule.path}`, {
      method: 'POST',
      body: JSON.stringify({ target: 'nope', name: 'bash', rule: { text: 'x' } })
    }))
    expect(badTarget.status).toBe(400)
    const mixedRule = await rule.fetch(new Request(`http://x${rule.path}`, {
      method: 'POST',
      body: JSON.stringify({ target: 'tool', name: 'bash', rule: { text: 'x', prepend: 'y' } })
    }))
    expect(mixedRule.status).toBe(400)
    expect(await rm(home, { recursive: true, force: true })).toBeUndefined()
  })
})
