import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  MAX_COMMANDS,
  MAX_OUTPUT_CHARS,
  PROJECTION_KEY,
  STATE_VERSION,
  applyEvent,
  createTerminalPanelProjection,
  initialState,
  parseToolArguments,
  truncateOutput,
} from '../../packages/dsh-desktop-terminal-panel/projection.js'

const call = (seq, callId, args, name = 'bash') => ({
  type: 'tool/call',
  seq,
  data: { turn: 1, step: 1, callId, name, arguments: JSON.stringify(args) },
})

const result = (seq, callId, text, { isError = false, cwd } = {}) => ({
  type: 'tool/result',
  seq,
  data: {
    turn: 1,
    step: 1,
    message: {
      role: 'tool',
      source: { kind: 'tool', callId },
      toolCallId: callId,
      content: [{ type: 'text', text }],
      isError,
      id: `msg-${seq}`,
    },
    meta: cwd === undefined ? undefined : { cwd },
    sourceEventSeqs: [seq - 1],
  },
})

test('initial state and unrelated events keep the same reference', () => {
  const state = initialState()
  assert.deepEqual(state, { commands: [] })
  for (const event of [
    { type: 'user/message', data: {} },
    { type: 'tool/call', data: { callId: 'c1', name: 'read', arguments: '{}' } },
    null,
    undefined,
    'garbage',
  ]) {
    assert.equal(applyEvent(state, event), state)
  }
})

test('bash and pwsh tool calls create command entries', () => {
  let state = initialState()
  const bashArgs = {
    description: 'List files',
    command: 'ls -la',
    workdir: '/tmp',
    timeoutMs: 5000,
    runInBackground: true,
    sandboxPermissions: 'danger-full-access',
  }
  state = applyEvent(state, call(3, 'call-1', bashArgs))
  state = applyEvent(state, call(4, 'call-2', { command: 'Get-ChildItem' }, 'pwsh'))
  assert.equal(state.commands.length, 2)
  assert.deepEqual(state.commands[0], {
    id: 'call-1',
    tool: 'bash',
    command: 'ls -la',
    description: 'List files',
    workdir: '/tmp',
    timeoutMs: 5000,
    runInBackground: true,
    sandboxPermissions: 'danger-full-access',
    status: 'running',
    turn: 1,
    step: 1,
    callSeq: 3,
  })
  assert.equal(state.commands[1].tool, 'pwsh')
  assert.equal(state.commands[1].command, 'Get-ChildItem')
  assert.equal(state.commands[1].status, 'running')
})

test('bash snake_case background and sandbox arguments are accepted', () => {
  let state = initialState()
  state = applyEvent(state, call(7, 'call-snake', {
    description: 'Wake up',
    command: 'sleep 30',
    run_in_background: true,
    sandbox_permissions: 'require_escalated',
  }))
  assert.equal(state.commands[0].runInBackground, true)
  assert.equal(state.commands[0].sandboxPermissions, 'require_escalated')
})

test('invalid arguments never throw and keep a raw preview', () => {
  assert.deepEqual(parseToolArguments('{bad json'), { value: {}, raw: '{bad json' })
  assert.deepEqual(parseToolArguments('123'), { value: {}, raw: '123' })
  assert.deepEqual(parseToolArguments({ command: 'x' }), { value: { command: 'x' } })
  assert.deepEqual(parseToolArguments(undefined), { value: {} })

  let state = initialState()
  state = applyEvent(state, {
    type: 'tool/call',
    seq: 1,
    data: { turn: 1, step: 2, callId: 'broken', name: 'bash', arguments: '{oops' },
  })
  assert.equal(state.commands.length, 1)
  assert.equal(state.commands[0].command, '')
  assert.equal(state.commands[0].status, 'running')
  assert.equal(state.commands[0].rawArguments, '{oops')
  assert.equal(JSON.parse(JSON.stringify(state)).commands[0].rawArguments, '{oops')
})

test('non-object or oversized raw arguments are previewed and truncated', () => {
  const long = 'x'.repeat(500)
  const parsed = parseToolArguments(long)
  assert.equal(parsed.value.command, undefined)
  assert.ok(parsed.raw.length < long.length)
  assert.ok(parsed.raw.endsWith('…'))
})

test('duplicate callIds and missing callIds are ignored with reference stability', () => {
  let state = applyEvent(initialState(), call(1, 'dup', { command: 'echo 1' }))
  const same = applyEvent(state, call(2, 'dup', { command: 'echo 2' }))
  assert.equal(same, state)
  const noId = applyEvent(state, {
    type: 'tool/call',
    seq: 3,
    data: { name: 'bash', arguments: '{"command":"echo"}' },
  })
  assert.equal(noId, state)
})

