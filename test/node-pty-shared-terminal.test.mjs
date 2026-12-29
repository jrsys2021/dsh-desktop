import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { test } from 'vitest'
import { installSharedTerminal } from '../packages/dsh-desktop-terminal-panel/shared-terminal.js'

const require = createRequire(import.meta.url)
const pty = require('node-pty')
const { Terminal } = require('@xterm/headless')

class FakeTerminal {
  constructor({ name = 'bash', executable = '/bin/bash', args = ['--noprofile', '--norc'] } = {}) {
    this.info = {
      id: 'term-1',
      title: 'DSH shared terminal',
      shell: { name },
      cwd: os.tmpdir(),
      cols: 120,
      rows: 36,
      state: 'running',
      exitCode: null,
      origin: 'agent',
      control: 'agent',
      sandboxMode: 'danger-full-access',
    }
    this.pid = 0
    this.pty = pty.spawn(executable, args, {
      name: 'xterm-256color',
      cols: 120,
      rows: 36,
      cwd: os.tmpdir(),
      env: { ...process.env, TERM: 'xterm-256color' },
    })
    this.pid = this.pty.pid
    this.writes = []
    this.term = new Terminal({ cols: 120, rows: 36, scrollback: 0, allowProposedApi: true })
    this.term.onData((data) => { this.pty.write(data) })
    this.pending = Promise.resolve()
    this.pty.onData((data) => {
      this.pending = this.pending.then(() => new Promise((resolve) => { this.term.write(data, resolve) }))
    })
    this.pty.onExit(({ exitCode }) => { this.info = { ...this.info, state: 'exited', exitCode } })
  }

  lines() {
    const buffer = this.term.buffer.active
    const out = []
    for (let i = 0; i < buffer.length; i += 1) {
      const line = buffer.getLine(i)
      if (line === undefined) continue
      const text = line.translateToString(false)
      if (line.isWrapped && out.length > 0) out[out.length - 1] += text
      else {
        if (out.length > 0) out[out.length - 1] = out[out.length - 1].trimEnd()
        out.push(text)
      }
    }
    if (out.length > 0) out[out.length - 1] = out[out.length - 1].trimEnd()
    while (out.length > 0 && out[out.length - 1] === '') out.pop()
    return out
  }

  read() {
    const lines = this.lines()
    return { text: lines.join('\n'), totalLines: lines.length, lineBegin: 0, lineEnd: lines.length, truncated: false }
  }

  async drain() { await this.pending }
  async write(data) {
    this.writes.push(data)
    this.pty.write(data)
  }
  async inspectForeground() { return { processGroupId: this.pid, inputWaiting: true } }
  async close() {
    try { this.pty.kill() } catch { /* already gone */ }
    this.info = { ...this.info, state: 'exited' }
  }
  async signal() {}
  release() { this.info = { ...this.info, agentReleased: true } }
}

const runnable = process.platform !== 'win32' && existsSync('/bin/bash')
const testIfBash = runnable ? test : test.skip

function hasPwsh() {
  if (process.platform === 'win32') return false
  try {
    execFileSync('pwsh', ['-NoLogo', '-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore', timeout: 15_000 })
    return true
  } catch {
    return false
  }
}

function makeContext(terminalOptions) {
  const terminals = []
  const services = {
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    terminalController: {
      openForAgent: async () => {
        const terminal = new FakeTerminal(terminalOptions)
        terminals.push(terminal)
        return terminal
      },
    },
    shell: { resolve: (args) => ({ timeoutMs: args.timeoutMs ?? 5000 }) },
    workingDirectory: { ensure: async () => os.tmpdir() },
  }
  let listener
  const ctx = {
    get(name) { return services[name] ?? this[name] },
    on(name, fn) { if (name === 'tools/execute') listener = fn; return () => {} },
  }
  const dispose = installSharedTerminal(ctx)
  const run = (name, command, extra = {}) => listener({
    name,
    arguments: { command, ...extra },
    agent: { id: 'session-1', session: {} },
    signal: extra.signal ?? new AbortController().signal,
  }, async () => { throw new Error('next should not be called') })
  return { run, dispose, terminals }
}

