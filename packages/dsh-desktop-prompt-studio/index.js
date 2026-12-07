/**
 * Host half of the DSH Desktop prompt studio.
 *
 * Lists the prompt sections, runtime contexts and tool descriptions an Agent
 * actually assembles, and persists text overrides for them. Overrides are
 * applied inside the `system-prompt/assemble` waterfall, so this plugin never
 * forks an upstream prompt source and the effect follows new Agent steps and
 * new sessions instead of rewriting an in-flight step.
 *
 * Overrides live in an install-scoped JSON file next to the profile, not in
 * the profile patch: the profile composer can restate a row's config and the
 * file survives profile edits and app upgrades.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const name = 'dsh-desktop-prompt-studio'

export const inject = ['connection', 'systemPrompt', 'agents', 'agentPresets']

const ROUTE = '/api/desktop-prompt-studio'
const STATE_FILE = '.desktop-prompt-studio.json'
const NO_STORE = { 'cache-control': 'no-store' }
const MAX_CAPTURES = 8
const TARGETS = ['section', 'context', 'tool']

/** Kinds the client groups the inventory by. */
function sectionKind(name) {
  if (name === 'harness:identity') return 'identity'
  if (name.startsWith('deployment:persona')) return 'identity'
  if (name.startsWith('tool:')) return 'tool'
  if (name.startsWith('mcp:')) return 'mcp'
  return 'policy'
}

/** Best-effort attribution; the assembly does not expose the registering plugin. */
function sectionOwner(name) {
  if (name === 'harness:identity' || name === 'harness:source') return 'system-prompt'
  if (name.startsWith('deployment:persona')) return 'persona'
  if (name.startsWith('tool:')) return 'preset'
  if (name.startsWith('mcp:')) return 'mcp'
  return 'preset'
}

function emptyState() {
  return { schemaVersion: 1, sections: {}, contexts: {}, tools: {} }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeRule(value) {
  if (!isRecord(value)) throw new Error('rule must be an object or null')
  const rule = {}
  for (const field of ['text', 'prepend', 'append']) {
    const part = value[field]
    if (part === undefined) continue
    if (typeof part !== 'string') throw new Error(`${field} must be a string`)
    rule[field] = part
  }
  if (value.enabled !== undefined) {
    if (typeof value.enabled !== 'boolean') throw new Error('enabled must be a boolean')
    rule.enabled = value.enabled
  }
  if (rule.text !== undefined && (rule.prepend !== undefined || rule.append !== undefined)) {
    throw new Error('text cannot be combined with prepend or append')
  }
  if (rule.text === undefined && rule.prepend === undefined && rule.append === undefined && rule.enabled === undefined) {
    throw new Error('rule needs enabled, text, prepend or append')
  }
  return rule
}

/** Whether a rule rewrites text, as opposed to only switching an entry off. */
function hasText(rule) {
  return rule !== undefined && (rule.text !== undefined || rule.prepend !== undefined || rule.append !== undefined)
}

function normalizeName(value) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 200) {
    throw new Error('name must be a non-empty string of at most 200 characters')
  }
  return value
}

function normalizeState(value) {
  const state = emptyState()
  if (!isRecord(value) || value.schemaVersion !== 1) return state
  for (const map of ['sections', 'contexts', 'tools']) {
    const source = value[map]
    if (!isRecord(source)) continue
    for (const [name, rule] of Object.entries(source)) {
      try {
        state[map][normalizeName(name)] = normalizeRule(rule)
      } catch {
        // A malformed entry must not take the whole file down.
      }
    }
  }
  return state
}

function statePath() {
  const home = process.env.DSH_HOME
  if (!home) throw new Error('Desktop home is unavailable')
  return join(home, STATE_FILE)
}

async function loadState() {
  try {
    return normalizeState(JSON.parse(await readFile(statePath(), 'utf8')))
  } catch {
    return emptyState()
  }
}

