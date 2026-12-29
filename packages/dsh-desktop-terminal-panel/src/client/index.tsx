/** Client half of the terminal panel plugin: registers the right-sidebar tab. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import xtermCss from '@xterm/xterm/css/xterm.css'
import pluginCss from './styles.css'
import { NS, en, zh } from './locales'
import { TerminalTab, TerminalTabLabel } from './terminal-tab'
import type {
  JobsService,
  JobsSnapshot,
  PanelInjectedFace,
  TerminalHeaderActionProps,
  TerminalPanelProps,
  TerminalShell,
  TerminalView,
  TerminalsService,
  WebTerminalInfo,
} from './types'

export const TAB_ID = 'dsh-desktop-terminal-panel'
export const TAB_KIND = 'desktop-terminal'
export const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs']

const EMPTY_JOBS: JobsSnapshot = { rows: {}, observed: {} }
const SHARED_CONTENT_ID = 'dsh-shared-agent-terminal'
const SHARED_KEY = 'shared-terminal'
const SHARED_TAB = 'shared'
const SHARED_TITLE = 'DSH shared terminal'

interface ClientPluginContext {
  locale: {
    register(namespace: string, dictionaries: { zh: Record<string, string>; en: Record<string, string> }): () => void
    bind(namespace: string): (key: string, params?: Record<string, unknown>) => string
  }
  slots: {
    inject(owner: string, callback: () => unknown): () => void
    register(options: Record<string, unknown>, component: unknown): () => void
  }
  sidebarRight: {
    openTabIn(sessionId: string, kind: string): void
  }
  sidebarRightTabs: {
    register(definition: Record<string, unknown>): () => void
  }
  effect(callback: () => unknown, label?: string): void
  get?(name: string): unknown
  jobs?: unknown
  webTerminals?: unknown
}

function readService<T>(ctx: ClientPluginContext, name: 'jobs' | 'webTerminals'): T | undefined {
  if (typeof ctx.get === 'function') {
    try {
      const value = ctx.get(name)
      if (value !== undefined) return value as T
    } catch {
      // Service lookup can fail while the host is still activating; fall back to a property read.
    }
  }
  const fallback = name === 'jobs' ? ctx.jobs : ctx.webTerminals
  return fallback === undefined ? undefined : (fallback as T)
}

/** A simple terminal glyph used by the sidebar guide card and the header action. */
export function TerminalGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M4 6l2.2 2L4 10M8 10h3.5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** Session-header button that reveals the terminal page in the right sidebar. */
export function TerminalHeaderAction({ openTerminal, t }: TerminalHeaderActionProps) {
  return (
    <button
      type="button"
      className="dsh-desktop-terminal-panel-header-btn"
      aria-label={t('panel.openAria')}
      title={t('panel.openAria')}
      onClick={openTerminal}
    >
      <TerminalGlyph size={14} />
      <span>{t('panel.title')}</span>
    </button>
  )
}

/** Register the right-sidebar terminal page and its session-header shortcut. */
export function apply(ctx: ClientPluginContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-desktop-terminal-panel.client.locale')
  const t = ctx.locale.bind(NS)
  const injectFace = (): PanelInjectedFace => ({
    getJobs: () => readService<JobsService>(ctx, 'jobs'),
    getTerminals: () => readService<TerminalsService>(ctx, 'webTerminals'),
  })
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TAB_ID,
    kind: TAB_KIND,
    multiple: false,
    keepMounted: true,
    priority: 'extension',
    title: () => t('panel.title'),
    guide: [{
      id: 'terminal',
      order: 30,
      title: () => t('panel.title'),
      description: () => t('panel.guideDescription'),
      icon: TerminalGlyph,
    }],
  }), 'dsh-desktop-terminal-panel.client.sidebar-tab')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: TAB_ID,
    locale: NS,
    inject: injectFace,
  }, TerminalPanel)), 'dsh-desktop-terminal-panel.client.sidebar-body')
  ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions',
    id: 'dsh-desktop-terminal',
    order: 40,
    locale: NS,
    inject: (sessionId: string) => ({
      openTerminal: () => ctx.sidebarRight.openTabIn(sessionId, TAB_KIND),
    }),
  }, TerminalHeaderAction)), 'dsh-desktop-terminal-panel.client.header-action')
}

// ---------------------------------------------------------------------------
// Small helpers

let fallbackIdCounter = 0

function createContentId(): string {
  const cryptoObject = typeof globalThis.crypto !== 'undefined' ? globalThis.crypto : undefined
  if (cryptoObject !== undefined && typeof cryptoObject.randomUUID === 'function') return cryptoObject.randomUUID()
  fallbackIdCounter += 1
  return `desktop-terminal-panel-${Date.now().toString(36)}-${fallbackIdCounter}`
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string') return message
  }
  return String(error)
}

