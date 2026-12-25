import { beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const plugin = await import('../../packages/dsh-desktop-prompt-studio/index.js')

const INSPECT = Symbol.for('dsh-desktop-prompt-studio.inspect')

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
  const calls = []
  const contexts = new Map()
  const definitions = new Map()
  let current = assembly
  const agent = {
    id: 'a1',
    ctx: {
      systemPrompt: {
        // The Agent scope: a provider registered here shadows the preset's
        // definition, which is how an override survives `refreshContext()`.
        context(definition) {
          contexts.set(definition.name, definition)
          return () => contexts.delete(definition.name)
        },
        // A `complete` section is copied out before the waterfall and restored
        // afterwards, so its shadow has to be a definition, not a rewritten
        // assembly entry.
        section(definition) {
          definitions.set(definition.name, definition)
          return () => definitions.delete(definition.name)
        },
        layers: {
          // What the preset registered globally; the plugin's shadow lives in
          // `contexts`/`definitions` and wins the merge, as the real registry does.
          global: {
            sections: definitions,
            contexts: new Map([
              ['working-directory', { name: 'working-directory', order: 100, text: 'C:\\work', required: true }]
            ])
          },
          scoped: new Map(),
          merge(_scope, pick) {
            return pick({ sections: definitions, contexts })
          }
        },
        // Reproduce the upstream waterfall: a listener sees the assembly the
        // preset registered and may rewrite it before the loop renders a prompt.
        async assemble(context = {}) {
          calls.push(context)
          let result = current
          for (const entry of listeners) {
            if (entry.name !== 'system-prompt/assemble') continue
            result = await entry.listener(result, context, async () => result)
          }
          return result
        }
      }
    }
  }
  const ctx = {
    on(name, listener, options) {
      listeners.push({ name, listener, options })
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
      list: () => [agent]
    },
    workingDirectory: {
      get: (session) => session?.header?.cwd
    },
    agentPresets: {
      list: async () => [{ id: 'standard', name: 'Standard', order: 1 }],
      defaultId: 'standard'
    }
  }
  return {
    ctx,
    routes,
    listeners,
    agent,
    contexts,
    definitions,
    calls,
    // `systemPrompt.refreshContext()` resolves every context through the
    // provider registry again; this mirrors that second pass.
    resolveContexts(assembly, context = {}) {
      return (assembly.contexts ?? [])
        .map((entry) => {
          const provider = contexts.get(entry.name)
          if (provider === undefined) return entry
          const text = typeof provider.text === 'function' ? provider.text(context) : provider.text
          return { ...entry, text }
        })
        .filter((entry) => entry.text.length > 0)
    },
    failAssembly(error) {
      agent.ctx.systemPrompt.assemble = async () => {
        throw error
      }
    }
  }
}

async function runAssembly(harness, assembly) {
  const listener = harness.listeners.find((entry) => entry.name === 'system-prompt/assemble')?.listener
  if (!listener) throw new Error('plugin registered no assembly listener')
  return listener(assembly, { agent: { id: harness.agent.id } }, async () => assembly)
}

