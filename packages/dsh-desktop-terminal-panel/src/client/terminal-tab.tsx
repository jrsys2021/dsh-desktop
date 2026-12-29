/** Interactive user terminal tab backed by the built-in webTerminals Client service. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { readXtermColors, useXtermColors } from './theme'
import type { Translate, TerminalView, TerminalViewState } from './types'

const TERMINAL_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
const TYPED_INPUT_WINDOW_MS = 250
const INPUT_GESTURES = ['keydown', 'beforeinput', 'paste', 'compositionend', 'drop', 'mousedown', 'touchstart'] as const
const FOCUS_REPORTS = new Set(['\x1b[I', '\x1b[O'])

export interface TerminalTabProps {
  view: TerminalView
  active: boolean
  t: Translate
  label: string
  onCreateNew: () => void
}

function fitScreen(term: Terminal, fit: FitAddon, model: TerminalView, state: TerminalViewState): void {
  if (!state.writable || state.environment === undefined) return
  const dimensions = fit.proposeDimensions()
  if (dimensions === undefined) return
  const cols = Math.min(dimensions.cols, state.environment.maxCols)
  const rows = Math.min(dimensions.rows, state.environment.maxRows)
  if (cols < 2 || rows < 1) return
  if (term.cols !== cols || term.rows !== rows) term.resize(cols, rows)
  model.resize(cols, rows)
}

export function TerminalTab({ view, active, t, label, onCreateNew }: TerminalTabProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const lastRevisionRef = useRef(-1)
  const activeRef = useRef(active)
  activeRef.current = active
  const state = useSyncExternalStore(view.state.subscribe, view.state.getSnapshot, view.state.getSnapshot)
  const colors = useXtermColors(containerRef)
  const [handBackBusy, setHandBackBusy] = useState(false)
  const [handBackConfirm, setHandBackConfirm] = useState(false)
  const [handBackError, setHandBackError] = useState<string | undefined>(undefined)

  const agentOwned = state.info?.origin === 'agent'
  const agentControlled = agentOwned && state.info?.control === 'agent'
  const userControlled = agentOwned && state.info?.control === 'user'

  useEffect(() => {
    if (agentControlled || !agentOwned) {
      setHandBackConfirm(false)
      setHandBackError(undefined)
    }
  }, [agentControlled, agentOwned])

  useEffect(() => {
    setHandBackBusy(false)
    setHandBackConfirm(false)
    setHandBackError(undefined)
  }, [view])

  // Attach the view's DOM lifetime. The cleanup only detaches; closing the
  // process is done explicitly by the panel's close button.
  useEffect(() => view.mount(), [view])

  // Create the emulator once per view.
  useEffect(() => {
    const element = containerRef.current
    if (element === null) return
    const term = new Terminal({
      minimumContrastRatio: 4.5,
      cursorBlink: true,
      fontSize: 12,
      fontFamily: TERMINAL_FONT,
      scrollback: view.state.getSnapshot().environment?.scrollback ?? 0,
      theme: readXtermColors(element),
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(element)
    term.textarea?.setAttribute('aria-label', label)
    terminalRef.current = term
    fitRef.current = fit
    lastRevisionRef.current = -1
    let gestureAt = Number.NEGATIVE_INFINITY
    const gesture = (): void => { gestureAt = performance.now() }
    for (const type of INPUT_GESTURES) element.addEventListener(type, gesture, { capture: true, passive: true })
    const input = term.onData((data) => {
      const snapshot = view.state.getSnapshot()
      if (!snapshot.writable || snapshot.phase !== 'connected') return
      const typed = performance.now() - gestureAt <= TYPED_INPUT_WINDOW_MS && !FOCUS_REPORTS.has(data)
      view.write(data, typed)
    })
    const measure = (): void => {
      if (!activeRef.current || element.clientWidth === 0 || element.clientHeight === 0) return
      const snapshot = view.state.getSnapshot()
      if (!snapshot.writable || snapshot.phase !== 'connected') return
      fitScreen(term, fit, view, snapshot)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => {
      observer.disconnect()
      for (const type of INPUT_GESTURES) element.removeEventListener(type, gesture, { capture: true })
      input.dispose()
      term.dispose()
      terminalRef.current = null
      fitRef.current = null
    }
    // `label` is applied by the effect below; the emulator identity depends only on the view.
  }, [view])

  useEffect(() => {
    terminalRef.current?.textarea?.setAttribute('aria-label', label)
  }, [label])

  useLayoutEffect(() => {
    const term = terminalRef.current
    if (term !== null) term.options.theme = colors
  }, [colors])

  // Apply host scrollback once the environment arrives.
  useEffect(() => {
    const term = terminalRef.current
    const scrollback = state.environment?.scrollback
    if (term !== null && typeof scrollback === 'number' && term.options.scrollback !== scrollback) {
      term.options.scrollback = scrollback
    }
  }, [state.environment?.scrollback])

  // Render frames are revision-ordered; acknowledge after xterm consumed them.
  useLayoutEffect(() => {
    const term = terminalRef.current
    const render = state.render
    if (term === null || render === undefined || render.revision <= lastRevisionRef.current) return
    lastRevisionRef.current = render.revision
    if (render.frame.type === 'snapshot') {
      term.reset()
      const info = render.frame.info ?? state.info
      if (info !== undefined) term.resize(info.cols, info.rows)
      term.write(render.frame.screen ?? '', () => { view.acknowledge(render.revision) })
    } else {
      term.write(render.frame.data ?? '', () => { view.acknowledge(render.revision) })
    }
  }, [state.render, state.info, view])

  // Writable changes, visibility changes and host grid updates all refit here.
  // Frames themselves must not retrigger fitting, so only grid/writability fields are dependencies.
  const writable = state.writable
  const phase = state.phase
  const maxCols = state.environment?.maxCols
  const maxRows = state.environment?.maxRows
  const infoCols = state.info?.cols
  const infoRows = state.info?.rows
  useLayoutEffect(() => {
    const term = terminalRef.current
    const element = containerRef.current
    if (term === null || element === null) return
    const snapshot = view.state.getSnapshot()
    term.options.disableStdin = !snapshot.writable
    if (active && snapshot.writable && element.clientWidth > 0 && element.clientHeight > 0) {
      const fit = fitRef.current
      if (fit !== null) fitScreen(term, fit, view, snapshot)
    } else if (snapshot.info !== undefined && !snapshot.writable) {
      if (term.cols !== snapshot.info.cols || term.rows !== snapshot.info.rows) term.resize(snapshot.info.cols, snapshot.info.rows)
    }
  }, [active, writable, phase, maxCols, maxRows, infoCols, infoRows, view])

  useEffect(() => {
    if (active && state.writable) terminalRef.current?.focus()
  }, [active, state.writable])

  const connectTerminal = useCallback((): void => { view.connect() }, [view])
  const refreshTerminal = useCallback((): void => { void view.refresh() }, [view])
  const requestHandBack = useCallback(async (confirmed: boolean): Promise<void> => {
    if (handBackBusy) return
    setHandBackBusy(true)
    setHandBackError(undefined)
    try {
      if (typeof view.handBack !== 'function') {
        setHandBackError(t('terminal.handBackUnavailable'))
        return
      }
      const outcome = await view.handBack(confirmed)
      if (outcome === 'needs-confirmation') {
        setHandBackConfirm(true)
      } else if (outcome === 'unavailable') {
        setHandBackConfirm(false)
        setHandBackError(t('terminal.handBackUnavailable'))
      } else {
        setHandBackConfirm(false)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setHandBackError(t('terminal.handBackFailed', { message }))
    } finally {
      setHandBackBusy(false)
    }
  }, [handBackBusy, t, view])

  const issueText = state.issue !== undefined ? t(`terminal.issue.${state.issue}`) : undefined
  const error = state.phase === 'disconnected' ? undefined : issueText ?? state.error ?? state.info?.error
  let status: string | undefined
  if (state.phase === 'idle' || state.phase === 'loading') status = t('terminal.loading')
  else if (state.phase === 'creating' || state.phase === 'connecting' || state.phase === 'disconnected') status = t(`terminal.${state.phase}`)
  else if (state.info?.state === 'exited') status = t('terminal.exited', { code: String(state.info.exitCode ?? '—') })
  else if (state.info?.state === 'failed') status = t('terminal.unavailable')
  else if (state.phase === 'closed') status = t('terminal.closed')
  const ended = state.info?.state === 'exited' || state.phase === 'closed'
  const retry = !ended && (state.phase === 'failed' || state.phase === 'disconnected')
  const readOnly = state.phase === 'connected' && state.info?.state === 'running' && !state.writable
  const takeover = state.phase === 'connected' && state.info?.state === 'running' && state.writable && agentOwned
  const retryKey = state.phase === 'disconnected' ? 'terminal.reconnect' : 'terminal.retry'
  const showNotice = status !== undefined || retry || readOnly || takeover || state.issue === 'missingTerminal'

  return (
    <div className={`dsh-desktop-terminal-panel-pane${active ? '' : ' is-hidden'}`} data-active={active}>
      {showNotice && (
        <div className="dsh-desktop-terminal-panel-notice" role="status">
          {state.issue === 'missingTerminal' && <span>{issueText}</span>}
          {status !== undefined && <span>{status}</span>}
          {readOnly && (
            <>
              <span>{t('terminal.readonly')}</span>
              <button type="button" className="dsh-desktop-terminal-panel-btn" onClick={connectTerminal}>{t('terminal.control')}</button>
            </>
          )}
          {takeover && (
            <>
              <span>{userControlled ? t('terminal.userControl') : t('terminal.agentControl')}</span>
              {userControlled && !handBackConfirm && (
                <button
                  type="button"
                  className="dsh-desktop-terminal-panel-btn"
                  disabled={handBackBusy}
                  onClick={() => { void requestHandBack(false) }}
                >
                  {handBackBusy ? t('terminal.handBackBusy') : t('terminal.handBack')}
                </button>
              )}
              {userControlled && handBackConfirm && (
                <>
                  <span>{t('terminal.handBackConfirm')}</span>
                  <button
                    type="button"
                    className="dsh-desktop-terminal-panel-btn"
                    disabled={handBackBusy}
                    onClick={() => { void requestHandBack(true) }}
                  >
                    {handBackBusy ? t('terminal.handBackBusy') : t('terminal.handBackConfirmButton')}
                  </button>
                  <button
                    type="button"
                    className="dsh-desktop-terminal-panel-btn"
                    disabled={handBackBusy}
                    onClick={() => setHandBackConfirm(false)}
                  >
                    {t('terminal.handBackCancel')}
                  </button>
                </>
              )}
            </>
          )}
          {retry && (
            <button
              type="button"
              className="dsh-desktop-terminal-panel-btn"
              onClick={state.info === undefined ? refreshTerminal : connectTerminal}
            >
              {t(retryKey)}
            </button>
          )}
          {(ended || state.issue === 'missingTerminal') && (
            <button type="button" className="dsh-desktop-terminal-panel-btn" onClick={onCreateNew}>{t('terminal.new')}</button>
          )}
        </div>
      )}
      {error !== undefined && (
        <p className="dsh-desktop-terminal-panel-terminal-error" role="alert">{t('terminal.failedTitle', { message: error })}</p>
      )}
      {handBackError !== undefined && (
        <p className="dsh-desktop-terminal-panel-terminal-error" role="alert">{handBackError}</p>
      )}
      <div ref={containerRef} className="dsh-desktop-terminal-panel-xterm-host dsh-desktop-terminal-panel-xterm-terminal" />
    </div>
  )
}

/** Subscribe to one view's state and show its host-assigned title. */
export function TerminalTabLabel({ view, fallback }: { view: TerminalView; fallback: string }) {
  const state = useSyncExternalStore(view.state.subscribe, view.state.getSnapshot, view.state.getSnapshot)
  const title = state.info?.title ?? state.title
  return <>{typeof title === 'string' && title.length > 0 ? title : fallback}</>
}