async function persistState(state) {
  const destination = statePath()
  await mkdir(dirname(destination), { recursive: true })
  const temporary = `${destination}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    await rename(temporary, destination)
  } finally {
    await rm(temporary, { force: true })
  }
}

function applyRule(text, rule) {
  if (rule.text !== undefined) return rule.text
  const parts = []
  if (rule.prepend) parts.push(rule.prepend)
  parts.push(text)
  if (rule.append) parts.push(rule.append)
  return parts.join('\n\n')
}

/**
 * Apply the saved overrides to one assembly. An entry switched off contributes
 * nothing: a section or context leaves the prompt, and a tool description
 * stays exactly as the preset registered it.
 */
function applyOverrides(assembly, state) {
  const sections = []
  for (const section of assembly.sections ?? []) {
    const rule = state.sections[section.name]
    if (rule?.enabled === false) continue
    try {
      sections.push(rule === undefined ? section : { ...section, text: applyRule(section.text, rule) })
    } catch {
      sections.push(section)
    }
  }
  const contexts = []
  for (const context of assembly.contexts ?? []) {
    const rule = state.contexts[context.name]
    if (rule?.enabled === false) continue
    try {
      contexts.push(rule === undefined ? context : { ...context, text: applyRule(context.text, rule) })
    } catch {
      contexts.push(context)
    }
  }
  const tools = (assembly.tools ?? []).map((tool) => {
    const rule = state.tools[tool.name]
    if (rule?.enabled === false || rule?.text === undefined) return tool
    return { ...tool, description: rule.text }
  })
  return { ...assembly, sections, contexts, tools }
}

export function apply(ctx) {
  let state = emptyState()
  const captures = new Map()
  let lastAgentId

  const ready = loadState().then((loaded) => {
    state = loaded
  })

  const capture = (agentId, assembly) => {
    captures.delete(agentId)
    captures.set(agentId, { at: Date.now(), assembly })
    lastAgentId = agentId
    while (captures.size > MAX_CAPTURES) captures.delete(captures.keys().next().value)
  }

  const assembleFor = async (agent) => {
    try {
      return { assembly: await agent.ctx.systemPrompt.assemble(), error: undefined }
    } catch (failure) {
      return {
        assembly: undefined,
        error: failure instanceof Error ? failure.message : String(failure)
      }
    }
  }

  // Registered globally so overrides reach every Agent and subagent scope.
  ctx.on('system-prompt/assemble', async (_assembly, { agent }, next) => {
    const assembly = await next()
    try {
      capture(agent?.id ?? '', assembly)
    } catch {
      // Capturing is diagnostic only.
    }
    await ready
    try {
      return applyOverrides(assembly, state)
    } catch {
      return assembly
    }
  })

  const describe = (assembly, source, error) => {
    // The editor must start from the text that is actually in effect, otherwise
    // saving an already-overridden entry would silently restore the base text.
    const effective = (base, rule) => {
      if (rule === undefined || rule.text === undefined && rule.prepend === undefined && rule.append === undefined) return base
      try {
        return applyRule(base, rule)
      } catch {
        return base
      }
    }
    const sections = (assembly.sections ?? []).map((section) => ({
      name: section.name,
      order: section.order,
      text: effective(section.text, state.sections[section.name]),
      kind: sectionKind(section.name),
      owner: sectionOwner(section.name),
      overridden: hasText(state.sections[section.name]),
      enabled: state.sections[section.name]?.enabled !== false
    }))
    const contexts = (assembly.contexts ?? []).map((context) => ({
      name: context.name,
      order: context.order,
      text: effective(context.text, state.contexts[context.name]),
      overridden: hasText(state.contexts[context.name]),
      enabled: state.contexts[context.name]?.enabled !== false
    }))
    const tools = (assembly.tools ?? []).map((tool) => {
      const rule = state.tools[tool.name]
      const applied = rule?.enabled !== false && rule?.text !== undefined
      return {
        name: tool.name,
        description: applied ? rule.text : tool.description,
        parameters: tool.parameters,
        overridden: hasText(rule),
        enabled: rule?.enabled !== false
      }
    })
    return { source, sections, contexts, tools, error }
  }

  const buildInventory = async (url) => {
    await ready
    const requested = url.searchParams.get('agent') ?? undefined
    let agents = []
    try {
      agents = ctx.agents.list()
    } catch {
      // The roster is momentarily unavailable around a preset switch.
    }
    const agentId = requested ?? lastAgentId ?? agents.at(-1)?.id
    const agent = agentId === undefined ? undefined : agents.find((candidate) => candidate.id === agentId)

    let assembly
    let source = 'none'
    let error
    if (agent !== undefined) {
      const result = await assembleFor(agent)
      assembly = result.assembly
      error = result.error
      if (assembly !== undefined) source = 'live'
    }
    if (assembly === undefined) {
      const fallback = agentId !== undefined ? captures.get(agentId) : undefined
      if (fallback !== undefined) {
        assembly = fallback.assembly
        source = 'captured'
      }
    }
    if (assembly === undefined) {
      return { ready: false, source, agentId: agentId ?? null, sections: [], contexts: [], tools: [], presets: await listPresets(), error }
    }
    return {
      ready: true,
      agentId: agent?.id ?? agentId ?? null,
      ...describe(assembly, source, error),
      presets: await listPresets()
    }
  }

  const listPresets = async () => {
    try {
      const presets = await ctx.agentPresets.list()
      const defaultId = ctx.agentPresets.defaultId
      return presets.map((preset) => ({
        id: preset.id,
        name: preset.name,
        description: preset.description,
        order: preset.order,
        broken: preset.broken,
        default: preset.id === defaultId
      }))
    } catch {
      return []
    }
  }

  const saveRule = async (request) => {
    const body = await request.json()
    if (!isRecord(body)) throw new Error('body must be an object')
    const target = body.target
    if (!TARGETS.includes(target)) throw new Error(`unknown target ${String(target)}`)
    const name = normalizeName(body.name)
    const map = target === 'section' ? 'sections' : target === 'context' ? 'contexts' : 'tools'
    const next = {
      ...state,
      [map]: { ...state[map] }
    }
    if (typeof body.enabled === 'boolean') {
      const merged = normalizeRule({ ...(state[map][name] ?? {}), enabled: body.enabled })
      // Re-enabling an entry that carries no text leaves nothing to remember.
      if (body.enabled && !hasText(merged)) delete next[map][name]
      else next[map][name] = merged
    } else if (body.rule === null || body.rule === undefined) delete next[map][name]
    else next[map][name] = normalizeRule(body.rule)
    await persistState(next)
    state = next
    return {
      saved: true,
      overridden: hasText(next[map][name]),
      enabled: next[map][name]?.enabled !== false
    }
  }

  ctx.connection.fetch.register({
    path: `${ROUTE}/inventory`,
    methods: ['GET'],
    requestBody: 'buffered',
    async fetch(request) {
      let fallbackUrl = 'http://localhost/api/desktop-prompt-studio/inventory'
      try {
        fallbackUrl = request?.url ?? fallbackUrl
      } catch {
        // A malformed request URL still gets a readable answer.
      }
      try {
        return Response.json(await buildInventory(new URL(fallbackUrl)), { headers: NO_STORE })
      } catch (failure) {
        // Answer with an empty inventory instead of a bare 500: the page must
        // keep rendering (and show the reason) while an Agent is switched.
        return Response.json({
          ready: false,
          source: 'none',
          agentId: null,
          sections: [],
          contexts: [],
          tools: [],
          presets: [],
          error: failure instanceof Error ? failure.message : 'inventory failed'
        }, { headers: NO_STORE })
      }
    }
  })

  ctx.connection.fetch.register({
    path: `${ROUTE}/rule`,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      try {
        return Response.json(await saveRule(request), { headers: NO_STORE })
      } catch (error) {
        return Response.json({ error: error instanceof Error ? error.message : 'save failed' }, { status: 400, headers: NO_STORE })
      }
    }
  })
}