async function runPreStep(harness, decision, payload = { agent: harness.agent }) {
  const listener = harness.listeners.find((entry) => entry.name === 'agent/pre-step')?.listener
  if (!listener) throw new Error('plugin registered no pre-step listener')
  return listener(payload, async () => decision)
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

    await runAssembly(harness, BASE)
    const listed = await (await inventory.fetch()).json()
    expect(listed.ready).toBe(true)
    expect(listed.source).toBe('live')
    expect(listed.sections.map((section) => section.name)).toEqual(['harness:identity', 'tool:bash'])
    expect(listed.sections[0].kind).toBe('identity')
    expect(listed.tools[0].overridden).toBe(false)
    // The inventory must read the same scope the loop assembles with, and must
    // ask for the rules to be left out so it can list switched-off entries.
    const context = harness.calls.at(-1)
    expect(context.agent).toBe(harness.agent)
    expect(context.scope).toBe(harness.agent)
    expect(context[INSPECT]).toBe(true)

    const saved = await (await rule.fetch(new Request(`http://x${rule.path}`, {
      method: 'POST',
      body: JSON.stringify({ target: 'section', name: 'harness:identity', rule: { text: 'overridden identity' } })
    }))).json()
    expect(saved).toEqual({ saved: true, overridden: true, enabled: true })

    const assembly = await runAssembly(harness, BASE)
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
    const toolAssembly = await runAssembly(harness, BASE)
    expect(toolAssembly.tools[0].description).toBe('Run a command, and never the dangerous kind.')

    await (await rule.fetch(new Request(`http://x${rule.path}`, {
      method: 'POST',
      body: JSON.stringify({ target: 'section', name: 'harness:identity', rule: null })
    }))).json()
    const restored = await runAssembly(harness, BASE)
    expect(restored.sections[0].text).toBe('base identity')
  })

  it('renders the complete prompt from effective rules and latest injection order', async () => {
    const assembly = {
      sections: [
        { name: 'harness:identity', order: -1000, text: 'identity for {{model}}' },
        { name: 'tool:bash', order: 1000, text: '' }
      ],
      contexts: [
        { name: 'working-directory', order: 100, text: '{{cwd}}', required: true },
        { name: 'time-context', order: 200, text: '2026-12-25' }
      ],
      tools: [{ name: 'bash', description: 'Run a command', parameters: { type: 'object' } }],
      variables: { model: 'deepseek', cwd: 'C:\\work' }
    }
    const harness = createHarness(assembly)
    plugin.apply(harness.ctx, {})
    const rule = harness.routes.get('/api/desktop-prompt-studio/rule')
    const inventory = harness.routes.get('/api/desktop-prompt-studio/inventory')
    const post = (body) => rule.fetch(new Request(`http://x${rule.path}`, { method: 'POST', body: JSON.stringify(body) }))
    await runAssembly(harness, assembly)

    const userMessage = { id: 'm-user', role: 'user', content: [{ type: 'text', text: 'fix it' }], source: { kind: 'user' } }
    const catalog = {
      id: 'm-catalog',
      role: 'user',
      content: [{ type: 'text', text: '<system-reminder>catalog</system-reminder>' }],
      source: { kind: 'skill-catalog', form: 'catalog', entries: [] }
    }
    const goal = {
      id: 'm-goal',
      role: 'user',
      content: [{ type: 'text', text: '<goal>ship it</goal>' }],
      source: { kind: 'goal' }
    }
    // The inventory sorts messages by name (`goal` before `skill-catalog`);
    // the preview must retain the order the step actually hands to the loop.
    await runPreStep(harness, { kind: 'enter', messages: [userMessage, catalog, goal] })

    const listed = await (await inventory.fetch()).json()
    expect(listed.preview.system).toBe('identity for deepseek')
    expect(listed.preview.tools).toEqual([{ name: 'bash', description: 'Run a command', parameters: { type: 'object' } }])
    expect(listed.preview.context).toBe(
      'Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\nC:\\work\n\n2026-12-25'
    )
    expect(listed.preview.messages.map((message) => message.name)).toEqual(['skill-catalog', 'goal'])

    await post({ target: 'section', name: 'harness:identity', rule: { text: 'edited {{model}}' } })
    await post({ target: 'context', name: 'working-directory', enabled: false })
    await post({ target: 'tool', name: 'bash', rule: { text: 'custom description' } })
    await post({ target: 'tool', name: 'bash', enabled: false })
    await post({ target: 'message', name: 'skill-catalog', rule: { text: '<system-reminder>edited</system-reminder>' } })
    await post({ target: 'message', name: 'goal', enabled: false })

    const overridden = await (await inventory.fetch()).json()
    expect(overridden.preview.system).toBe('edited deepseek')
    expect(overridden.preview.context).toBe(
      'Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\n2026-12-25'
    )
    // Disabling a tool description falls back to the preset text; the tool itself stays in the request.
    expect(overridden.preview.tools[0].description).toBe('Run a command')
    expect(overridden.preview.messages).toEqual([{
      name: 'skill-catalog',
      kind: 'skill-catalog',
      text: '<system-reminder>edited</system-reminder>'
    }])
  })

  it('switches a section, context or tool off and back on', async () => {
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    const rule = harness.routes.get('/api/desktop-prompt-studio/rule')
    const inventory = harness.routes.get('/api/desktop-prompt-studio/inventory')
    const post = (body) => rule.fetch(new Request(`http://x${rule.path}`, { method: 'POST', body: JSON.stringify(body) }))
    await runAssembly(harness, BASE)

    expect(await (await post({ target: 'section', name: 'harness:identity', enabled: false })).json())
      .toEqual({ saved: true, overridden: false, enabled: false })
    const dropped = await runAssembly(harness, BASE)
    expect(dropped.sections.map((section) => section.name)).toEqual(['tool:bash'])
    // Disabling without text still persists so the choice survives a restart.
    const stored = JSON.parse(await readFile(join(home, '.desktop-prompt-studio.json'), 'utf8'))
    expect(stored.sections['harness:identity']).toEqual({ enabled: false })

    // The model path drops the section, but the inventory keeps listing it so
    // the page can turn it back on: it reports the flag instead of hiding the row.
    const listed = await (await inventory.fetch()).json()
    expect(listed.source).toBe('live')
    expect(listed.sections.find((section) => section.name === 'harness:identity')).toMatchObject({
      enabled: false,
      text: 'base identity'
    })

    await post({ target: 'section', name: 'harness:identity', enabled: true })
    const back = await runAssembly(harness, BASE)
    expect(back.sections.map((section) => section.name)).toEqual(['harness:identity', 'tool:bash'])

    await post({ target: 'context', name: 'working-directory', rule: { text: 'C:\\other' } })
    // The override has to be registered on the Agent scope: the loop resolves
    // contexts again after the pre-step and would drop an assembly-only edit.
    await runPreStep(harness, { kind: 'enter', messages: [] })
    expect(harness.resolveContexts(BASE)).toMatchObject([{ name: 'working-directory', text: 'C:\\other' }])
    await post({ target: 'context', name: 'working-directory', enabled: false })
    expect(harness.resolveContexts(BASE)).toEqual([])
    const contextListed = await (await inventory.fetch()).json()
    expect(contextListed.contexts[0]).toMatchObject({ enabled: false, text: 'C:\\other' })

    await post({ target: 'tool', name: 'bash', rule: { text: 'custom description' } })
    await post({ target: 'tool', name: 'bash', enabled: false })
    const toolOff = await runAssembly(harness, BASE)
    expect(toolOff.tools[0].description).toBe('Run a command')
    const toolListed = await (await inventory.fetch()).json()
    expect(toolListed.tools[0]).toMatchObject({ overridden: true, enabled: false })
  })

  it('asks for a new request series after a save so the model reads the edit', async () => {
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    const rule = harness.routes.get('/api/desktop-prompt-studio/rule')
    const post = (body) => rule.fetch(new Request(`http://x${rule.path}`, { method: 'POST', body: JSON.stringify(body) }))
    const decision = { kind: 'enter', messages: [] }

    // The route keeps prompts in history, so an unchanged step must not restart
    // the series; the first step of an Agent baselines node 0 once.
    expect(await runPreStep(harness, decision)).toEqual({ ...decision, startsRequestSeries: true })
    expect(await runPreStep(harness, decision)).toBe(decision)
    expect(await runPreStep(harness, { kind: 'reject' })).toEqual({ kind: 'reject' })
    expect(await runPreStep(harness, decision, {})).toBe(decision)

    await post({ target: 'section', name: 'harness:identity', rule: { text: 'overridden identity' } })
    expect(await runPreStep(harness, decision)).toEqual({ ...decision, startsRequestSeries: true })
    expect(await runPreStep(harness, decision)).toBe(decision)

    await post({ target: 'section', name: 'harness:identity', enabled: false })
    expect(await runPreStep(harness, decision)).toEqual({ ...decision, startsRequestSeries: true })
  })

  it('edits and disables injected messages such as the skill catalog', async () => {
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    const rule = harness.routes.get('/api/desktop-prompt-studio/rule')
    const inventory = harness.routes.get('/api/desktop-prompt-studio/inventory')
    const post = (body) => rule.fetch(new Request(`http://x${rule.path}`, { method: 'POST', body: JSON.stringify(body) }))
    await runAssembly(harness, BASE)

    const catalog = {
      id: 'm-catalog',
      role: 'user',
      content: [{ type: 'text', text: '<system-reminder>catalog</system-reminder>' }],
      source: { kind: 'skill-catalog', form: 'catalog', entries: [] }
    }
    const userMessage = {
      id: 'm-user',
      role: 'user',
      content: [{ type: 'text', text: 'fix the build' }],
      source: { kind: 'user' }
    }
    const enter = () => ({ kind: 'enter', messages: [userMessage, catalog] })

    // The first step remembers what the producer sent, before any rule applies.
    const first = await runPreStep(harness, enter())
    expect(first.messages.map((message) => message.id)).toEqual(['m-user', 'm-catalog'])
    const listed = await (await inventory.fetch()).json()
    expect(listed.messages).toEqual([{ name: 'skill-catalog', kind: 'skill-catalog', text: '<system-reminder>catalog</system-reminder>', overridden: false, enabled: true }])

    const saved = await (await post({ target: 'message', name: 'skill-catalog', rule: { text: '<system-reminder>edited</system-reminder>' } })).json()
    expect(saved).toEqual({ saved: true, overridden: true, enabled: true })
    const edited = await runPreStep(harness, enter())
    expect(edited.messages[1].content[0].text).toBe('<system-reminder>edited</system-reminder>')
    expect(edited.messages[0]).toBe(userMessage)
    expect((await (await inventory.fetch()).json()).messages[0]).toMatchObject({
      text: '<system-reminder>edited</system-reminder>',
      overridden: true
    })

    // Disabling drops the message from the step but keeps it in the inventory,
    // and keeps the original text so the row survives a restart.
    await post({ target: 'message', name: 'skill-catalog', enabled: false })
    const disabled = await runPreStep(harness, enter())
    expect(disabled.messages.map((message) => message.id)).toEqual(['m-user'])
    const afterDisable = await (await inventory.fetch()).json()
    expect(afterDisable.messages[0]).toMatchObject({
      name: 'skill-catalog',
      text: '<system-reminder>edited</system-reminder>',
      enabled: false
    })

    // A restart starts from the saved file alone: the row is still there.
    const restarted = createHarness(BASE)
    plugin.apply(restarted.ctx, {})
    const restartInventory = await (await restarted.routes.get('/api/desktop-prompt-studio/inventory').fetch()).json()
    expect(restartInventory.messages.map((message) => [message.name, message.enabled])).toEqual([['skill-catalog', false]])

    await post({ target: 'message', name: 'skill-catalog', enabled: true })
    await post({ target: 'message', name: 'skill-catalog', rule: null })
    const restored = await runPreStep(harness, enter())
    expect(restored.messages[1].content[0].text).toBe('<system-reminder>catalog</system-reminder>')

    // Human messages and the loop-owned runtime context stay untouched even if
    // a rule happens to share their name.
    await post({ target: 'message', name: 'user', enabled: false })
    const untouched = await runPreStep(harness, enter())
    expect(untouched.messages.map((message) => message.id)).toEqual(['m-user', 'm-catalog'])
  })

  it('keys skill invocations by skill name', async () => {
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    const rule = harness.routes.get('/api/desktop-prompt-studio/rule')
    const inventory = harness.routes.get('/api/desktop-prompt-studio/inventory')
    await runAssembly(harness, BASE)
    const invocation = {
      id: 'm-skill',
      role: 'user',
      content: [{ type: 'text', text: '<skill_content>office</skill_content>' }],
      source: { kind: 'skill-invocation', name: 'office', form: 'instructions' }
    }
    await runPreStep(harness, { kind: 'enter', messages: [invocation] })
    const listed = await (await inventory.fetch()).json()
    expect(listed.messages.map((message) => message.name)).toEqual(['skill-invocation:office'])
    await rule.fetch(new Request(`http://x${rule.path}`, {
      method: 'POST',
      body: JSON.stringify({ target: 'message', name: 'skill-invocation:office', rule: { prepend: 'Use Chinese.' } })
    }))
    const edited = await runPreStep(harness, { kind: 'enter', messages: [invocation] })
    expect(edited.messages[0].content[0].text).toBe('Use Chinese.\n\n<skill_content>office</skill_content>')
  })

  it('lists injected messages already published in the session surface', async () => {
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    const inventory = harness.routes.get('/api/desktop-prompt-studio/inventory')
    await runAssembly(harness, BASE)

    // A resumed conversation keeps its skill catalog in the log; its producer
    // stops re-injecting it once the digest matches, so the surface is the only
    // place the catalog can still be discovered.
    const catalog = {
      id: 'm-catalog',
      role: 'user',
      content: [{ type: 'text', text: '<system-reminder>catalog</system-reminder>' }],
      source: { kind: 'skill-catalog', form: 'catalog', entries: [] }
    }
    const events = new Map([
      [3, { type: 'user/message', seq: 3, data: catalog }],
      [4, { type: 'user/message', seq: 4, data: { id: 'm-user', role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } }]
    ])
    harness.agent.session = {
      surface: {
        nodes: [3, 4],
        deriveEventMessage: (event) => event.data
      },
      snapshotEvents: () => [...events.values()]
    }

    const listed = await (await inventory.fetch()).json()
    expect(listed.messages).toEqual([{
      name: 'skill-catalog',
      kind: 'skill-catalog',
      text: '<system-reminder>catalog</system-reminder>',
      overridden: false,
      enabled: true
    }])
  })

  it('rewrites injected messages that were already published', async () => {
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    const rule = harness.routes.get('/api/desktop-prompt-studio/rule')
    const post = (body) => rule.fetch(new Request(`http://x${rule.path}`, { method: 'POST', body: JSON.stringify(body) }))
    await runAssembly(harness, BASE)

    // The skill catalog is injected once and then dropped from every later
    // step, so a saved override only reaches the model by replacing the node
    // the surface still shows.
    const catalog = {
      id: 'm-catalog',
      role: 'user',
      content: [{ type: 'text', text: '<system-reminder>catalog</system-reminder>' }],
      source: { kind: 'skill-catalog', form: 'catalog', entries: [] }
    }
    const human = { id: 'm-user', role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }
    const appended = []
    const events = new Map([
      [3, { type: 'user/message', seq: 3, data: catalog }],
      [4, { type: 'user/message', seq: 4, data: human }]
    ])
    harness.agent.session = {
      surface: { nodes: [3, 4], deriveEventMessage: (event) => event.data },
      snapshotEvents: () => [...events.values()],
      append(type, message, intent) {
        appended.push({ type, message, intent })
      }
    }
    const decision = { kind: 'enter', messages: [] }

    await post({ target: 'message', name: 'skill-catalog', rule: { text: '<system-reminder>edited</system-reminder>' } })
    await runPreStep(harness, decision)
    expect(appended).toHaveLength(1)
    expect(appended[0].type).toBe('user/message')
    expect(appended[0].message.content[0].text).toBe('<system-reminder>edited</system-reminder>')
    // Only the shadowed node is replaced, and only that node is its source.
    expect(appended[0].intent).toEqual({
      surfaceOp: { op: 'replace', startSeq: 3, endSeq: 3 },
      sourceEventSeqs: [3]
    })

    // Repeating a step at the same revision must not keep appending copies.
    await runPreStep(harness, decision)
    expect(appended).toHaveLength(1)

    await post({ target: 'message', name: 'skill-catalog', rule: { text: '<system-reminder>edited twice</system-reminder>' } })
    await runPreStep(harness, decision)
    expect(appended).toHaveLength(2)
    expect(appended[1].message.content[0].text).toBe('<system-reminder>edited twice</system-reminder>')

    // Prefix/suffix rules cannot be replayed on history: only that text only
    // applies to messages injected after the save.
    await post({ target: 'message', name: 'skill-catalog', rule: { prepend: 'Note. ' } })
    await runPreStep(harness, decision)
    expect(appended).toHaveLength(2)

    // Switching a message off also silences the copy already in the log: the
    // producer stops re-injecting it, so an empty replacement is the only way
    // the next request stops carrying the old text.
    await post({ target: 'message', name: 'skill-catalog', enabled: false })
    await runPreStep(harness, decision)
    expect(appended).toHaveLength(3)
    expect(appended[2].message.content).toEqual([])
    expect(appended[2].intent).toEqual({
      surfaceOp: { op: 'replace', startSeq: 3, endSeq: 3 },
      sourceEventSeqs: [3]
    })
  })

  it('overrides the reminder contexts on the Agent scope instead of the assembly', async () => {
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    const rule = harness.routes.get('/api/desktop-prompt-studio/rule')
    const post = (body) => rule.fetch(new Request(`http://x${rule.path}`, { method: 'POST', body: JSON.stringify(body) }))
    await runAssembly(harness, BASE)

    // The loop re-reads every context provider before it projects the reminder,
    // so a context override kept on the assembly never reaches the model. The
    // Agent-scoped provider is what the registry reads back.
    await post({ target: 'context', name: 'working-directory', rule: { text: 'C:\\other' } })
    await runPreStep(harness, { kind: 'enter', messages: [] })
    expect([...harness.contexts.keys()]).toEqual(['working-directory'])
    expect(harness.contexts.get('working-directory')).toMatchObject({
      name: 'working-directory',
      order: 100,
      required: true
    })
    expect(harness.resolveContexts(BASE)).toMatchObject([{ name: 'working-directory', text: 'C:\\other' }])
    // The inspection pass still reads the preset's text, so the editor starts
    // from the base and the inventory can show the entry as overridden.
    expect(harness.resolveContexts(BASE, { [INSPECT]: true })[0].text).toBe('C:\\work')

    await post({ target: 'context', name: 'working-directory', rule: { prepend: '读代码前先' } })
    expect(harness.resolveContexts(BASE)[0].text).toBe('读代码前先\n\nC:\\work')

    await post({ target: 'context', name: 'working-directory', enabled: false })
    expect(harness.resolveContexts(BASE)).toEqual([])

    // A restart re-reads the rule file and registers the provider again on the
    // first step; before that step the preset's text is still in effect.
    const restarted = createHarness(BASE)
    plugin.apply(restarted.ctx, {})
    await runAssembly(restarted, BASE)
    await runPreStep(restarted, { kind: 'enter', messages: [] })
    expect(restarted.resolveContexts(BASE)).toEqual([])
  })

  it('shadows a complete section because assembly restores it after the waterfall', async () => {
    const assembly = {
      ...BASE,
      sections: [...BASE.sections, { name: 'preset:prompt', text: 'preset prompt' }]
    }
    const harness = createHarness(assembly)
    plugin.apply(harness.ctx, {})
    const rule = harness.routes.get('/api/desktop-prompt-studio/rule')
    const post = (body) => rule.fetch(new Request(`http://x${rule.path}`, { method: 'POST', body: JSON.stringify(body) }))
    harness.agent.ctx.systemPrompt.section({
      name: 'preset:prompt',
      order: 900,
      complete: true,
      text: 'preset prompt'
    })
    await runAssembly(harness, assembly)

    // Assembly copies the merged definition before the hooks run and restores it
    // afterwards, so rewriting the assembly entry is silently undone. The shadow
    // keeps the flag and carries the edit instead.
    await post({ target: 'section', name: 'preset:prompt', rule: { text: '中文完整提示词' } })
    await runPreStep(harness, { kind: 'enter', messages: [] })
    const shadow = harness.definitions.get('preset:prompt')
    expect(shadow).toMatchObject({ name: 'preset:prompt', order: 900, complete: true })
    expect(shadow.text({ [INSPECT]: true })).toBe('preset prompt')
    expect(shadow.text({})).toBe('中文完整提示词')

    // Disabling empties the restored prompt instead of leaving the preset text.
    await post({ target: 'section', name: 'preset:prompt', enabled: false })
    expect(harness.definitions.get('preset:prompt').text({})).toBe('')

    // Removing the rule lifts the shadow again; an ordinary section is left to
    // `applyOverrides` and never gets a second definition.
    await post({ target: 'section', name: 'preset:prompt', rule: null })
    await runPreStep(harness, { kind: 'enter', messages: [] })
    expect(harness.definitions.has('preset:prompt')).toBe(false)
    expect(harness.definitions.has('harness:identity')).toBe(false)
  })

  function workspaceSession(cwd, events) {
    const appended = []
    return {
      appended,
      header: { cwd },
      surface: { nodes: events.map((entry) => entry.seq), deriveEventMessage: (entry) => entry.data },
      snapshotEvents: () => events,
      append(type, message, intent) {
        appended.push({ type, message, intent })
      }
    }
  }

  it('sends a workspace-rules override once even when it was injected in steps', async () => {
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    const rule = harness.routes.get('/api/desktop-prompt-studio/rule')
    const inventory = harness.routes.get('/api/desktop-prompt-studio/inventory')
    await runAssembly(harness, BASE)

    // Workspace rules arrive as the first snapshot and then as change messages,
    // so the surface holds the same kind several times. Both belong to one
    // project, identified by the baseline's identity and the working directory.
    const event = (seq, text, baselineIdentity) => ({
      type: 'user/message',
      seq,
      data: {
        id: `m-${seq}`,
        role: 'user',
        content: [{ type: 'text', text }],
        source: {
          kind: 'agent-instructions',
          form: 'instructions',
          ...baselineIdentity === undefined ? {} : { baseline: true, baselineIdentity }
        }
      }
    })
    const identity = JSON.stringify({ projectRoot: '.' })
    const events = [event(5, '# rules v1', identity), event(6, '# rules v1\n\n## more')]
    harness.agent.session = workspaceSession('/work/app', events)

    const listed = await (await inventory.fetch()).json()
    const workspaceRule = listed.messages.find((message) => message.kind === 'agent-instructions')
    expect(workspaceRule).toMatchObject({
      name: 'agent-instructions',
      scope: '/work/app',
      scopeLabel: 'app',
      text: '# rules v1\n\n## more'
    })
    expect(workspaceRule.key).toMatch(/^agent-instructions:[0-9a-f]{16}$/)

    // The legacy unscoped name is refused: a workspace rule must name its project.
    const unscoped = await rule.fetch(new Request(`http://x${rule.path}`, {
      method: 'POST',
      body: JSON.stringify({ target: 'message', name: 'agent-instructions', rule: { text: '中文规则' } })
    }))
    expect(unscoped.status).toBe(400)

    await (await rule.fetch(new Request(`http://x${rule.path}`, {
      method: 'POST',
      body: JSON.stringify({ target: 'message', name: workspaceRule.key, rule: { text: '中文规则' } })
    }))).json()
    await runPreStep(harness, { kind: 'enter', messages: [] })

    expect(harness.agent.session.appended.map((entry) => entry.intent.surfaceOp.startSeq)).toEqual([5, 6])
    expect(harness.agent.session.appended[0].message.content[0].text).toBe('中文规则')
    // The later copy is emptied instead of repeating the same text.
    expect(harness.agent.session.appended[1].message.content).toEqual([])
  })

  it('keeps workspace rules scoped to their own project', async () => {
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    const rule = harness.routes.get('/api/desktop-prompt-studio/rule')
    const inventory = harness.routes.get('/api/desktop-prompt-studio/inventory')
    await runAssembly(harness, BASE)

    const identity = JSON.stringify({ projectRoot: '.' })
    const baseline = (seq, text) => ({
      type: 'user/message',
      seq,
      data: {
        id: `m-${seq}`,
        role: 'user',
        content: [{ type: 'text', text }],
        source: { kind: 'agent-instructions', form: 'instructions', baseline: true, baselineIdentity: identity }
      }
    })
    harness.agent.session = workspaceSession('/work/app', [baseline(1, '# app rules')])
    const first = await (await inventory.fetch()).json()
    const appRule = first.messages.find((message) => message.kind === 'agent-instructions')
    expect(appRule.scope).toBe('/work/app')

    const saved = await rule.fetch(new Request(`http://x${rule.path}`, {
      method: 'POST',
      body: JSON.stringify({ target: 'message', name: appRule.key, rule: { text: '应用规则' } })
    }))
    expect(saved.status).toBe(200)

    // A different project has its own baseline and must not inherit that rule.
    harness.agent.session = workspaceSession('/work/other', [baseline(2, '# other rules')])
    const decision = await runPreStep(harness, {
      kind: 'enter',
      messages: [baseline(2, '# other rules').data]
    })
    expect(decision.messages[0].content[0].text).toBe('# other rules')

    const second = await (await inventory.fetch()).json()
    const otherRule = second.messages.find((message) => message.kind === 'agent-instructions')
    expect(otherRule.scope).toBe('/work/other')
    expect(otherRule.key).not.toBe(appRule.key)
    expect(otherRule.text).toBe('# other rules')
    expect(otherRule.overridden).toBe(false)
  })

  it('ignores legacy unscoped workspace-rules overrides', async () => {
    await writeFile(join(home, '.desktop-prompt-studio.json'), JSON.stringify({
      schemaVersion: 1,
      messages: { 'agent-instructions': { text: '旧规则' } },
      known: { 'agent-instructions': { kind: 'agent-instructions', text: '# old rules' } }
    }))
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    await runAssembly(harness, BASE)
    const identity = JSON.stringify({ projectRoot: '.' })
    const message = {
      id: 'm-1',
      role: 'user',
      content: [{ type: 'text', text: '# current rules' }],
      source: { kind: 'agent-instructions', form: 'instructions', baseline: true, baselineIdentity: identity }
    }
    harness.agent.session = workspaceSession('/work/app', [{ type: 'user/message', seq: 1, data: message }])
    const decision = await runPreStep(harness, { kind: 'enter', messages: [message] })
    expect(decision.messages[0].content[0].text).toBe('# current rules')

    const listed = await (await harness.routes.get('/api/desktop-prompt-studio/inventory').fetch()).json()
    expect(listed.messages.filter((entry) => entry.kind === 'agent-instructions')).toHaveLength(1)
    expect(listed.messages[0]).toMatchObject({ name: 'agent-instructions', text: '# current rules', scope: '/work/app' })
  })

  it('answers with an error payload instead of failing the request', async () => {
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    const inventory = harness.routes.get('/api/desktop-prompt-studio/inventory')
    await runAssembly(harness, BASE)
    harness.failAssembly(new Error('assembly exploded'))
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

  it('prepends its listeners so producers that append while awaiting next() cannot undo a rule', async () => {
    const harness = createHarness(BASE)
    plugin.apply(harness.ctx, {})
    // Both hooks must run after the preset-registered producers: the clock and
    // the catalog append their message once `next()` resolves, and only the
    // outermost listener sees that message and can drop it.
    for (const name of ['system-prompt/assemble', 'agent/pre-step']) {
      const entry = harness.listeners.find((candidate) => candidate.name === name)
      expect(entry?.options).toEqual({ prepend: true })
    }
  })
})
