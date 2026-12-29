/** Read-only xterm view that renders one model bash/pwsh command and its output. */
import { useEffect, useLayoutEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { readXtermColors, useXtermColors } from './theme'
import type { CommandEntry, ObservedJob, Translate } from './types'

const TERMINAL_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
const MODEL_SCROLLBACK = 5000

export interface ModelCommandTabProps {
  command: CommandEntry
  observed: ObservedJob | undefined
  t: Translate
  active: boolean
}

function promptOf(command: CommandEntry): string {
  return command.tool === 'pwsh' ? 'PS> ' : '$ '
}

function writeHeader(term: Terminal, command: CommandEntry, t: Translate): void {
  const commandText = command.command.length > 0 ? command.command : t('command.emptyCommand')
  term.write(`\x1b[36m${promptOf(command)}\x1b[0m${commandText}\n`)
  const meta: string[] = [command.tool]
  if (command.workdir !== undefined) meta.push(`${t('command.workdir')}: ${command.workdir}`)
  if (command.runInBackground === true) meta.push(t('command.background'))
  if (command.sandboxPermissions !== undefined) meta.push(String(command.sandboxPermissions))
  if (command.description !== undefined) meta.push(command.description)
  term.write(`\x1b[2m# ${meta.join(' · ')}\x1b[0m\n`)
}

function statusText(command: CommandEntry, t: Translate): string {
  const detail = command.jobDetail !== undefined ? ` · ${command.jobDetail}` : ''
  if (command.jobStatus === 'killed') return `[${t('command.statusLine.killed')}${detail}]`
  if (typeof command.jobExitCode === 'number') {
    return `[${t('command.statusLine.exit', { code: command.jobExitCode })}${detail}]`
  }
  if (command.isError === true) return `[${t('command.statusLine.failed')}${detail}]`
  if (command.status === 'completed') return `[${t('command.statusLine.completed')}${detail}]`
  return `[${t('command.statusLine.failed')}${detail}]`
}

function writeStatus(term: Terminal, command: CommandEntry, t: Translate): void {
  const text = statusText(command, t)
  const failed = command.isError === true || command.status === 'failed' || command.jobStatus === 'killed'
  if (failed) term.write(`\x1b[31m${text}\x1b[0m\n`)
  else term.write(`\x1b[2m${text}\x1b[0m\n`)
}

/**
 * One xterm instance per model command; projection updates and live job chunks
 * are reconciled so the final result is never appended twice.
 */
export function ModelCommandTab({ command, observed, t, active }: ModelCommandTabProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const colors = useXtermColors(containerRef)
  const latest = useRef({ command, t })
  latest.current = { command, t }
  const renderState = useRef({
    liveText: '',
    gapAnnounced: false,
    waiting: false,
    finalized: false,
    finalText: '',
  })

  // Create the emulator once. It stays mounted while the panel collapses or
  // the tab is inactive; only unmounting the tab disposes it.
  useEffect(() => {
    const element = containerRef.current
    if (element === null) return
    const term = new Terminal({
      disableStdin: true,
      cursorBlink: false,
      convertEol: true,
      scrollback: MODEL_SCROLLBACK,
      fontSize: 12,
      fontFamily: TERMINAL_FONT,
      theme: readXtermColors(element),
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(element)
    writeHeader(term, latest.current.command, latest.current.t)
    terminalRef.current = term
    fitRef.current = fit
    const fitIfVisible = (): void => {
      if (element.clientWidth === 0 || element.clientHeight === 0) return
      try {
        fit.fit()
      } catch {
        // A collapsed or zero-sized container cannot be measured; the next resize retries.
      }
    }
    fitIfVisible()
    const observer = new ResizeObserver(fitIfVisible)
    observer.observe(element)
    return () => {
      observer.disconnect()
      term.dispose()
      terminalRef.current = null
      fitRef.current = null
    }
  }, [])

  // Keep colors in sync with host theme tokens.
  useLayoutEffect(() => {
    const term = terminalRef.current
    if (term !== null) term.options.theme = colors
  }, [colors])

  // Refit when the tab becomes active again (its hidden size changes).
  useEffect(() => {
    if (!active) return
    const handle = requestAnimationFrame(() => {
      const element = containerRef.current
      const fit = fitRef.current
      if (element === null || fit === null || element.clientWidth === 0 || element.clientHeight === 0) return
      try {
        fit.fit()
      } catch {
        // Ignore transient measurement failures while the panel animates.
      }
    })
    return () => { cancelAnimationFrame(handle) }
  }, [active])

  const observedText = observed?.text ?? ''

  // Reconcile live observations and the final tool result into the terminal.
  useEffect(() => {
    const term = terminalRef.current
    if (term === null) return
    const state = renderState.current
    if (command.status === 'running') {
      if (observedText.length === 0) {
        if (!state.waiting && state.liveText.length === 0) {
          term.write(`\x1b[2m${t('command.waiting')}\x1b[0m\n`)
          state.waiting = true
        }
        return
      }
      if (state.waiting || (state.liveText.length > 0 && !observedText.startsWith(state.liveText))) {
        term.reset()
        writeHeader(term, command, t)
        state.waiting = false
        state.liveText = ''
        state.gapAnnounced = false
        state.finalized = false
      }
      if (observed?.gapBefore === true && !state.gapAnnounced) {
        term.write(`\x1b[2m${t('command.gap')}\x1b[0m\n`)
        state.gapAnnounced = true
      }
      const delta = observedText.slice(state.liveText.length)
      if (delta.length > 0) term.write(delta)
      state.liveText = observedText
      return
    }

    // A command finalized without a tool-result body keeps whatever streamed live.
    const reported = typeof command.output === 'string' ? command.output : ''
    const finalText = reported.length > 0 ? reported : state.liveText
    if (state.finalized) {
      if (finalText === state.finalText) return
      // A later tool/result replaced the final output: rewrite cleanly so no
      // stale text or duplicated status line remains.
      term.reset()
      writeHeader(term, command, t)
      if (finalText.length > 0) term.write(finalText)
      if (finalText.length > 0 && !finalText.endsWith('\n')) term.write('\n')
      writeStatus(term, command, t)
      state.finalText = finalText
      state.liveText = finalText
      return
    }

    if (state.waiting && state.liveText.length === 0) {
      term.reset()
      writeHeader(term, command, t)
      state.waiting = false
    }

    if (state.liveText.length > 0) {
      if (finalText === state.liveText) {
        // Already rendered live; only the status line is new.
      } else if (finalText.startsWith(state.liveText)) {
        const delta = finalText.slice(state.liveText.length)
        if (delta.length > 0) term.write(delta)
      } else {
        term.reset()
        writeHeader(term, command, t)
        if (finalText.length > 0) term.write(finalText)
      }
    } else if (finalText.length > 0) {
      term.write(finalText)
    }

    if (finalText.length > 0 && !finalText.endsWith('\n')) term.write('\n')
    writeStatus(term, command, t)
    state.liveText = finalText
    state.finalText = finalText
    state.finalized = true
  }, [command, observedText, observed?.gapBefore, t])

  return <div ref={containerRef} className={`dsh-desktop-terminal-panel-xterm-host${active ? '' : ' is-hidden'}`} aria-hidden={!active} />
}