test('job registered and settled events attach to the matching command', () => {
  let state = applyEvent(initialState(), call(1, 'call-a', { command: 'sleep 5', runInBackground: true }))
  state = applyEvent(applyEvent(state, call(2, 'call-b', { command: 'other' })), result(3, 'call-b', 'ok'))
  const registered = {
    type: 'job/registered',
    seq: 4,
    data: {
      jobId: 'job-1',
      owner: 'bash',
      kind: 'shell',
      label: 'sleep 5',
      startedAt: 1000,
      toolCall: { callId: 'call-a', rootCallId: 'call-a' },
      sandboxMode: 'sandbox',
    },
  }
  state = applyEvent(state, registered)
  const entry = state.commands.find(command => command.id === 'call-a')
  assert.equal(entry.jobId, 'job-1')
  assert.equal(entry.jobKind, 'shell')
  assert.equal(entry.jobStartedAt, 1000)
  assert.equal(entry.sandboxMode, 'sandbox')
  assert.equal(entry.status, 'running')

  // Replaying the same registration is a no-op with the same reference.
  assert.equal(applyEvent(state, registered), state)

  const settled = {
    type: 'job/settled',
    seq: 5,
    data: { jobId: 'job-1', finishedAt: 2000, status: 'completed', cause: 'exit', producerReported: true, detail: 'done', exitCode: 0 },
  }
  state = applyEvent(state, settled)
  const done = state.commands.find(command => command.id === 'call-a')
  assert.equal(done.jobStatus, 'completed')
  assert.equal(done.jobExitCode, 0)
  assert.equal(done.jobDetail, 'done')
  assert.equal(done.jobFinishedAt, 2000)
  assert.equal(done.status, 'running', 'command status is finalized by tool/result')
  assert.equal(applyEvent(state, settled), state)
})

test('job events also match through toolCall.rootCallId', () => {
  let state = applyEvent(initialState(), call(1, 'root-call', { command: 'echo hi' }))
  state = applyEvent(state, {
    type: 'job/registered',
    seq: 2,
    data: { jobId: 'job-root', owner: 'bash', kind: 'shell', label: 'x', startedAt: 1, toolCall: { callId: 'child-call', rootCallId: 'root-call' } },
  })
  assert.equal(state.commands[0].jobId, 'job-root')
  state = applyEvent(state, {
    type: 'job/settled',
    seq: 3,
    data: { jobId: 'job-root', finishedAt: 2, status: 'killed', cause: 'killed', producerReported: false },
  })
  assert.equal(state.commands[0].jobStatus, 'killed')
  assert.equal(state.commands[0].jobExitCode, undefined)
})

test('unknown job events are ignored with reference stability', () => {
  const state = applyEvent(initialState(), call(1, 'call-x', { command: 'echo' }))
  assert.equal(
    applyEvent(state, { type: 'job/registered', seq: 2, data: { jobId: 'nope', kind: 'shell', startedAt: 1, toolCall: { callId: 'other' } } }),
    state,
  )
  assert.equal(
    applyEvent(state, { type: 'job/settled', seq: 3, data: { jobId: 'nope', status: 'completed', finishedAt: 2 } }),
    state,
  )
})

test('tool/result concatenates text, records status, exit metadata and cwd', () => {
  let state = applyEvent(initialState(), call(1, 'c1', { command: 'ls' }))
  state = applyEvent(state, {
    type: 'tool/result',
    seq: 2,
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'tool',
        source: { kind: 'tool', callId: 'c1' },
        toolCallId: 'c1',
        content: [{ type: 'text', text: 'line one\n' }, { type: 'image', data: 'ignored' }, { type: 'text', text: 'line two' }],
        isError: false,
        id: 'm1',
      },
      meta: { cwd: '/repo' },
    },
  })
  let entry = state.commands[0]
  assert.equal(entry.status, 'completed')
  assert.equal(entry.output, 'line one\nline two')
  assert.equal(entry.isError, false)
  assert.equal(entry.cwd, '/repo')
  assert.equal(entry.finishedSeq, 2)
  assert.equal(entry.outputTruncated, undefined)

  // Replaying the identical result keeps the same reference.
  assert.equal(
    applyEvent(state, {
      type: 'tool/result',
      seq: 2,
      data: {
        message: {
          role: 'tool',
          source: { kind: 'tool', callId: 'c1' },
          toolCallId: 'c1',
          content: [{ type: 'text', text: 'line one\n' }, { type: 'text', text: 'line two' }],
          isError: false,
          id: 'm1',
        },
        meta: { cwd: '/repo' },
      },
    }),
    state,
  )

  state = applyEvent(applyEvent(state, call(3, 'c2', { command: 'false' })), result(4, 'c2', 'boom', { isError: true, cwd: '/tmp' }))
  entry = state.commands[1]
  assert.equal(entry.status, 'failed')
  assert.equal(entry.output, 'boom')
  assert.equal(entry.isError, true)
  assert.equal(entry.cwd, '/tmp')
})

