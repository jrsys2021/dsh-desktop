/**
 * Runs the Session's bash/pwsh tool calls through one shared Agent terminal so
 * the person and the model use the same interactive shell.
 *
 * The terminal is created through the Host terminal controller, which also
 * makes it visible in every watching sidebar. Commands are serialized per
 * Session; a person's typed input takes control (the model waits), and the
 * person hands control back from the terminal UI.
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const SHARED_TERMINAL_TITLE = 'DSH shared terminal'
export const MAX_OUTPUT_CHARS = 32_000
const PROMPT_TEXT = 'dsh> '
const PROMPT_TEXTS = ['dsh> ', 'dsh>']
// Markers are encoded as zero-width characters so they occupy no terminal
// columns or rows and stay out of the visible command history.
const ZERO_BITS = ['\u200b', '\u200c', '\u200d', '\u2060']
const ZERO_START_PREFIX = '\u2061'
const ZERO_FINISH_PREFIX = '\u2063'
const ZERO_SUFFIX = '\u2062'
const ZERO_ALPHABET = new Set(ZERO_BITS)
const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()
const POLL_MS = 30
const SETTLE_MS = 800

function markerToken(prefix) {
  return `${prefix}-${randomUUID().replaceAll('-', '').slice(0, 12)}`
}

/** @param {string} payload */
function encodeZeroMarker(payload) {
  let out = ''
  for (const byte of textEncoder.encode(payload)) {
    out += ZERO_BITS[(byte >> 6) & 3] + ZERO_BITS[(byte >> 4) & 3] + ZERO_BITS[(byte >> 2) & 3] + ZERO_BITS[byte & 3]
  }
  return out
}

/** @param {string} bits */
function decodeZeroBits(bits) {
  if (bits.length === 0 || bits.length % 4 !== 0) return undefined
  const bytes = new Uint8Array(bits.length / 4)
  for (let i = 0; i < bits.length; i += 4) {
    let value = 0
    for (let j = 0; j < 4; j += 1) {
      const index = ZERO_BITS.indexOf(bits[i + j])
      if (index < 0) return undefined
      value = (value << 2) | index
    }
    bytes[i / 4] = value
  }
  return textDecoder.decode(bytes)
}

/** @param {string} token */
function startMarker(token) {
  return `${ZERO_START_PREFIX}${encodeZeroMarker(token)}${ZERO_SUFFIX}`
}

/** @param {string} text @param {string} token */
function findStartMarker(text, token) {
  const marker = startMarker(token)
  const index = text.lastIndexOf(marker)
  if (index < 0) return undefined
  return { index, end: index + marker.length }
}

/** @param {string} text @param {string} token */
function findFinishMarker(text, token) {
  const prefix = `${ZERO_FINISH_PREFIX}${encodeZeroMarker(`${token}|`)}`
  const index = text.lastIndexOf(prefix)
  if (index < 0) return undefined
  let end = index + prefix.length
  let bits = ''
  while (end < text.length && ZERO_ALPHABET.has(text[end])) {
    bits += text[end]
    end += 1
  }
  if (text[end] !== ZERO_SUFFIX) return undefined
  const rest = decodeZeroBits(bits)
  if (rest === undefined) return undefined
  const separator = rest.indexOf('|')
  const exitText = separator < 0 ? rest : rest.slice(0, separator)
  if (!/^-?\d+$/.test(exitText)) return undefined
  return {
    index,
    end: end + 1,
    exitCode: Number.parseInt(exitText, 10),
    cwd: separator < 0 ? undefined : rest.slice(separator + 1),
  }
}

/** @param {number} ms */
function sleep(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

/** @param {AbortSignal} signal */
function throwIfAborted(signal) {
  if (!signal.aborted) return
  if (signal.reason !== undefined) throw signal.reason
  const error = new Error('The tool call was aborted')
  error.name = 'AbortError'
  throw error
}

/** @param {import('@deepseek-ai/cordis').Context} ctx @param {string} name */
function service(ctx, name) {
  try {
    const value = typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]
    if (value !== undefined) return value
  } catch {
    // Service lookup can fail before the composition finishes; treat it as absent.
  }
  try {
    if (name === 'sandboxPolicy') return ctx.sandboxPolicy
    if (name === 'terminalController') return ctx.terminalController
    if (name === 'shell') return ctx.shell
    if (name === 'workingDirectory') return ctx.workingDirectory
  } catch {
    // Ignore property access failures on incomplete contexts.
  }
  return undefined
}