interface TerminalTabEntry {
  contentId: string
  key: string
  view: TerminalView
}

interface SharedTerminalEntry {
  terminalId: string
  key: string
  contentId: string
  view: TerminalView
}

interface ShellMenuState {
  shells: readonly TerminalShell[]
  selected?: string
  loading?: boolean
}

function pickSharedTerminal(terminals: readonly WebTerminalInfo[]): WebTerminalInfo | undefined {
  const candidates = terminals.filter(info => info.origin === 'agent' && info.state === 'running' && info.agentReleased !== true)
  if (candidates.length === 0) return undefined
  const own = candidates.filter(info => info.title === SHARED_TITLE)
  const pool = own.length > 0 ? own : candidates
  return pool[pool.length - 1]
}

// ---------------------------------------------------------------------------
// Dock component

/**
 * Right-sidebar terminal page: the Session's shared model/user terminal plus
 * optional manually created terminals. The sidebar page supplies visibility and
 * close controls, so every mounted instance owns the full page height.
 */
export function TerminalPanel(props: TerminalPanelProps) {
  const { sessionId, t, getJobs, getTerminals, useTabInfo } = props
  const jobs = getJobs()
  const subscribeJobs = useCallback(
    (listener: () => void) => (jobs === undefined ? () => {} : jobs.state.subscribe(listener)),
    [jobs],
  )
  const getJobsSnapshot = useCallback(
    () => (jobs === undefined ? EMPTY_JOBS : jobs.state.getSnapshot()),
    [jobs],
  )
  // Keep the injected face compatible with the sidebar host; the terminal page
  // itself follows the live shared terminal rather than job rows.
  useSyncExternalStore(subscribeJobs, getJobsSnapshot, getJobsSnapshot)

  const [activeTab, setActiveTab] = useState<string | undefined>(SHARED_TAB)
  const [tabs, setTabs] = useState<TerminalTabEntry[]>([])
  const [shared, setShared] = useState<SharedTerminalEntry | undefined>(undefined)
  const [shellMenu, setShellMenu] = useState<ShellMenuState | undefined>(undefined)
  const [actionError, setActionError] = useState<string | undefined>(undefined)

  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const sharedRef = useRef(shared)
  sharedRef.current = shared
  const sessionRef = useRef(sessionId)
  sessionRef.current = sessionId
  const getTerminalsRef = useRef(getTerminals)
  getTerminalsRef.current = getTerminals
  const tabInfo = typeof useTabInfo === 'function' ? useTabInfo() : undefined
  const disposedViewsRef = useRef<WeakSet<TerminalView>>(new WeakSet())
  const shellAbortRef = useRef<AbortController | undefined>(undefined)

  const disposeViewOnce = useCallback((view: TerminalView): void => {
    if (disposedViewsRef.current.has(view)) return
    disposedViewsRef.current.add(view)
    try {
      const result = view.dispose()
      void Promise.resolve(result).catch((error: unknown) => {
        console.warn('[dsh-desktop-terminal-panel] failed to dispose terminal view', error)
      })
    } catch (error) {
      console.warn('[dsh-desktop-terminal-panel] failed to dispose terminal view', error)
    }
  }, [])

  // Component unmount (including closing this sidebar page): close every user
  // terminal this page created and detach local views. The shared Agent
  // terminal stays alive; closing the sidebar only detaches its view.
  useEffect(() => () => {
    shellAbortRef.current?.abort()
    const terminals = getTerminalsRef.current()
    const currentSession = sessionRef.current
    for (const tab of tabsRef.current) {
      if (terminals !== undefined) {
        try {
          terminals.close(currentSession, tab.key, tab.contentId)
        } catch {
          // The Host may already have ended the terminal with its Session.
        }
      }
      disposeViewOnce(tab.view)
    }
    // TerminalTab detaches the shared view on unmount; keep the view alive so
    // reopening the panel can attach to the same Host terminal again.
    sharedRef.current = undefined
  }, [disposeViewOnce])

  // Session switch: the local tab list belongs to the previous session. The
  // shared terminal belongs to that session's Host, so only detach its view.
  const previousSessionRef = useRef(sessionId)
  useEffect(() => {
    if (previousSessionRef.current === sessionId) return
    const previousSession = previousSessionRef.current
    previousSessionRef.current = sessionId
    shellAbortRef.current?.abort()
    const terminals = getTerminalsRef.current()
    for (const tab of tabsRef.current) {
      if (terminals !== undefined) {
        try {
          terminals.close(previousSession, tab.key, tab.contentId)
        } catch {
          // The previous Session may already be gone; only the local attachment remains.
        }
      }
      disposeViewOnce(tab.view)
    }
    sharedRef.current = undefined
    setTabs([])
    setShared(undefined)
    setActiveTab(SHARED_TAB)
    setShellMenu(undefined)
    setActionError(undefined)
  }, [sessionId, disposeViewOnce])

  // Watch the Session's terminal roster and attach to the shared Agent
  // terminal. When the model opens a fresh shared shell after the old one
  // exited, the roster replaces our view without closing the Host terminal.
  useEffect(() => {
    const terminals = getTerminalsRef.current()
    if (terminals === undefined || typeof terminals.watch !== 'function') return
    let cancelled = false
    const release = terminals.watch(sessionId, (roster: readonly WebTerminalInfo[]) => {
      if (cancelled) return
      const picked = pickSharedTerminal(Array.isArray(roster) ? roster : [])
      const previous = sharedRef.current
      if (previous !== undefined && picked !== undefined && previous.terminalId === picked.id) return
      if (previous !== undefined) {
        disposeViewOnce(previous.view)
        sharedRef.current = undefined
      }
      if (picked === undefined) {
        setShared(undefined)
        return
      }
      try {
        const key = `${SHARED_KEY}:${picked.id}`
        terminals.bind(sessionId, SHARED_CONTENT_ID, picked.id)
        const view = terminals.view(sessionId, key, SHARED_CONTENT_ID, picked.id)
        const entry = { terminalId: picked.id, key, contentId: SHARED_CONTENT_ID, view }
        sharedRef.current = entry
        setShared(entry)
        setActionError(undefined)
      } catch (error) {
        sharedRef.current = undefined
        setShared(undefined)
        setActionError(t('terminal.createFailed', { message: errorMessage(error) }))
      }
    })
    return () => {
      cancelled = true
      if (typeof release === 'function') {
        try {
          release()
        } catch {
          // Releasing a terminal roster watcher during cleanup is best-effort.
        }
      }
    }
  }, [sessionId, t, disposeViewOnce])

  // Keep the active tab pointing at an existing tab.
  useEffect(() => {
    const valid = new Set<string>([SHARED_TAB])
    for (const tab of tabs) valid.add(`term:${tab.contentId}`)
    if (activeTab !== undefined && valid.has(activeTab)) return
    setActiveTab(SHARED_TAB)
  }, [activeTab, tabs])

  const createTerminal = useCallback((shellPath?: string): void => {
    const terminals = getTerminals()
    if (terminals === undefined) {
      setActionError(t('terminal.unavailable'))
      return
    }
    const contentId = createContentId()
    const key = `terminal-panel:${contentId}`
    try {
      if (shellPath !== undefined) terminals.selectShell(shellPath)
      const view = terminals.view(sessionId, key, contentId, undefined, shellPath)
      setTabs(previous => [...previous, { contentId, key, view }])
      setActiveTab(`term:${contentId}`)
      setShellMenu(undefined)
      setActionError(undefined)
    } catch (error) {
      setShellMenu(undefined)
      setActionError(t('terminal.createFailed', { message: errorMessage(error) }))
    }
  }, [getTerminals, sessionId, t])

  const openNewTerminal = useCallback(async (): Promise<void> => {
    const terminals = getTerminals()
    if (terminals === undefined) {
      setActionError(t('terminal.unavailable'))
      return
    }
    setActionError(undefined)
    shellAbortRef.current?.abort()
    const controller = new AbortController()
    shellAbortRef.current = controller
    setShellMenu({ shells: [], loading: true })
    try {
      const result = await terminals.launchShells(sessionId, controller.signal)
      if (controller.signal.aborted) return
      const shells = Array.isArray(result.shells) ? result.shells : []
      if (shells.length === 0) {
        setShellMenu(undefined)
        setActionError(t('terminal.noShells'))
        return
      }
      if (shells.length === 1) {
        createTerminal(shells[0]!.path)
        return
      }
      setShellMenu({ shells, selected: result.selectedShell ?? shells[0]!.path })
    } catch (error) {
      if (controller.signal.aborted) return
      setShellMenu(undefined)
      setActionError(t('terminal.createFailed', { message: errorMessage(error) }))
    }
  }, [getTerminals, sessionId, t, createTerminal])

  const closeTerminal = useCallback((tab: TerminalTabEntry): void => {
    const terminals = getTerminals()
    if (terminals !== undefined) {
      try {
        terminals.close(sessionId, tab.key, tab.contentId)
      } catch (error) {
        setActionError(t('terminal.createFailed', { message: errorMessage(error) }))
        disposeViewOnce(tab.view)
      }
    } else {
      disposeViewOnce(tab.view)
    }
    setTabs(previous => previous.filter(item => item.contentId !== tab.contentId))
    setActiveTab(previous => (previous === `term:${tab.contentId}` ? undefined : previous))
  }, [getTerminals, sessionId, t, disposeViewOnce])

  const showShellMenu = shellMenu !== undefined && (shellMenu.loading === true || shellMenu.shells.length > 0)
  const closePanelAction = tabInfo?.tab?.actions?.close
  const closePanel = (): void => {
    if (typeof closePanelAction === 'function') closePanelAction()
  }

  return (
    <section className="dsh-desktop-terminal-panel" aria-label={t('panel.title')}>
      <style>{`${xtermCss}\n${pluginCss}`}</style>
      <div className="dsh-desktop-terminal-panel-tabbar">
        <div className="dsh-desktop-terminal-panel-tabs" role="tablist" aria-label={t('panel.tabsAria')}>
          <div className="dsh-desktop-terminal-panel-tab-wrap">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === SHARED_TAB}
              className={`dsh-desktop-terminal-panel-tab${activeTab === SHARED_TAB ? ' is-active' : ''}`}
              title={t('shared.tabName')}
              onClick={() => setActiveTab(SHARED_TAB)}
            >
              <span className="dsh-desktop-terminal-panel-dot is-terminal" aria-hidden="true" />
              <span className="dsh-desktop-terminal-panel-tab-title">{t('shared.tabName')}</span>
            </button>
          </div>
          {tabs.map((tab, index) => {
            const tabId = `term:${tab.contentId}`
            const selected = activeTab === tabId
            return (
              <div key={tab.contentId} className="dsh-desktop-terminal-panel-tab-wrap">
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={`dsh-desktop-terminal-panel-tab${selected ? ' is-active' : ''}`}
                  title={t('terminal.tabName', { n: index + 1 })}
                  onClick={() => setActiveTab(tabId)}
                >
                  <span className="dsh-desktop-terminal-panel-dot is-terminal" aria-hidden="true" />
                  <span className="dsh-desktop-terminal-panel-tab-title">
                    <TerminalTabLabel view={tab.view} fallback={t('terminal.tabName', { n: index + 1 })} />
                  </span>
                </button>
                <button
                  type="button"
                  className="dsh-desktop-terminal-panel-tab-close"
                  aria-label={t('terminal.closeTab')}
                  title={t('terminal.closeTab')}
                  onClick={() => closeTerminal(tab)}
                >
                  ×
                </button>
              </div>
            )
          })}
        </div>
        <div className="dsh-desktop-terminal-panel-actions">
          <button type="button" className="dsh-desktop-terminal-panel-btn" onClick={() => { void openNewTerminal() }}>
            {t('panel.newTerminal')}
          </button>
          {typeof closePanelAction === 'function' && (
            <button
              type="button"
              className="dsh-desktop-terminal-panel-icon-btn"
              aria-label={t('panel.close')}
              title={t('panel.close')}
              onClick={closePanel}
            >
              ×
            </button>
          )}
        </div>
        {showShellMenu && shellMenu !== undefined && (
          <div className="dsh-desktop-terminal-panel-shell-menu" role="menu" aria-label={t('shell.menuAria')}>
            {shellMenu.loading === true && <span className="dsh-desktop-terminal-panel-shell-loading">{t('terminal.loading')}</span>}
            {shellMenu.shells.map((shell) => (
              <button
                key={shell.path}
                type="button"
                role="menuitem"
                className="dsh-desktop-terminal-panel-shell-item"
                title={shell.path}
                onClick={() => createTerminal(shell.path)}
              >
                {shell.name}
              </button>
            ))}
            <button type="button" className="dsh-desktop-terminal-panel-shell-item" onClick={() => setShellMenu(undefined)}>
              {t('shell.cancel')}
            </button>
          </div>
        )}
      </div>
      {actionError !== undefined && (
        <div className="dsh-desktop-terminal-panel-banner" role="alert">
          <span>{actionError}</span>
          <button type="button" className="dsh-desktop-terminal-panel-tab-close" aria-label={t('shell.cancel')} onClick={() => setActionError(undefined)}>×</button>
        </div>
      )}
      <div className="dsh-desktop-terminal-panel-views">
        {shared !== undefined && (
          <TerminalTab
            key={`shared:${shared.terminalId}`}
            view={shared.view}
            active={activeTab === SHARED_TAB}
            t={t}
            label={t('shared.tabName')}
            onCreateNew={() => { void openNewTerminal() }}
          />
        )}
        {tabs.map((tab, index) => (
          <TerminalTab
            key={tab.contentId}
            view={tab.view}
            active={activeTab === `term:${tab.contentId}`}
            t={t}
            label={t('terminal.tabName', { n: index + 1 })}
            onCreateNew={() => { void openNewTerminal() }}
          />
        ))}
        {shared === undefined && activeTab === SHARED_TAB && (
          <div className="dsh-desktop-terminal-panel-empty">
            <p>{t('shared.waiting')}</p>
            <button type="button" className="dsh-desktop-terminal-panel-btn" onClick={() => { void openNewTerminal() }}>
              {t('panel.newTerminal')}
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