test('tool/result matches through message.toolCallId when source lacks callId', () => {
  let state = applyEvent(initialState(), call(1, 'c9', { command: 'x' }))
  state = applyEvent(state, {
    type: 'tool/result',
    seq: 2,
    data: { message: { role: 'tool', source: { kind: 'other' }, toolCallId: 'c9', content: 'plain text', isError: false } },
  })
  assert.equal(state.commands[0].status, 'completed')
  assert.equal(state.commands[0].output, 'plain text')
})

test('tool/result for an unknown call is a no-op', () => {
  const state = applyEvent(initialState(), call(1, 'known', { command: 'x' }))
  assert.equal(applyEvent(state, result(2, 'unknown', 'text')), state)
})

test('output is capped with head and tail preserved', () => {
  const small = truncateOutput('short')
  assert.deepEqual(small, { text: 'short', truncated: false })

  const long = `HEAD-${'a'.repeat(MAX_OUTPUT_CHARS)}-TAIL`
  const capped = truncateOutput(long)
  assert.equal(capped.truncated, true)
  assert.ok(capped.text.startsWith('HEAD-'))
  assert.ok(capped.text.endsWith('-TAIL'))
  assert.match(capped.text, /chars truncated/)
  assert.ok(capped.text.length < MAX_OUTPUT_CHARS)

  let state = applyEvent(initialState(), call(1, 'big', { command: 'cat big' }))
  state = applyEvent(state, result(2, 'big', long))
  assert.equal(state.commands[0].outputTruncated, true)
  assert.ok(state.commands[0].output.length < MAX_OUTPUT_CHARS)
  assert.ok(state.commands[0].output.includes('chars truncated'))
  assert.equal(JSON.parse(JSON.stringify(state)).commands[0].output, state.commands[0].output)
})

test('history is capped while keeping running commands', () => {
  let state = initialState()
  for (let i = 0; i < MAX_COMMANDS + 5; i += 1) {
    state = applyEvent(state, result(1000 + i, 'never', 'x'))
    state = applyEvent(state, call(i, `c-${i}`, { command: `echo ${i}` }))
    state = applyEvent(state, result(i + 2000, `c-${i}`, `out-${i}`))
  }
  assert.equal(state.commands.length, MAX_COMMANDS)
  assert.equal(state.commands[0].id, `c-${MAX_COMMANDS + 5 - MAX_COMMANDS}`) // oldest 5 evicted
  assert.equal(state.commands[state.commands.length - 1].id, `c-${MAX_COMMANDS + 4}`)

  let mixed = applyEvent(initialState(), call(0, 'old-running', { command: 'sleep 999' }))
  for (let i = 1; i < MAX_COMMANDS + 3; i += 1) {
    mixed = applyEvent(mixed, call(i, `done-${i}`, { command: 'true' }))
    mixed = applyEvent(mixed, result(10000 + i, `done-${i}`, 'ok'))
  }
  assert.equal(mixed.commands.length, MAX_COMMANDS)
  assert.ok(mixed.commands.some(command => command.id === 'old-running'))
  assert.equal(mixed.commands[0].id, 'old-running')
  assert.ok(mixed.commands.every(command => command.id === 'old-running' || command.status === 'completed'))
})

test('all-running history is still bounded', () => {
  let state = initialState()
  for (let i = 0; i < MAX_COMMANDS + 3; i += 1) state = applyEvent(state, call(i, `run-${i}`, { command: 'x' }))
  assert.equal(state.commands.length, MAX_COMMANDS)
  assert.equal(state.commands[0].id, 'run-3')
})

test('late tool results update the existing command', () => {
  let state = applyEvent(initialState(), call(1, 'late', { command: 'long-task', runInBackground: true }))
  state = applyEvent(state, result(2, 'late', 'started in background'))
  assert.equal(state.commands[0].status, 'completed')
  state = applyEvent(state, result(3, 'late', 'final output'))
  assert.equal(state.commands.length, 1)
  assert.equal(state.commands[0].output, 'final output')
  assert.equal(state.commands[0].finishedSeq, 3)
  state = applyEvent(state, result(4, 'late', 'failed later', { isError: true }))
  assert.equal(state.commands[0].status, 'failed')
  assert.equal(state.commands[0].output, 'failed later')
})

test('projection definition matches the registry contract', () => {
  const definition = createTerminalPanelProjection()
  assert.equal(definition.key, PROJECTION_KEY)
  assert.equal(definition.key, 'desktopTerminalPanel')
  assert.equal(definition.stateVersion, STATE_VERSION)
  assert.equal(definition.wire.summary, false)
  assert.equal(typeof definition.init, 'function')
  assert.equal(definition.init().commands.length, 0)
  const state = applyEvent(definition.init(), call(1, 'c', { command: 'echo hi' }))
  assert.equal(definition.wire.view(state), state)
  assert.deepEqual(definition.stateSchema.parse(state), state)
  assert.deepEqual(definition.wire.viewSchema.parse(state), state)
})