/** @param {import('@deepseek-ai/cordis').Context} ctx */
export function supportsSharedTerminal(ctx, exec) {
  if (service(ctx, 'terminalController') === undefined) return false
  if (service(ctx, 'sandboxPolicy') !== undefined) return true
  try {
    return exec?.agent?.ctx?.get?.('sandboxPolicy') !== undefined
  } catch {
    return false
  }
}

/** Quote a value for bash $'...' syntax. */
export function quoteForBash(value) {
  return `$'${String(value)
    .replaceAll('\\', '\\\\')
    .replaceAll("'", "\\'")
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n')}'`
}

/** Quote a literal for a PowerShell single-quoted string. */
export function quoteForPwsh(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

/** @param {string} text @param {number} max */
function tailText(text, max) {
  if (text.length <= max) return { text, truncated: false }
  let start = text.length - max
  const code = text.charCodeAt(start)
  if (code >= 0xdc00 && code <= 0xdfff) start += 1
  return { text: start >= text.length ? '' : text.slice(start), truncated: true }
}

/** Read all retained rendered lines from the terminal's current screen. */
async function readScreenLines(terminal) {
  if (typeof terminal.read === 'function') {
    const page = terminal.read({ offset: 0, count: 1_000_000, maxBytes: 4_000_000 })
    const text = typeof page?.text === 'string' ? page.text : ''
    return text.length === 0 ? [] : text.split('\n')
  }
  const fallback = terminal.mark()
  try {
    return [...fallback.lines().lines]
  } finally {
    fallback.dispose()
  }
}

async function tryReadScreenLines(terminal) {
  try {
    return await readScreenLines(terminal)
  } catch {
    return []
  }
}

/** Find the last finish marker for one command token in rendered screen lines. */
export function parseFinishMarker(lines, token) {
  const text = lines.join('\n')
  const parsed = findFinishMarker(text, token)
  if (parsed === undefined) return undefined
  return { ...parsed, before: text.slice(0, parsed.index) }
}

/**
 * Extract the output of one tokenized command, tolerating a missing finish
 * marker. PowerShell inserts the command into PSReadLine, so the echoed command
 * itself follows the start marker and must be removed here.
 */
export function extractCommandOutput(lines, token, display, command = '', echoCommand = false) {
  const text = lines.join('\n')
  const finish = findFinishMarker(text, token)
  const body = finish === undefined ? text : text.slice(0, finish.index)
  if (echoCommand) {
    const echoed = renderPwshCommand(command)
    const echoedIndex = body.lastIndexOf(echoed)
    if (echoedIndex >= 0) {
      let output = body.slice(echoedIndex + echoed.length)
      if (output.startsWith('\n')) output = output.slice(1)
      return trimRenderedPrompt(output)
    }
    const promptIndex = body.lastIndexOf('dsh> ')
    if (promptIndex >= 0) {
      return trimRenderedPrompt(stripCommandEcho(body.slice(promptIndex + 'dsh> '.length), command))
    }
    return trimRenderedPrompt(body)
  }
  const start = findStartMarker(body, token)
  if (start !== undefined) {
    let output = body.slice(start.end)
    if (output.startsWith('\n')) output = output.slice(1)
    return trimRenderedPrompt(output)
  }
  const fallback = stripDisplayedCommand(body, display, command)
  return trimRenderedPrompt(fallback)
}

function renderPwshCommand(command) {
  const lines = String(command).replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n')
  return lines.map((line, index) => `${index === 0 ? 'dsh> ' : '>> '}${line}`).join('\n')
}

/** Rendered lines are end-trimmed, so the prompt may arrive without its trailing space. */
function trimRenderedPrompt(text) {
  for (const prompt of PROMPT_TEXTS) {
    if (text.endsWith(prompt)) return text.slice(0, -prompt.length)
  }
  return text
}

function stripCommandEcho(body, command) {
  const lines = String(command).replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n')
  let rest = body
  for (let index = 0; index < lines.length; index += 1) {
    if (index > 0) {
      if (rest.startsWith('>> ')) rest = rest.slice(3)
      else if (rest.startsWith('... ')) rest = rest.slice(4)
    }
    if (!rest.startsWith(lines[index])) break
    rest = rest.slice(lines[index].length)
    if (rest.startsWith('\n')) rest = rest.slice(1)
  }
  return rest
}

/** Remove the visible command echo (and any PowerShell wrapper echo) from the captured body. */
export function stripDisplayedCommand(body, display, command = '') {
  if (body.startsWith(display)) {
    const rest = body.slice(display.length)
    return rest.startsWith('\n') ? rest.slice(1) : rest
  }
  const index = body.lastIndexOf(display)
  if (index >= 0) {
    const rest = body.slice(index + display.length)
    return rest.startsWith('\n') ? rest.slice(1) : rest
  }
  if (command.length > 0) {
    const newline = body.indexOf('\n')
    const firstLine = newline < 0 ? body : body.slice(0, newline)
    if (firstLine.includes(command)) return newline < 0 ? '' : body.slice(newline + 1)
  }
  return body
}

function bashPromptHook() {
  const z = [
    `__dsh_z0=$'${ZERO_BITS[0]}'; __dsh_z1=$'${ZERO_BITS[1]}'; __dsh_z2=$'${ZERO_BITS[2]}'; __dsh_z3=$'${ZERO_BITS[3]}'`,
    `__dsh_zs=$'${ZERO_SUFFIX}'; __dsh_fp=$'${ZERO_FINISH_PREFIX}'`,
    '__dsh_shared_encode(){ local LC_ALL=C __s="$1" __out= __i __c __ch; local -a __z=("$__dsh_z0" "$__dsh_z1" "$__dsh_z2" "$__dsh_z3"); for ((__i=0;__i<${#__s};__i++)); do __ch="${__s:__i:1}"; if [ "$__ch" = "\'" ]; then __c=39; else printf -v __c \'%d\' "\'$__ch"; fi; [ "$__c" -lt 0 ] && __c=$((__c+256)); __out+="${__z[(__c>>6)&3]}${__z[(__c>>4)&3]}${__z[(__c>>2)&3]}${__z[__c&3]}"; done; printf \'%s\' "$__out"; }',
    '__dsh_shared_prompt(){ local __code=$? __payload; printf \'dsh> \'; if [ "${__dsh_shared_pending:-0}" = 1 ]; then __payload="${__dsh_shared_token}|${__code}"; if [ "$PWD" != "${__dsh_shared_cwd:-}" ]; then __payload="${__payload}|$PWD"; __dsh_shared_cwd="$PWD"; fi; printf \'%s%s%s\' "$__dsh_fp" "$(__dsh_shared_encode "$__payload")" "$__dsh_zs"; __dsh_shared_pending=0; __dsh_shared_token=; fi; }',
    'PROMPT_COMMAND="__dsh_shared_prompt"; PS1=',
    '__dsh_arm(){ stty -echo; __dsh_shared_token="$1"; __dsh_shared_pending=1; }',
    'HISTCONTROL="${HISTCONTROL:+$HISTCONTROL:}ignorespace"',
  ]
  return z
}

function pwshPromptHook() {
  const z = [
    '$global:__dshZ=@([char]0x200b,[char]0x200c,[char]0x200d,[char]0x2060); $global:__dshS=[string][char]0x2062; $global:__dshSP=[string][char]0x2061; $global:__dshFP=[string][char]0x2063',
    'function global:__dshEncode([string]$s){$b=[Text.Encoding]::UTF8.GetBytes($s);$o=[Text.StringBuilder]::new();foreach($x in $b){[void]$o.Append($global:__dshZ[($x -shr 6) -band 3]);[void]$o.Append($global:__dshZ[($x -shr 4) -band 3]);[void]$o.Append($global:__dshZ[($x -shr 2) -band 3]);[void]$o.Append($global:__dshZ[$x -band 3])};$o.ToString()}',
    '$global:__dshSharedCwd=(Get-Location).Path',
    'function global:prompt{$s=if($?){0}elseif($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0){$LASTEXITCODE}else{1}; $n=(Get-Location).Path; if($global:__dshSharedPending){$p=[string]$global:__dshSharedToken+\'|\'+[string]$s; if($n -ne $global:__dshSharedCwd){$p+=\'|\'+$n}; [Console]::Write($global:__dshFP+(__dshEncode $p)+$global:__dshS); $global:__dshSharedPending=$false; $global:__dshSharedToken=$null}; $global:__dshSharedCwd=$n; return \'dsh> \'}',
    'function global:__dshSharedRun{ $j=Get-Content -LiteralPath $global:__dshQueue -Raw -Encoding UTF8 | ConvertFrom-Json; $global:__dshSharedToken=[string]$j.token; $global:__dshSharedPending=$true; $global:LASTEXITCODE=0; [Microsoft.PowerShell.PSConsoleReadLine]::RevertLine(); [Microsoft.PowerShell.PSConsoleReadLine]::Insert([string]$j.command); [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine() }',
    'Set-PSReadLineKeyHandler -Key Ctrl+g -ScriptBlock { __dshSharedRun }',
  ]
  return z
}

/**
 * Feed startup commands one short line at a time. macOS caps canonical input
 * lines at 1024 bytes until the shell switches the pty to raw mode, so joining
 * the whole prompt hook into one long line drops startup input there.
 */
async function writeSetupLines(terminal, lines, ending) {
  for (const line of lines) await terminal.write(`${line}${ending}`)
}

function bashCommandLine(command, display, token) {
  const start = encodeZeroMarker(token)
  return ` stty echo; printf '\\033[2A\\033[J\\r%s' ${quoteForBash(display)}; printf '%s%s%s' ${quoteForBash(ZERO_START_PREFIX)} ${quoteForBash(start)} ${quoteForBash(ZERO_SUFFIX)}; printf '\\n'; history -s ${quoteForBash(command)}; __dsh_shared_token=${quoteForBash(token)}; __dsh_shared_pending=1; eval -- ${quoteForBash(command)}`
}

/**
 * Wait for a finish marker. Timeout accounting pauses while the person owns
 * the terminal; caller cancellation always settles the wait.
 */
async function waitForMarker(terminal, token, { timeoutMs, signal, settle = false }) {
  let remaining = timeoutMs
  let last = Date.now()
  let lines = []
  for (;;) {
    if (!settle && signal?.aborted === true) return { reason: 'aborted', lines }
    await sleep(POLL_MS)
    const now = Date.now()
    const info = terminal.info
    if (settle || info.control === 'agent') remaining -= Math.max(0, now - last)
    last = now
    try {
      await terminal.drain()
    } catch {
      // A closed terminal cannot drain; report it as exited below.
    }
    try {
      lines = await readScreenLines(terminal)
    } catch {
      lines = []
    }
    const parsed = parseFinishMarker(lines, token)
    if (parsed !== undefined) return { reason: 'done', parsed, lines }
    const current = terminal.info
    if (current.state !== 'running') return { reason: 'exited', lines }
    if (!settle && signal?.aborted === true) return { reason: 'aborted', lines }
    if (remaining <= 0 && (settle || current.control === 'agent')) return { reason: 'timeout', lines }
  }
}

async function terminalAlive(terminal) {
  return terminal.info.state === 'running'
}

async function closeTerminalQuietly(terminal) {
  try {
    if (terminal.info.control === 'agent') await terminal.close()
  } catch {
    // The terminal may already have ended; closing is best-effort cleanup.
  }
}

async function waitForAgentControl(terminal, signal) {
  for (;;) {
    throwIfAborted(signal)
    const info = terminal.info
    if (info.state !== 'running') return false
    if (info.control === 'agent') return true
    await sleep(50)
  }
}

async function waitForShellReady(terminal, signal, state) {
  const deadline = Date.now() + 8000
  for (;;) {
    throwIfAborted(signal)
    if (terminal.info.state !== 'running') return false
    let foreground
    try {
      foreground = await terminal.inspectForeground()
    } catch {
      return true
    }
    if (foreground === undefined) return true
    // Confined terminals may lead through a sandbox wrapper, so the shell's
    // process group is learned from its first idle foreground observation
    // rather than assumed to equal the top-level terminal pid.
    if (state.shellPgid === undefined) {
      if (foreground.inputWaiting) {
        state.shellPgid = foreground.processGroupId
        return true
      }
      if (foreground.processGroupId === terminal.pid) {
        if (Date.now() >= deadline) {
          state.shellPgid = foreground.processGroupId
          return true
        }
        await sleep(40)
        continue
      }
      if (Date.now() >= deadline) return false
      await sleep(60)
      continue
    }
    if (foreground.processGroupId === state.shellPgid) {
      if (foreground.inputWaiting) return true
      if (Date.now() >= deadline) return true
      await sleep(40)
      continue
    }
    if (Date.now() >= deadline) return false
    await sleep(60)
  }
}

async function setupBash(terminal, signal) {
  if (!/bash/i.test(terminal.info.shell?.name ?? 'bash')) {
    throw new Error('The shared terminal requires bash for bash tool calls.')
  }
  // Install the hidden prompt hook first (these lines are echoed), then turn
  // echo off and clear the brand-new screen so the setup echo is not left in
  // the shared terminal's history.
  const token = markerToken('setup')
  await writeSetupLines(terminal, [
    ...bashPromptHook(),
    `__dsh_shared_cwd=$PWD; __dsh_shared_token=${quoteForBash(token)}; __dsh_shared_pending=1; history -d -1 2>/dev/null || true`,
  ], '\n')
  const result = await waitForMarker(terminal, token, { timeoutMs: 15_000, signal })
  if (result.reason === 'exited') throw new Error('The shared bash terminal exited during startup.')
  if (result.reason === 'aborted') throwIfAborted(signal)
  if (result.reason === 'timeout') throw new Error('The shared bash terminal did not become ready within 15000ms.')
  // The setup line was echoed with echo on. Clear the brand-new screen; no
  // finish marker is pending, so the next prompt starts at the top cleanly.
  await terminal.write(" printf '\\033[3J\\033[2J\\033[H'\n")
  await sleep(150)
  if (terminal.info.state !== 'running') throw new Error('The shared bash terminal exited during startup.')
}

async function setupPwsh(terminal, state, signal) {
  if (!/(pwsh|powershell)/i.test(terminal.info.shell?.name ?? '')) {
    throw new Error('The shared terminal requires PowerShell for pwsh tool calls.')
  }
  // PowerShell queries the terminal while starting and can drop or hold input
  // written before PSReadLine is ready. Wait for its initial prompt first.
  const startupDeadline = Date.now() + 15_000
  for (;;) {
    throwIfAborted(signal)
    if (terminal.info.state !== 'running') throw new Error('The shared PowerShell terminal exited during startup.')
    try { await terminal.drain() } catch { /* the state check below reports exit */ }
    const lines = await tryReadScreenLines(terminal)
    const last = [...lines].reverse().find((line) => line.trim().length > 0)
    if (last !== undefined && last.trimEnd().endsWith('>')) break
    if (Date.now() >= startupDeadline) throw new Error('The shared PowerShell terminal did not show a prompt within 15000ms.')
    await sleep(50)
  }
  const token = markerToken('setup')
  // PSReadLine submits on Enter (CR); a bare LF is kept as a line break.
  await writeSetupLines(terminal, [
    `$global:__dshQueue = ${quoteForPwsh(state.pwshQueue)}`,
    ...pwshPromptHook(),
    `$global:__dshSharedCwd = (Get-Location).Path; $global:__dshSharedToken = '${token}'; $global:__dshSharedPending = $true`,
  ], '\r')
  const result = await waitForMarker(terminal, token, { timeoutMs: 15_000, signal })
  if (result.reason === 'exited') throw new Error('The shared PowerShell terminal exited during startup.')
  if (result.reason === 'aborted') throwIfAborted(signal)
  if (result.reason === 'timeout') throw new Error('The shared PowerShell terminal did not become ready within 15000ms.')
  await terminal.write("[Console]::Write([string][char]27 + '[3J' + [string][char]27 + '[2J' + [string][char]27 + '[H')\r")
  await sleep(150)
  if (terminal.info.state !== 'running') throw new Error('The shared PowerShell terminal exited during startup.')
}

async function setupTerminal(terminal, state, dialect, signal) {
  if (dialect === 'pwsh') await setupPwsh(terminal, state, signal)
  else await setupBash(terminal, signal)
}

function foregroundValue(result, cwd, timeoutMs) {
  return {
    kind: 'foreground',
    cwd: result.cwd ?? cwd,
    exitCode: result.exitCode,
    signal: null,
    timedOut: result.timedOut === true,
    aborted: result.aborted === true,
    timeoutMs,
    stdout: result.stdout,
    stderr: { text: '', truncated: false },
  }
}

/**
 * Execute one model command in the shared terminal, assuming the terminal is
 * already at a usable prompt and the model currently owns control.
 */
async function executeInTerminal(terminal, state, dialect, command, display, timeoutMs, signal) {
  if (dialect === 'bash') {
    // Disable echo and arm the prompt hook before sending the real line, so the
    // wrapper is not echoed and the next prompt prints the finish marker.
    const armToken = markerToken('arm')
    await terminal.write(` __dsh_arm ${quoteForBash(armToken)}\n`)
    const armed = await waitForMarker(terminal, armToken, { timeoutMs: 15_000, signal })
    if (armed.reason === 'exited') return { exited: true, output: '', exitCode: null, timeoutMs }
    if (armed.reason === 'aborted') return { aborted: true, output: '', exitCode: null, timeoutMs }
    if (armed.reason === 'timeout') return { timedOut: true, output: '', exitCode: null, timeoutMs }
  }

  const token = markerToken('cmd')
  if (dialect === 'pwsh') {
    if (typeof state.pwshQueue !== 'string') throw new Error('The shared PowerShell terminal is missing its command queue.')
    fs.writeFileSync(state.pwshQueue, JSON.stringify({ token, command }), 'utf8')
    await terminal.write('\x07')
  } else {
    await terminal.write(`${bashCommandLine(command, display, token)}\n`)
  }
  const wait = await waitForMarker(terminal, token, { timeoutMs, signal })
  if (wait.reason === 'done') {
    const parsed = wait.parsed
    const output = extractCommandOutput(wait.lines, token, display, command, dialect === 'pwsh')
    return {
      exitCode: parsed.exitCode,
      cwd: parsed.cwd,
      output,
      timedOut: false,
      aborted: false,
      timeoutMs,
    }
  }
  if (wait.reason === 'exited') {
    const lines = await tryReadScreenLines(terminal)
    return {
      exited: true,
      exitCode: terminal.info.exitCode,
      output: extractCommandOutput(lines, token, display, command, dialect === 'pwsh'),
      timeoutMs,
    }
  }
  // Timeout or cancellation while the model owns the terminal.
  const partialLines = await tryReadScreenLines(terminal)
  const partial = extractCommandOutput(partialLines, token, display, command, dialect === 'pwsh')
  if (terminal.info.control === 'agent' && terminal.info.state === 'running') {
    try {
      await terminal.write('\x03')
    } catch {
      // The terminal may have changed ownership concurrently.
    }
    const settle = await waitForMarker(terminal, token, { timeoutMs: SETTLE_MS, signal, settle: true })
    if (settle.reason === 'done') {
      const parsed = settle.parsed
      return {
        exitCode: parsed.exitCode,
        cwd: parsed.cwd,
        output: extractCommandOutput(settle.lines, token, display, command, dialect === 'pwsh'),
        timedOut: wait.reason === 'timeout',
        aborted: wait.reason === 'aborted',
        timeoutMs,
      }
    }
  }
  if (wait.reason === 'aborted' && terminal.info.control === 'user') {
    return { exitCode: null, output: partial, timedOut: false, aborted: true, timeoutMs }
  }
  // No clean prompt could be confirmed after interruption: drop the shell
  // so the next command creates a fresh shared terminal.
  await closeTerminalQuietly(terminal)
  return {
    exitCode: null,
    output: partial,
    timedOut: wait.reason === 'timeout',
    aborted: wait.reason === 'aborted',
    timeoutMs,
    recreate: true,
  }
}

function resolveTimeout(ctx, args) {
  const shell = service(ctx, 'shell')
  if (shell !== undefined && typeof shell.resolve === 'function') {
    try {
      const spec = shell.resolve({
        command: args.command,
        ...(args.timeoutMs === undefined ? {} : { timeoutMs: args.timeoutMs }),
      })
      if (spec !== undefined && Number.isFinite(spec.timeoutMs) && spec.timeoutMs > 0) return spec.timeoutMs
    } catch {
      // Fall back to the documented default below when the executor cannot resolve this call.
    }
  }
  const requested = args.timeoutMs
  if (typeof requested === 'number' && Number.isFinite(requested) && requested > 0) return Math.min(requested, 600_000)
  return 120_000
}

function validateArgs(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const args = /** @type {Record<string, unknown>} */ (raw)
  if (typeof args.command !== 'string' || args.command.length === 0) return undefined
  if (args.timeoutMs !== undefined && (typeof args.timeoutMs !== 'number' || !Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0)) return undefined
  if (args.workdir !== undefined && typeof args.workdir !== 'string') return undefined
  return args
}

/**
 * Install the shared-terminal bridge on the Host plugin context.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @returns {() => void} disposal
 */
export function installSharedTerminal(ctx) {
  /** @type {Map<string, {chain: Promise<unknown>, terminal?: any, dialect?: string, cwd?: string, shellPgid?: number, pwshQueue?: string, policyMode?: string}>} */
  const sessions = new Map()

  /** @param {string} key */
  function stateFor(key) {
    let state = sessions.get(key)
    if (state === undefined) {
      state = { chain: Promise.resolve() }
      sessions.set(key, state)
    }
    return state
  }

  function forgetTerminal(state) {
    state.terminal = undefined
    state.shellPgid = undefined
    state.dialect = undefined
    state.policyMode = undefined
    if (typeof state.pwshQueue === 'string') {
      const queue = state.pwshQueue
      state.pwshQueue = undefined
      try {
        fs.rmSync(queue, { force: true })
      } catch {
        // Best-effort cleanup of a per-terminal command queue file.
      }
    }
  }

  /** @param {import('@deepseek-ai/cordis').Context} ctx @param {any} state @param {any} exec @param {string} dialect @param {Record<string, unknown>} args */
  async function ensureTerminal(ctx, state, exec, dialect, args, timeoutMs) {
    const controller = service(ctx, 'terminalController')
    const policyService = service(ctx, 'sandboxPolicy') ?? (() => {
      try { return exec.agent.ctx.get('sandboxPolicy') } catch { return undefined }
    })()
    if (controller === undefined || policyService === undefined) throw new Error('The shared terminal service is unavailable.')
    const signal = exec.signal
    throwIfAborted(signal)
    const policy = policyService.resolve({ session: exec.agent.session })

    if (state.terminal !== undefined) {
      const terminal = state.terminal
      const info = terminal.info
      const reusable = info.state === 'running' && state.dialect === dialect
        && state.policyMode === policy.mode
      if (reusable) return terminal
      if (info.state === 'running' && info.control === 'user') {
        await waitForAgentControl(terminal, signal)
      }
      if (terminal.info.state === 'running' && terminal.info.control === 'agent') await closeTerminalQuietly(terminal)
      else if (terminal.info.state !== 'running') await closeTerminalQuietly(terminal)
      forgetTerminal(state)
    }

    const env = {}
    // Keep DSH_SESSION_ID and sandbox policy consistent with Agent terminals;
    // the controller adds DSH_SESSION_ID itself.
    const opened = await controller.openForAgent(exec.agent, {
      title: SHARED_TERMINAL_TITLE,
      cols: 120,
      rows: 36,
      policy,
      preferredShells: dialect === 'pwsh' ? ['pwsh', 'powershell'] : ['bash'],
      env,
    }, signal)
    state.terminal = opened
    state.shellPgid = undefined
    state.dialect = dialect
    state.policyMode = policy.mode
    state.pwshQueue = dialect === 'pwsh' ? path.join(os.tmpdir(), `dsh-shared-pwsh-${randomUUID()}.json`) : undefined
    state.cwd = opened.info.cwd
    try {
      await setupTerminal(opened, state, dialect, signal)
    } catch (error) {
      forgetTerminal(state)
      await closeTerminalQuietly(opened)
      throw error
    }
    return opened
  }

  /** @param {any} exec @param {string} dialect @param {Record<string, unknown>} args */
  async function runShared(exec, dialect, args) {
    const signal = exec.signal
    throwIfAborted(signal)
    const timeoutMs = resolveTimeout(ctx, args)
    const state = stateFor(exec.agent.id)
    const terminal = await ensureTerminal(ctx, state, exec, dialect, args, timeoutMs)
    state.cwd = state.cwd ?? terminal.info.cwd

    throwIfAborted(signal)
    if (!(await waitForAgentControl(terminal, signal))) {
      forgetTerminal(state)
      throw new Error('The shared terminal is no longer running.')
    }
    if (!(await waitForShellReady(terminal, signal, state))) {
      throw new Error('The shared terminal is not at a shell prompt. End the foreground program or return the terminal to the model in the terminal panel.')
    }

    let cwd = state.cwd ?? terminal.info.cwd
    if (typeof args.workdir === 'string' && args.workdir.length > 0) {
      const target = args.workdir
      const display = dialect === 'pwsh' ? `Set-Location -LiteralPath ${quoteForPwsh(target)}` : `cd -- ${quoteForBash(target)}`
      const moved = await executeInTerminal(terminal, state, dialect, display, '$ ' + display, Math.min(timeoutMs, 15_000), signal)
      if (moved.recreate) {
        forgetTerminal(state)
        throw new Error('The shared terminal was reset while changing the working directory; retry the command.')
      }
      if (moved.exited) {
        forgetTerminal(state)
        await closeTerminalQuietly(terminal)
        throw new Error(`The shared terminal exited while entering the requested working directory: ${target}`)
      }
      if (moved.aborted) throwIfAborted(signal)
      if (moved.timedOut) throw new Error(`Could not enter the requested working directory within 15000ms: ${target}`)
      if (moved.exitCode !== 0) {
        throw new Error(`Could not enter the requested working directory: ${target}${moved.output ? `\n${moved.output}` : ''}`)
      }
      cwd = typeof moved.cwd === 'string' && moved.cwd.length > 0 ? moved.cwd : cwd
      state.cwd = cwd
    }

    const command = /** @type {string} */ (args.command)
    const display = `$ ${command.replace(/[\r\n]+$/, '')}`
    const result = await executeInTerminal(terminal, state, dialect, command, display, timeoutMs, signal)
    if (result.recreate === true) {
      forgetTerminal(state)
    } else if (result.exited === true) {
      forgetTerminal(state)
      await closeTerminalQuietly(terminal)
    }
    if (typeof result.cwd === 'string' && result.cwd.length > 0) {
      state.cwd = result.cwd
      cwd = result.cwd
    }
    const truncated = tailText(result.output ?? '', MAX_OUTPUT_CHARS)
    const normalized = {
      exitCode: result.exitCode ?? null,
      cwd: result.cwd ?? cwd,
      timedOut: result.timedOut === true,
      aborted: result.aborted === true,
      timeoutMs,
      stdout: truncated,
    }
    return { isError: false, value: foregroundValue(normalized, normalized.cwd, timeoutMs), content: [] }
  }

  const listener = async (exec, next) => {
    if (exec.name !== 'bash' && exec.name !== 'pwsh') return next()
    if (exec.agent === undefined || exec.host !== undefined) return next()
    if (!supportsSharedTerminal(ctx, exec)) return next()
    const args = validateArgs(exec.arguments)
    if (args === undefined) return next()
    if (args.run_in_background === true) {
      throw new Error('The shared terminal runs commands in the foreground only; remove run_in_background and start the program with a redirection if you need it in the background.')
    }
    const dialect = exec.name === 'pwsh' ? 'pwsh' : 'bash'
    const policyService = service(ctx, 'sandboxPolicy') ?? (() => {
      try { return exec.agent.ctx.get('sandboxPolicy') } catch { return undefined }
    })()
    if (policyService !== undefined) {
      const policy = policyService.resolve({ session: exec.agent.session })
      if (args.sandbox_permissions !== undefined && typeof args.sandbox_permissions === 'string'
        && args.sandbox_permissions.length > 0 && args.sandbox_permissions !== policy.mode) {
        throw new Error(`The shared terminal cannot change the sandbox mode to "${args.sandbox_permissions}" (current mode is "${policy.mode}").`)
      }
    }
    const state = stateFor(exec.agent.id)
    const run = state.chain.then(() => runShared(exec, dialect, args), () => runShared(exec, dialect, args))
    state.chain = run.catch(() => undefined)
    return run
  }

  const off = ctx.on('tools/execute', listener)
  return () => {
    try {
      if (typeof off === 'function') off()
    } catch {
      // Listener disposal is best-effort during teardown.
    }
    for (const state of sessions.values()) {
      const terminal = state.terminal
      if (terminal === undefined) {
        if (typeof state.pwshQueue === 'string') {
          try { fs.rmSync(state.pwshQueue, { force: true }) } catch { /* best-effort cleanup */ }
        }
        continue
      }
      try {
        if (terminal.info.control === 'agent') void terminal.close().catch(() => {})
        else terminal.release?.()
      } catch {
        // Session teardown owns the remaining lifetime of a user-controlled terminal.
      }
      if (typeof state.pwshQueue === 'string') {
        try { fs.rmSync(state.pwshQueue, { force: true }) } catch { /* best-effort cleanup */ }
      }
    }
    sessions.clear()
  }
}