testIfBash('shared terminal: command output, cwd, timeout, serial queue and recreation', async () => {
  const { run, dispose, terminals } = makeContext()
  const bash = (command, extra = {}) => run('bash', command, extra)

  try {
    let result = await bash("printf 'hello\\n'; echo err >&2; printf 'world'")
    assert.equal(result.isError, false)
    assert.equal(result.value.exitCode, 0)
    assert.equal(result.value.stdout.text, 'hello\nerr\nworld')
    assert.doesNotMatch(result.value.stdout.text, /__DSH_SHARED|stty/)
    assert.ok(terminals[0].writes.every(data => Buffer.byteLength(data) <= 1024))

    result = await bash('echo one\necho two')
    assert.equal(result.value.exitCode, 0)
    assert.match(result.value.stdout.text, /one\s*\ntwo/)

    result = await bash('pwd')
    assert.equal(result.value.exitCode, 0)
    assert.equal(result.value.cwd, os.tmpdir())

    result = await bash('pwd', { workdir: '/' })
    assert.equal(result.value.exitCode, 0)
    assert.equal(result.value.cwd, '/')
    assert.equal(result.value.stdout.text.trim(), '/')

    result = await bash('pwd')
    assert.equal(result.value.cwd, '/')
    assert.equal(result.value.stdout.text.trim(), '/')

    result = await bash("printf 'x'; nosuchcommand_xyz")
    assert.equal(result.value.exitCode, 127)

    const started = Date.now()
    result = await bash('sleep 5', { timeoutMs: 300 })
    assert.equal(result.value.timedOut, true)
    assert.ok(Date.now() - started < 2500)
    result = await bash('echo after-timeout')
    assert.equal(result.value.exitCode, 0)
    assert.match(result.value.stdout.text, /after-timeout/)

    const concurrent = await Promise.all([bash('sleep 0.2; echo first'), bash('echo second')])
    assert.match(concurrent[0].value.stdout.text, /first/)
    assert.match(concurrent[1].value.stdout.text, /second/)

    const beforeExit = terminals.length
    result = await bash('exit 7')
    assert.equal(result.value.exitCode, 7)
    result = await bash('echo recreated')
    assert.equal(result.value.exitCode, 0)
    assert.match(result.value.stdout.text, /recreated/)
    assert.equal(terminals.length, beforeExit + 1)
  } finally {
    dispose()
    for (const terminal of terminals) {
      try { terminal.pty.kill() } catch { /* already gone */ }
    }
  }
})

const testIfPwsh = hasPwsh() ? test : test.skip

testIfPwsh('shared terminal: PowerShell commands are inserted at the prompt without wrapper noise', async () => {
  const { run, dispose, terminals } = makeContext({
    name: 'pwsh',
    executable: 'pwsh',
    args: ['-NoLogo', '-NoProfile'],
  })
  const pwsh = (command, extra = {}) => run('pwsh', command, extra)

  try {
    let result = await pwsh("Write-Output 'hello'; Write-Output 'world'")
    assert.equal(result.value.exitCode, 0)
    assert.equal(result.value.stdout.text, "hello\nworld\n")
    assert.ok(terminals[0].writes.every(data => Buffer.byteLength(data) <= 1024))
    const screen = terminals[0].lines().join('\n')
    assert.doesNotMatch(screen, /__dshSharedRun|LASTEXITCODE = 0|ConvertFrom-Json/)
    assert.match(screen, /dsh> Write-Output 'hello'; Write-Output 'world'/)

    result = await pwsh("Write-Output 'one'\nWrite-Output 'two'")
    assert.equal(result.value.exitCode, 0)
    assert.equal(result.value.stdout.text, 'one\ntwo\n')

    result = await pwsh("Write-Output 'x'; exit 7")
    assert.equal(result.value.exitCode, 7)
    result = await pwsh("Write-Output 'recreated'")
    assert.equal(result.value.exitCode, 0)
    assert.equal(result.value.stdout.text, 'recreated\n')
    assert.ok(terminals.length >= 2)

    const started = Date.now()
    result = await pwsh('Start-Sleep -Seconds 5', { timeoutMs: 500 })
    assert.equal(result.value.timedOut, true)
    assert.ok(Date.now() - started < 5000)
    result = await pwsh("Write-Output 'after-timeout'")
    assert.equal(result.value.exitCode, 0)
    assert.equal(result.value.stdout.text, 'after-timeout\n')
  } finally {
    dispose()
    for (const terminal of terminals) {
      try { terminal.pty.kill() } catch { /* already gone */ }
    }
  }
})
