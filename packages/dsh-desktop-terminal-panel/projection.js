/**
 * Pure session projection for the terminal panel.
 *
 * The projection only derives state from existing session events; it never
 * appends events and never executes commands. Model shell commands keep
 * running through the built-in bash/pwsh tools and job registry.
 */

export const PROJECTION_KEY = 'desktopTerminalPanel'
export const STATE_VERSION = 1
export const MAX_COMMANDS = 80
export const MAX_OUTPUT_CHARS = 32768
const OUTPUT_HEAD_CHARS = 16384
const OUTPUT_TAIL_CHARS = 8192
const RAW_ARGUMENTS_PREVIEW = 200

/** Minimal schema accepted by the session projection registry (only parse is used at runtime). */
const passthroughSchema = {
  parse(value) {
    return value
  },
}

/** @returns {{ commands: import('./projection.js').TerminalPanelCommand[] }} */
export function initialState() {
  return { commands: [] }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function preview(value) {
  const text = String(value)
  return text.length > RAW_ARGUMENTS_PREVIEW ? `${text.slice(0, RAW_ARGUMENTS_PREVIEW)}…` : text
}

/**
 * Cap command output while keeping its beginning and end. The returned text
 * is always shorter than MAX_OUTPUT_CHARS.
 * @param {string} text
 * @returns {{ text: string, truncated: boolean }}
 */
export function truncateOutput(text) {
  if (typeof text !== 'string') return { text: '', truncated: false }
  if (text.length <= MAX_OUTPUT_CHARS) return { text, truncated: false }
  const omitted = text.length - OUTPUT_HEAD_CHARS - OUTPUT_TAIL_CHARS
  const marker = `\n…[${omitted} chars truncated]…\n`
  return {
    text: `${text.slice(0, OUTPUT_HEAD_CHARS)}${marker}${text.slice(-OUTPUT_TAIL_CHARS)}`,
    truncated: true,
  }
}

/**
 * Parse tool arguments without ever throwing. Invalid JSON keeps a short raw
 * preview so the command still appears as a failed/empty entry.
 * @param {unknown} input
 * @returns {{ value: Record<string, unknown>, raw?: string }}
 */
export function parseToolArguments(input) {
  if (isRecord(input)) return { value: input }
  if (typeof input === 'string') {
    try {
      const parsed = JSON.parse(input)
      if (isRecord(parsed)) return { value: parsed }
      return { value: {}, raw: preview(input) }
    } catch {
      return { value: {}, raw: preview(input) }
    }
  }
  if (input === undefined || input === null) return { value: {} }
  return { value: {}, raw: preview(input) }
}

function buildCommandEntry(event) {
  const data = isRecord(event.data) ? event.data : {}
  const tool = data.name
  if (tool !== 'bash' && tool !== 'pwsh') return undefined
  const callId = nonEmptyString(data.callId)
  if (callId === undefined) return undefined

  const { value: args, raw } = parseToolArguments(data.arguments)
  /** @type {import('./projection.js').TerminalPanelCommand} */
  const entry = {
    id: callId,
    tool,
    command: typeof args.command === 'string' ? args.command : '',
    status: 'running',
  }
  const description = nonEmptyString(args.description)
  if (description !== undefined) entry.description = description
  const workdir = nonEmptyString(args.workdir)
  if (workdir !== undefined) entry.workdir = workdir
  const runInBackground = typeof args.runInBackground === 'boolean'
    ? args.runInBackground
    : typeof args.run_in_background === 'boolean' ? args.run_in_background : undefined
  if (runInBackground !== undefined) entry.runInBackground = runInBackground
  const timeoutMs = finiteNumber(args.timeoutMs)
  if (timeoutMs !== undefined) entry.timeoutMs = timeoutMs
  const sandboxPermissions = typeof args.sandboxPermissions === 'string' || typeof args.sandboxPermissions === 'boolean'
    ? args.sandboxPermissions
    : typeof args.sandbox_permissions === 'string' || typeof args.sandbox_permissions === 'boolean'
      ? args.sandbox_permissions
      : undefined
  if (sandboxPermissions !== undefined) {
    entry.sandboxPermissions = sandboxPermissions
  }
  if (raw !== undefined) entry.rawArguments = raw
  const turn = finiteNumber(data.turn)
  if (turn !== undefined) entry.turn = turn
  const step = finiteNumber(data.step)
  if (step !== undefined) entry.step = step
  const seq = finiteNumber(event.seq)
  if (seq !== undefined) entry.callSeq = seq
  return entry
}

function capHistory(commands) {
  if (commands.length <= MAX_COMMANDS) return commands
  const next = commands.slice()
  while (next.length > MAX_COMMANDS) {
    const evict = next.findIndex(command => command.status !== 'running')
    if (evict === -1) next.shift()
    else next.splice(evict, 1)
  }
  return next
}

function appendCommand(state, entry) {
  if (state.commands.some(command => command.id === entry.id)) return state
  const commands = capHistory([...state.commands, entry])
  return { commands }
}

function updateCommandAt(state, index, patch) {
  const entry = state.commands[index]
  let changed = false
  for (const [key, value] of Object.entries(patch)) {
    if (entry[key] !== value) {
      changed = true
      break
    }
  }
  if (!changed) return state
  const next = state.commands.slice()
  next[index] = { ...entry, ...patch }
  return { commands: next }
}

function findIndexById(commands, id) {
  return typeof id === 'string' ? commands.findIndex(command => command.id === id) : -1
}

function findJobIndex(commands, data) {
  const jobId = nonEmptyString(data.jobId)
  if (jobId !== undefined) {
    const byJob = commands.findIndex(command => command.jobId === jobId)
    if (byJob !== -1) return byJob
  }
  const toolCall = isRecord(data.toolCall) ? data.toolCall : {}
  const byCall = findIndexById(commands, nonEmptyString(toolCall.callId))
  if (byCall !== -1) return byCall
  return findIndexById(commands, nonEmptyString(toolCall.rootCallId))
}

function applyJobRegistered(state, data) {
  const index = findJobIndex(state.commands, data)
  if (index === -1) return state
  const jobId = nonEmptyString(data.jobId)
  if (jobId === undefined) return state
  /** @type {Partial<import('./projection.js').TerminalPanelCommand>} */
  const patch = { jobId }
  const jobKind = nonEmptyString(data.kind)
  if (jobKind !== undefined) patch.jobKind = jobKind
  const jobStartedAt = finiteNumber(data.startedAt)
  if (jobStartedAt !== undefined) patch.jobStartedAt = jobStartedAt
  const sandboxMode = nonEmptyString(data.sandboxMode)
  if (sandboxMode !== undefined) patch.sandboxMode = sandboxMode
  return updateCommandAt(state, index, patch)
}

function applyJobSettled(state, data) {
  const index = findJobIndex(state.commands, data)
  if (index === -1) return state
  /** @type {Partial<import('./projection.js').TerminalPanelCommand>} */
  const patch = {}
  if (data.status === 'completed' || data.status === 'killed' || data.status === 'failed') {
    patch.jobStatus = data.status
  }
  const exitCode = finiteNumber(data.exitCode)
  if (exitCode !== undefined) patch.jobExitCode = exitCode
  const detail = nonEmptyString(data.detail)
  if (detail !== undefined) patch.jobDetail = detail
  const finishedAt = finiteNumber(data.finishedAt)
  if (finishedAt !== undefined) patch.jobFinishedAt = finishedAt
  if (Object.keys(patch).length === 0) return state
  return updateCommandAt(state, index, patch)
}

function resultCallId(data) {
  const message = isRecord(data.message) ? data.message : undefined
  if (message !== undefined) {
    const source = isRecord(message.source) ? message.source : undefined
    if (source !== undefined && source.kind === 'tool') {
      const fromSource = nonEmptyString(source.callId)
      if (fromSource !== undefined) return fromSource
    }
    const fromMessage = nonEmptyString(message.toolCallId)
    if (fromMessage !== undefined) return fromMessage
  }
  return nonEmptyString(data.callId)
}

function resultOutput(message) {
  if (!isRecord(message)) return ''
  if (typeof message.content === 'string') return message.content
  if (!Array.isArray(message.content)) return ''
  let text = ''
  for (const item of message.content) {
    if (isRecord(item) && item.type === 'text' && typeof item.text === 'string') text += item.text
  }
  return text
}

function applyToolResult(state, data, event) {
  const callId = resultCallId(data)
  const index = findIndexById(state.commands, callId)
  if (index === -1) return state
  const message = isRecord(data.message) ? data.message : undefined
  const { text, truncated } = truncateOutput(resultOutput(message))
  /** @type {Partial<import('./projection.js').TerminalPanelCommand>} */
  const patch = {
    status: message?.isError === true ? 'failed' : 'completed',
    output: text,
  }
  if (truncated) patch.outputTruncated = true
  if (isRecord(message) && typeof message.isError === 'boolean') patch.isError = message.isError
  const meta = isRecord(data.meta) ? data.meta : undefined
  const cwd = meta !== undefined ? nonEmptyString(meta.cwd) : undefined
  if (cwd !== undefined) patch.cwd = cwd
  const seq = finiteNumber(event.seq)
  if (seq !== undefined) patch.finishedSeq = seq
  return updateCommandAt(state, index, patch)
}

/**
 * Pure synchronous fold over committed session events. Unrelated events
 * return the exact same state reference.
 * @param {{ commands: import('./projection.js').TerminalPanelCommand[] }} state
 * @param {{ type?: string, data?: unknown, seq?: number }} event
 */
export function applyEvent(state, event) {
  if (!isRecord(state) || !Array.isArray(state.commands)) state = initialState()
  if (!isRecord(event)) return state
  const data = isRecord(event.data) ? event.data : {}
  switch (event.type) {
    case 'tool/call': {
      const entry = buildCommandEntry(event)
      return entry === undefined ? state : appendCommand(state, entry)
    }
    case 'job/registered':
      return applyJobRegistered(state, data)
    case 'job/settled':
      return applyJobSettled(state, data)
    case 'tool/result':
      return applyToolResult(state, data, event)
    default:
      return state
  }
}

/** Build the ProjectionDefinition registered on ctx.sessionProjections. */
export function createTerminalPanelProjection() {
  return {
    key: PROJECTION_KEY,
    stateVersion: STATE_VERSION,
    stateSchema: passthroughSchema,
    init: () => initialState(),
    apply: applyEvent,
    wire: {
      viewSchema: passthroughSchema,
      view: state => state,
      summary: false,
    },
  }
}
