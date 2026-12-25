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
 *
 * A route that keeps the prompt in history (`systemPromptUpdate: 'in-history'`)
 * carries a changed prompt as another `system/message` node, while the request's
 * own system field stays the first node. Saving a rule therefore asks the next
 * step for a new request series, which re-baselines that first node, so the
 * model really reads the edited text instead of the original one.
 *
 * The inventory assembles through the same waterfall with `INSPECT`: the
 * overrides are skipped there, so an entry switched off still reaches the page
 * that has to switch it back on, instead of disappearing from its own editor.
 *
 * Not every prompt the model reads comes from the assembly: skills, workspace
 * rules and other reminders are `user/message` nodes injected through
 * `agent/pre-step` (`source.kind` names the producer, e.g. `skill-catalog`).
 * Those are listed from the same decision and rewritten in place. Their texts
 * are remembered under `known`, so a switched-off message keeps a row in the
 * inventory after a restart instead of vanishing with the message itself.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { joinContextSections, renderContextSections, renderPrompt } from '@deepseek-ai/dsh-system-prompt'

export const name = 'dsh-desktop-prompt-studio'

export const inject = ['connection', 'systemPrompt', 'agents', 'agentPresets', 'workingDirectory']

const ROUTE = '/api/desktop-prompt-studio'
const STATE_FILE = '.desktop-prompt-studio.json'
const NO_STORE = { 'cache-control': 'no-store' }
const MAX_CAPTURES = 8
const TARGETS = ['section', 'context', 'tool', 'message']
/** Marks an assembly read for the inventory, which must never apply the rules. */
const INSPECT = Symbol.for('dsh-desktop-prompt-studio.inspect')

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
  return { schemaVersion: 1, sections: {}, contexts: {}, tools: {}, messages: {}, known: {} }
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
  for (const map of ['sections', 'contexts', 'tools', 'messages']) {
    const source = value[map]
    if (!isRecord(source)) continue
    for (const [name, rule] of Object.entries(source)) {
      // Older versions stored workspace-rules overrides under a global key,
      // which rewrote every project's instructions. Ignore that key; a scoped
      // key is the only valid form now.
      if (map === 'messages' && (
        name === AGENT_INSTRUCTIONS_KIND
        || (name.startsWith(`${AGENT_INSTRUCTIONS_KIND}:`) && !SCOPED_AGENT_INSTRUCTIONS_KEY.test(name))
      )) continue
      try {
        state[map][normalizeName(name)] = normalizeRule(rule)
      } catch {
        // A malformed entry must not take the whole file down.
      }
    }
  }
  const known = value.known
  if (isRecord(known)) {
    for (const [name, entry] of Object.entries(known)) {
      if (!isRecord(entry) || typeof entry.text !== 'string') continue
      const kind = typeof entry.kind === 'string' ? entry.kind : 'unknown'
      const rawScope = typeof entry.scope === 'string' && entry.scope.length > 0 ? normalizeScope(entry.scope) : undefined
      if (kind === AGENT_INSTRUCTIONS_KIND) {
        // Drop the legacy global entry and keep only a scope whose hash matches.
        if (rawScope === undefined || name !== agentInstructionsScopeKey(rawScope)) continue
      }
      state.known[normalizeName(name)] = knownEntry(kind, entry.text, rawScope)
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
 * Message sources whose text must not be rewritten as one blob: `user` is what
 * the person typed, and `runtime-context` is a bag of named context sections
 * that context rules rewrite one section at a time.
 */
const READ_ONLY_SOURCES = new Set(['user', 'runtime-context'])

/** Saved contexts may still carry the `context:` prefix the page once wrote. */
const CONTEXT_KEY_PREFIX = 'context:'

/**
 * Workspace rules belong to one workspace: the same producer injects a
 * different baseline per project, and a global override would rewrite all of
 * them. Their rules are keyed by a hash of the absolute project root.
 */
const AGENT_INSTRUCTIONS_KIND = 'agent-instructions'
const SCOPED_AGENT_INSTRUCTIONS_KEY = /^agent-instructions:[0-9a-f]{16}$/

function contextKey(name) {
  return name.startsWith(CONTEXT_KEY_PREFIX) ? name.slice(CONTEXT_KEY_PREFIX.length) : name
}

function normalizeScope(scope) {
  return resolve(scope)
}

function sameScope(left, right) {
  if (left === right) return true
  return process.platform === 'win32' && left.toLowerCase() === right.toLowerCase()
}

function agentInstructionsScopeKey(scope) {
  const identity = process.platform === 'win32' ? scope.toLowerCase() : scope
  const digest = createHash('sha256').update(identity).digest('hex').slice(0, 16)
  return `${AGENT_INSTRUCTIONS_KIND}:${digest}`
}

/** Absolute project root recorded in a workspace-rules baseline identity. */
function baselineScope(message, cwd) {
  const source = message?.source
  if (!isRecord(source) || source.kind !== AGENT_INSTRUCTIONS_KIND) return undefined
  if (typeof source.baselineIdentity !== 'string' || source.baselineIdentity.length === 0) return undefined
  if (typeof cwd !== 'string' || cwd.length === 0) return undefined
  try {
    const identity = JSON.parse(source.baselineIdentity)
    if (!isRecord(identity) || typeof identity.projectRoot !== 'string') return undefined
    return normalizeScope(resolve(cwd, identity.projectRoot))
  } catch {
    return undefined
  }
}

function sessionCwd(ctx, agent) {
  const session = agent?.session
  try {
    const cwd = ctx?.workingDirectory?.get?.(session)
    if (typeof cwd === 'string' && cwd.length > 0) return cwd
  } catch {
    // Fall back to the immutable session header when the projection is unavailable.
  }
  const header = session?.header?.cwd
  return typeof header === 'string' && header.length > 0 ? header : undefined
}

/**
 * Walk session events in order, tracking the working directory and the project
 * root of each workspace-rules baseline, so a delta message can be attributed
 * to the workspace whose baseline preceded it.
 */
function sessionScopes(ctx, agent) {
  const session = agent?.session
  const surface = session?.surface
  if (session === undefined || surface === undefined) return undefined
  let snapshot
  let nodes
  try {
    snapshot = session.snapshotEvents()
    nodes = new Set(surface.nodes)
  } catch {
    return undefined
  }
  if (!Array.isArray(snapshot)) return undefined
  let cwd = sessionCwd(ctx, agent) ?? session.header?.cwd
  let scope
  const entries = []
  for (const event of snapshot) {
    if (event?.type === 'working-directory/change' && typeof event.data?.cwd === 'string') {
      cwd = event.data.cwd
      continue
    }
    if (event?.type !== 'user/message') continue
    let message = event.data?.message ?? event.data
    try {
      message = surface.deriveEventMessage(event) ?? message
    } catch {
      // Keep the raw record when a projection cannot be derived.
    }
    if (message === undefined || message === null) continue
    const baseline = baselineScope(message, cwd)
    if (baseline !== undefined) scope = baseline
    if (!nodes.has(event.seq)) continue
    const messageScope = message.source?.kind === AGENT_INSTRUCTIONS_KIND ? baseline ?? scope : undefined
    entries.push({ event, message, scope: messageScope })
  }
  return { entries, cwd, scope }
}

/** Stable inventory key for an injected message, derived from its producer. */
function messageKey(message, scope) {
  const source = message?.source
  if (!isRecord(source) || typeof source.kind !== 'string') return undefined
  if (READ_ONLY_SOURCES.has(source.kind)) return undefined
  if (source.kind === AGENT_INSTRUCTIONS_KIND) {
    if (typeof scope !== 'string' || scope.length === 0) return undefined
    return agentInstructionsScopeKey(scope)
  }
  if (source.kind === 'skill-invocation' && typeof source.name === 'string' && source.name.length > 0) {
    return `${source.kind}:${source.name}`
  }
  return source.kind
}

function knownEntry(kind, text, scope) {
  return {
    kind,
    text,
    ...scope === undefined ? {} : { scope }
  }
}

function sameKnown(previous, next) {
  return previous !== undefined
    && previous.text === next.text
    && previous.kind === next.kind
    && previous.scope === next.scope
}

/** The text an injected message contributes, or undefined when it carries no text. */
function messageText(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const texts = content.filter((part) => part?.type === 'text' && typeof part.text === 'string')
  return texts.length === 0 ? undefined : texts.map((part) => part.text).join('\n\n')
}

/**
 * Rewrite one injected message. Only single-text messages are editable: any
 * other shape (multi-part or non-text) keeps its original content untouched.
 */
function overrideMessage(message, rule) {
  const content = message?.content
  if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text') return undefined
  try {
    return { ...message, content: [{ ...content[0], text: applyRule(content[0].text, rule) }] }
  } catch {
    return undefined
  }
}

/**
 * Apply the saved message rules to one step's injected messages and remember
 * the text each producer sent, so the inventory can still show an entry after
 * its message was dropped. Returns the decision to hand back and whether the
 * remembered set changed (which needs a write).
 */
function applyMessages(decision, state, ctx, agent) {
  const messages = decision?.messages
  if (!Array.isArray(messages) || messages.length === 0) return { decision, discovered: false, order: [] }
  let discovered = false
  let changed = false
  const order = []
  const patched = []
  let cwd
  let currentScope
  let scopesReady = false
  const ensureScopes = () => {
    if (scopesReady) return
    scopesReady = true
    const scanned = agent === undefined ? undefined : sessionScopes(ctx, agent)
    cwd = sessionCwd(ctx, agent) ?? scanned?.cwd
    currentScope = scanned?.scope
  }
  for (const message of messages) {
    let scope
    if (message?.source?.kind === AGENT_INSTRUCTIONS_KIND) {
      ensureScopes()
      const baseline = baselineScope(message, cwd)
      if (baseline !== undefined) currentScope = baseline
      scope = baseline ?? currentScope
      // A workspace-rules message with no identifiable project cannot be
      // matched to any saved rule; leave it exactly as the producer sent it.
      if (scope === undefined) {
        patched.push(message)
        continue
      }
    }
    const key = messageKey(message, scope)
    if (key === undefined) {
      patched.push(message)
      continue
    }
    order.push(key)
    const text = messageText(message)
    if (text !== undefined) {
      const kind = message.source.kind
      const entryScope = kind === AGENT_INSTRUCTIONS_KIND ? scope : undefined
      const entry = knownEntry(kind, text, entryScope)
      if (!sameKnown(state.known[key], entry)) {
        state.known[key] = entry
        discovered = true
      }
    }
    const rule = state.messages[key]
    if (rule === undefined) {
      patched.push(message)
      continue
    }
    if (rule.enabled === false) {
      changed = true
      continue
    }
    const next = overrideMessage(message, rule)
    if (next === undefined) {
      patched.push(message)
      continue
    }
    changed = true
    patched.push(next)
  }
  if (!changed) return { decision, discovered, order }
  return { decision: { ...decision, messages: patched }, discovered, order }
}

/**
 * Injected messages already published into a session stay in the log: once
 * their producer sees the same digest, it stops re-injecting them, so the step
 * no longer carries them. Reading them back from the surface is what keeps the
 * skill catalog listed (and editable) in a resumed conversation.
 *
 * The visible text may already carry an override, so a key with a text rule is
 * not re-recorded as the base text.
 */
function readSurfaceMessages(ctx, agent, state) {
  const session = agent?.session
  const surface = session?.surface
  if (session === undefined || surface === undefined) return []
  const scanned = sessionScopes(ctx, agent)
  if (scanned === undefined) return []
  const found = []
  for (const { message, scope } of scanned.entries) {
    const key = messageKey(message, scope)
    if (key === undefined || hasText(state.messages[key])) continue
    const text = messageText(message)
    if (text === undefined) continue
    found.push({ key, kind: message.source.kind, text, scope })
  }
  return found
}

/**
 * Rewrite injected messages that are already published in the session log.
 *
 * A producer stops re-injecting a message once its digest matches the visible
 * one, so an override saved afterwards would only reach later injections while
 * the published copy keeps the original text. Replacing exactly the shadowed
 * node is the only way the next request sees the edited text. Only a full-text
 * rule rewrites history: append/prepend cannot be applied twice, and a disabled
 * rule never deletes what the model already received. A producer that re-injected
 * the same kind several times (workspace rules grow in steps) would otherwise
 * send the override once per copy, so later copies are emptied and only the
 * first visible one carries the edited text.
 */
async function patchPublishedMessages(ctx, agent, state) {
  const session = agent?.session
  const surface = session?.surface
  if (session === undefined || surface === undefined) return false
  const scanned = sessionScopes(ctx, agent)
  if (scanned === undefined) return false
  const patched = new Set()
  let changed = false
  for (const { event, message, scope } of scanned.entries) {
    const key = messageKey(message, scope)
    if (key === undefined) continue
    const rule = state.messages[key]
    const content = Array.isArray(message.content) ? message.content : undefined
    if (content === undefined) continue
    // Switching a message off has to silence copies that are already in the
    // log too: the producer no longer re-injects them, so they would keep
    // reaching the model even though the entry shows as disabled.
    if (rule?.enabled === false) {
      if (content.length === 0) continue
      try {
        session.append(
          'user/message',
          { ...message, content: [] },
          { surfaceOp: { op: 'replace', startSeq: event.seq, endSeq: event.seq }, sourceEventSeqs: [event.seq] }
        )
        changed = true
      } catch {
        // A node the surface refuses to rewrite keeps the text it was published with.
      }
      continue
    }
    if (typeof rule?.text !== 'string' || rule.text.length === 0) continue
    // Already patched in this pass: an empty node keeps earlier copies out of
    // the request, the first one carries the edited text.
    const duplicate = patched.has(key)
    if (!duplicate && (content.length !== 1 || content[0]?.type !== 'text')) continue
    if (!duplicate && content[0].text === rule.text) {
      patched.add(key)
      continue
    }
    const replacement = duplicate ? [] : [{ ...content[0], text: rule.text }]
    try {
      session.append(
        'user/message',
        { ...message, content: replacement },
        { surfaceOp: { op: 'replace', startSeq: event.seq, endSeq: event.seq }, sourceEventSeqs: [event.seq] }
      )
      patched.add(key)
      changed = true
    } catch {
      // A node the surface refuses to rewrite keeps the text it was published with.
    }
  }
  return changed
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
  // Contexts are not rewritten here: the loop resolves them again from the
  // provider registry (`refreshContext`) after this waterfall, so an override
  // kept only on the assembly would be replaced before the request is built.
  // `ensureContextOverrides` registers the override on the Agent's own scope,
  // which is what the registry reads back.
  const tools = (assembly.tools ?? []).map((tool) => {
    const rule = state.tools[tool.name]
    if (rule?.enabled === false || rule?.text === undefined) return tool
    return { ...tool, description: rule.text }
  })
  return { ...assembly, sections, tools }
}

export function apply(ctx) {
  let state = emptyState()
  const captures = new Map()
  /** Injection order of the latest step, so the preview follows the request rather than the sorted inventory. */
  const lastInjected = new Map()
  let lastAgentId
  /** Changes on every save; an Agent that has not seen the value yet restarts its series. */
  let promptRevision = 0
  const honoredRevision = new WeakMap()

  const ready = loadState().then((loaded) => {
    state = loaded
  })

  // Writes are serialized: a discovery flushed by a step and a save from the
  // settings page must not interleave their temporary files.
  let writing = Promise.resolve()
  const flush = async () => {
    const snapshot = structuredClone(state)
    const run = writing.then(() => persistState(snapshot))
    writing = run.catch(() => {
      // Keep the chain usable; the caller decides whether the failure matters.
    })
    await run
  }

  const capture = (agentId, assembly) => {
    if (agentId === undefined) return
    captures.delete(agentId)
    captures.set(agentId, { at: Date.now(), assembly })
    lastAgentId = agentId
    while (captures.size > MAX_CAPTURES) captures.delete(captures.keys().next().value)
  }

  const assembleFor = async (agent) => {
    try {
      // The inventory reads what the preset registered, before the overrides, so
      // an entry that is switched off is still listed and can be switched back on.
      // `scope` and `modelSelection` match the loop's `assemble()` call; without
      // them the waterfall runs on the global layers and variables such as
      // {{model}} would render from stale options or fail to interpolate.
      const modelSelection = agent.model?.current()
      const assembly = await agent.ctx.systemPrompt.assemble({
        agent,
        scope: agent,
        ...modelSelection === undefined ? {} : { modelSelection },
        [INSPECT]: true,
      })
      return { assembly, error: undefined }
    } catch (failure) {
      return {
        assembly: undefined,
        error: failure instanceof Error ? failure.message : String(failure)
      }
    }
  }

  // The loop resolves the reminder's contexts from the provider registry again
  // after this waterfall (`refreshContext`), so an override stored only on the
  // assembly is replaced before the request is built. A provider registered on
  // the Agent's own scope shadows the global one (the nearest scope wins a
  // name), which is what makes the edit survive that second pass.
  const baseContexts = new Map()
  const scopedContexts = new WeakMap()
  const scopedCounts = new Map()

  // `refreshContext` keeps the assembly's ordering but asks the registry for the
  // text again, so a shadowing provider must reuse the slot it shadows. The
  // registration table is the only place the numeric order still exists.
  const findContextProvider = (systemPrompt, name) => {
    try {
      const layers = systemPrompt.layers
      const direct = layers.global.contexts.get(name)
      if (direct !== undefined) return direct
      for (const layer of layers.scoped.values()) {
        const found = layer.contexts.get(name)
        if (found !== undefined) return found
      }
    } catch {
      // An upstream layout change hides the table: the context stays editable
      // as an assembly-level override only.
    }
    return undefined
  }

  const rememberContexts = (agentId, assembly, inspect) => {
    if (agentId === undefined) return
    let bases = baseContexts.get(agentId)
    if (bases === undefined) {
      bases = new Map()
      baseContexts.set(agentId, bases)
    }
    for (const context of assembly?.contexts ?? []) {
      if (typeof context?.name !== 'string') continue
      // Once a provider shadows this context, the assembled text already
      // carries the rule; remembering it would apply prepend/append twice.
      if (!inspect && scopedCounts.has(context.name)) continue
      bases.set(context.name, { text: context.text, interpolate: context.interpolate })
    }
  }

  const ensureContextOverrides = (agent) => {
    const systemPrompt = agent?.ctx?.systemPrompt
    if (systemPrompt === undefined) return
    const bases = baseContexts.get(agent.id)
    if (bases === undefined) return
    let registered = scopedContexts.get(agent)
    if (registered === undefined) {
      registered = new Map()
      scopedContexts.set(agent, registered)
    }
    for (const [name, base] of bases) {
      const rule = state.contexts[contextKey(name)]
      const wanted = rule !== undefined && (rule.enabled === false || hasText(rule))
      const existing = registered.get(name)
      if (!wanted) {
        if (existing !== undefined) {
          existing()
          registered.delete(name)
          const left = (scopedCounts.get(name) ?? 1) - 1
          if (left <= 0) scopedCounts.delete(name)
          else scopedCounts.set(name, left)
        }
        continue
      }
      if (existing !== undefined) continue
      const provider = findContextProvider(systemPrompt, name)
      if (provider === undefined || !Number.isFinite(provider.order)) continue
      try {
        const dispose = systemPrompt.context({
          name,
          order: provider.order,
          ...provider.required === true ? { required: true } : {},
          interpolate: provider.interpolate ?? base.interpolate,
          // Reading the rule lazily lets a later save take effect without
          // registering a second provider; the inspection pass still sees the
          // text the preset registered, which is what the editor starts from.
          text: (context) => {
            const source = baseContexts.get(agent.id)?.get(name)?.text ?? base.text
            if (context?.[INSPECT] === true) return source
            const saved = state.contexts[contextKey(name)]
            if (saved?.enabled === false) return ''
            if (!hasText(saved)) return source
            try {
              return applyRule(source, saved)
            } catch {
              return source
            }
          }
        })
        registered.set(name, dispose)
        scopedCounts.set(name, (scopedCounts.get(name) ?? 0) + 1)
      } catch {
        // A scope that already defines this context keeps its own definition.
      }
    }
  }

  // A `complete` section is copied out before the waterfall and restored
  // afterwards as the sole prompt, so a text override applied to the assembly
  // never reaches the model. Assembly copies the merged definition, so the edit
  // has to shadow that definition on the Agent's scope, keeping the flag.
  const baseSections = new Map()
  const scopedSections = new WeakMap()
  const shadowedSections = new Set()

  const rememberSections = (agentId, assembly, inspect) => {
    if (agentId === undefined) return
    let bases = baseSections.get(agentId)
    if (bases === undefined) {
      bases = new Map()
      baseSections.set(agentId, bases)
    }
    for (const section of assembly?.sections ?? []) {
      if (typeof section?.name !== 'string') continue
      // A shadowed section assembles with the rule applied; recording that text
      // would stack a second prepend on the next pass.
      if (!inspect && shadowedSections.has(section.name)) continue
      bases.set(section.name, { text: section.text, interpolate: section.interpolate })
    }
  }

  const findSectionDefinition = (systemPrompt, scope, name) => {
    try {
      return systemPrompt.layers.merge(scope, (layer) => layer.sections).get(name)
    } catch {
      // An upstream layout change leaves the complete section read-only.
      return undefined
    }
  }

  const ensureSectionOverrides = (agent) => {
    const systemPrompt = agent?.ctx?.systemPrompt
    if (systemPrompt === undefined) return
    const bases = baseSections.get(agent.id)
    if (bases === undefined) return
    let registered = scopedSections.get(agent)
    if (registered === undefined) {
      registered = new Map()
      scopedSections.set(agent, registered)
    }
    for (const [name, base] of bases) {
      const rule = state.sections[name]
      const wanted = rule !== undefined && (rule.enabled === false || hasText(rule))
      const existing = registered.get(name)
      if (!wanted) {
        if (existing !== undefined) {
          existing()
          registered.delete(name)
          shadowedSections.delete(name)
        }
        continue
      }
      if (existing !== undefined) continue
      const definition = findSectionDefinition(systemPrompt, agent, name)
      // An ordinary section is already covered by `applyOverrides`.
      if (definition?.complete !== true || !Number.isFinite(definition.order)) continue
      try {
        const dispose = agent.ctx.systemPrompt.section({
          name,
          order: definition.order,
          ...definition.interpolate === undefined ? {} : { interpolate: definition.interpolate },
          complete: true,
          text: (context) => {
            if (context?.[INSPECT] === true) return base.text
            const saved = state.sections[name]
            if (saved?.enabled === false) return ''
            if (!hasText(saved)) return base.text
            try {
              return applyRule(base.text, saved)
            } catch {
              return base.text
            }
          }
        })
        registered.set(name, dispose)
        shadowedSections.add(name)
      } catch {
        // A scope that already owns this section keeps its definition.
      }
    }
  }

  // Registered globally so overrides reach every Agent and subagent scope, and
  // prepended so this listener is the outermost one: producers such as the time
  // clock or the skill catalog append their message after awaiting `next()`, and
  // only a listener that runs last can drop or rewrite it.
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembly = await next()
    try {
      capture(context?.agent?.id, assembly)
      rememberContexts(context?.agent?.id, assembly, context?.[INSPECT] === true)
      rememberSections(context?.agent?.id, assembly, context?.[INSPECT] === true)
    } catch {
      // Capturing is diagnostic only.
    }
    if (context?.[INSPECT] === true) return assembly
    await ready
    try {
      return applyOverrides(assembly, state)
    } catch {
      return assembly
    }
  }, { prepend: true })

  // Injected reminders (skill catalog, workspace rules, the goal and plan
  // notices) travel as decision messages instead of assembly entries, so they
  // are edited here rather than in the assembly. A restart does not drop them
  // from the inventory: their text is remembered in `known`.
  //
  // An edit only reaches the request's system field through a new series: the
  // route keeps earlier prompts in history, so a changed prompt would otherwise
  // be appended after the conversation and the first node would keep the old text.
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision?.kind !== 'enter') return decision
    await ready
    try {
      ensureContextOverrides(payload?.agent)
      ensureSectionOverrides(payload?.agent)
    } catch {
      // A scope that refuses the registration keeps the preset's context text.
    }
    let nextDecision = decision
    const agent = payload?.agent
    try {
      const applied = applyMessages(decision, state, ctx, agent)
      nextDecision = applied.decision
      if (agent !== undefined) lastInjected.set(agent.id, applied.order)
      if (applied.discovered) {
        // Remembering an injected message is a convenience for the editor; a
        // failed write must not break the step the Agent is already running.
        await flush().catch(() => {})
      }
    } catch {
      // A malformed rule must not fail the step.
    }
    if (agent === undefined) return nextDecision
    if (honoredRevision.get(agent) === promptRevision) return nextDecision
    honoredRevision.set(agent, promptRevision)
    try {
      // An edit also has to reach messages injected before it was saved; the
      // producer stops re-injecting them, so their published text is the only
      // copy the next request still carries.
      await patchPublishedMessages(ctx, agent, state)
    } catch {
      // Rewriting published history is best effort.
    }
    return { ...nextDecision, startsRequestSeries: true }
  }, { prepend: true })

  const describeMessages = (scope) => {
    // Injected messages have no assembly entry: their text is what the last
    // steps were handed, remembered under `known`. This is what makes the skill
    // catalog editable even though it never appears in the assembly.
    const effective = (base, rule) => {
      if (!hasText(rule)) return base
      try {
        return applyRule(base, rule)
      } catch {
        return base
      }
    }
    return Object.entries(state.known)
      .filter(([, known]) => {
        if (known.kind !== AGENT_INSTRUCTIONS_KIND && known.scope === undefined) return true
        // Workspace rules belong to one project: only show the rules of the
        // workspace the requested session is actually working in.
        return scope !== undefined && known.scope !== undefined && sameScope(known.scope, scope)
      })
      .map(([key, known]) => {
        const entry = {
          name: key,
          kind: known.kind,
          text: effective(known.text, state.messages[key]),
          overridden: hasText(state.messages[key]),
          enabled: state.messages[key]?.enabled !== false
        }
        if (known.scope === undefined) return entry
        return {
          ...entry,
          name: known.kind,
          key,
          scope: known.scope,
          scopeLabel: basename(known.scope) || known.scope
        }
      })
      .sort((left, right) => {
        const byName = left.name.localeCompare(right.name)
        return byName !== 0 ? byName : (left.scopeLabel ?? '').localeCompare(right.scopeLabel ?? '')
      })
  }

  const describe = (assembly, source, error, scope) => {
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
    const contexts = (assembly.contexts ?? []).map((context) => {
      const rule = state.contexts[contextKey(context.name)]
      return {
        name: context.name,
        order: context.order,
        text: effective(context.text, rule),
        overridden: hasText(rule),
        enabled: rule?.enabled !== false
      }
    })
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
    // Injected messages are remembered per producer, independent of the
    // assembly, so they stay listed even while the Agent is not running.
    const messages = describeMessages(scope)
    return { source, sections, contexts, tools, messages, error }
  }

  /**
   * Build the read-only complete prompt preview. It uses the same view as the
   * inventory (effective rules) and upstream renderers, so interpolation and
   * blank-line placement match what the loop sends. Disabled entries are
   * omitted; a disabled tool keeps the preset description just like the real
   * request. `lastInjected` restores the injection order of the latest step,
   * which the sorted inventory loses.
   */
  const renderPreview = (assembly, described, agentId) => {
    const sectionByName = new Map((assembly.sections ?? []).map((section) => [section.name, section]))
    const contextByName = new Map((assembly.contexts ?? []).map((context) => [context.name, context]))
    const effectiveAssembly = {
      ...assembly,
      variables: assembly.variables ?? {},
      sections: described.sections
        .filter((section) => section.enabled)
        .map((section) => {
          const source = sectionByName.get(section.name)
          return {
            name: section.name,
            text: section.text,
            ...source?.interpolate === undefined ? {} : { interpolate: source.interpolate }
          }
        }),
      contexts: described.contexts
        .filter((context) => context.enabled)
        .map((context) => {
          const source = contextByName.get(context.name)
          return {
            name: context.name,
            text: context.text,
            ...source?.interpolate === undefined ? {} : { interpolate: source.interpolate }
          }
        })
    }
    try {
      const byKey = new Map(described.messages.map((message) => [message.key ?? message.name, message]))
      const orderedKeys = agentId === null || agentId === undefined ? undefined : lastInjected.get(agentId)
      const messages = []
      const seen = new Set()
      const append = (message) => {
        if (message === undefined || message.enabled === false || seen.has(message.key ?? message.name)) return
        seen.add(message.key ?? message.name)
        messages.push({
          name: message.name,
          kind: message.kind,
          text: message.text,
          ...message.scopeLabel === undefined ? {} : { scopeLabel: message.scopeLabel }
        })
      }
      if (orderedKeys === undefined) {
        for (const message of described.messages) append(message)
      } else {
        for (const key of orderedKeys) append(byKey.get(key))
      }
      return {
        system: renderPrompt(effectiveAssembly),
        tools: described.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters
        })),
        context: joinContextSections(renderContextSections(effectiveAssembly)),
        messages,
        error: null
      }
    } catch (failure) {
      return {
        system: '',
        tools: [],
        context: '',
        messages: [],
        error: failure instanceof Error ? failure.message : String(failure)
      }
    }
  }

  /**
   * Merge the injected messages still visible in the Agent's session surface:
   * a resumed conversation already holds its skill catalog in the log, and its
   * producer will not publish it again until the catalog changes.
   */
  const rememberSessionMessages = async (agent) => {
    if (agent === undefined) return
    let changed = false
    try {
      for (const entry of readSurfaceMessages(ctx, agent, state)) {
        const next = knownEntry(entry.kind, entry.text, entry.scope)
        if (!sameKnown(state.known[entry.key], next)) {
          state.known[entry.key] = next
          changed = true
        }
      }
    } catch {
      // Reading a session while it appends is diagnostic only.
    }
    if (changed) await flush().catch(() => {})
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
    await rememberSessionMessages(agent)
    const scannedScope = agent === undefined ? undefined : sessionScopes(ctx, agent)?.scope
    const scope = scannedScope ?? (agent === undefined ? undefined : sessionCwd(ctx, agent))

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
      const messages = describeMessages(scope)
      return {
        ready: false,
        source,
        agentId: agentId ?? null,
        sections: [],
        contexts: [],
        tools: [],
        messages,
        preview: null,
        presets: await listPresets(),
        error
      }
    }
    const described = describe(assembly, source, error, scope)
    return {
      ready: true,
      agentId: agent?.id ?? agentId ?? null,
      ...described,
      preview: renderPreview(assembly, described, agent?.id ?? agentId),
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
    if (target === 'message'
      && (name === AGENT_INSTRUCTIONS_KIND || name.startsWith(`${AGENT_INSTRUCTIONS_KIND}:`))
      && !SCOPED_AGENT_INSTRUCTIONS_KEY.test(name)) {
      throw new Error('workspace rules must be saved for a specific workspace')
    }
    const map = target === 'section'
      ? 'sections'
      : target === 'context'
        ? 'contexts'
        : target === 'message'
          ? 'messages'
          : 'tools'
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
    const previous = state
    state = next
    promptRevision += 1
    try {
      await flush()
    } catch (failure) {
      state = previous
      throw failure
    }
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
