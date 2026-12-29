/** Loose client-side contracts used by the bundle; the Host/Client packages stay runtime-provided. */

export type PanelTool = 'bash' | 'pwsh'
export type CommandStatus = 'running' | 'completed' | 'failed'

export interface CommandEntry {
  id: string
  tool: PanelTool
  command: string
  description?: string
  workdir?: string
  runInBackground?: boolean
  timeoutMs?: number
  sandboxPermissions?: string | boolean
  rawArguments?: string
  turn?: number
  step?: number
  callSeq?: number
  status: CommandStatus
  output?: string
  outputTruncated?: boolean
  isError?: boolean
  cwd?: string
  finishedSeq?: number
  jobId?: string
  jobKind?: string
  jobStartedAt?: number
  sandboxMode?: string
  jobStatus?: 'completed' | 'killed' | 'failed'
  jobExitCode?: number
  jobDetail?: string
  jobFinishedAt?: number
}

export interface TerminalPanelView {
  commands: CommandEntry[]
}

export interface ObservedJob {
  jobId: string
  text: string
  gapBefore?: boolean
  streaming?: boolean
  error?: string
}

export interface JobView {
  id: string
  kind: string
  label: string
  status: 'running' | 'stopping' | 'completed' | 'killed' | 'failed'
  detail?: string
  exitCode?: number
  startedAt: number
  finishedAt?: number
  progress?: string
}

export interface JobsSnapshot {
  rows: Record<string, readonly JobView[]>
  observed: Record<string, ObservedJob>
}

export interface JobsService {
  state: {
    getSnapshot(): JobsSnapshot
    subscribe(listener: () => void): () => void
  }
  watchRows(sessionId: string): () => void
  observe(sessionId: string | undefined, id: string): () => void
  kill(sessionId: string, id: string): Promise<{ ok: boolean; error?: { message?: string } }>
}

export interface TerminalShell {
  path: string
  args: readonly string[]
  name: string
}

export interface TerminalEnvironment {
  cwd: string
  maxInputBytes: number
  maxBufferedBytes: number
  maxCols: number
  maxRows: number
  scrollback: number
}

export interface WebTerminalInfo {
  id: string
  title: string
  shell: TerminalShell
  cwd: string
  cols: number
  rows: number
  state: 'running' | 'exited' | 'failed'
  exitCode: number | null
  error?: string
  origin: 'user' | 'agent'
  control: 'user' | 'agent'
  agentReleased?: boolean
}

export type TerminalIssue = 'missingTerminal' | 'inputFull' | 'attachmentEnded' | 'invalidOutput' | 'terminalLimit'
export type TerminalHandBackOutcome = 'returned' | 'needs-confirmation' | 'unavailable'

export interface TerminalRenderFrame {
  type: 'snapshot' | 'output'
  info?: { cols: number; rows: number }
  screen?: string
  data?: string
}

export interface TerminalViewState {
  phase: 'idle' | 'loading' | 'creating' | 'connecting' | 'connected' | 'disconnected' | 'closing' | 'closed' | 'failed'
  environment?: TerminalEnvironment
  title?: string
  info?: WebTerminalInfo
  writable: boolean
  render?: { revision: number; frame: TerminalRenderFrame }
  error?: string
  issue?: TerminalIssue
}

export interface TerminalView {
  id: string
  state: {
    getSnapshot(): TerminalViewState
    subscribe(listener: () => void): () => void
  }
  mount(): () => void
  refresh(): Promise<void>
  connect(): void
  write(data: string, typed?: boolean): void
  resize(cols: number, rows: number): void
  handBack(confirmed: boolean): Promise<TerminalHandBackOutcome>
  close(): Promise<void> | void
  dispose(): Promise<void> | void
  acknowledge(revision: number): void
}

export interface TerminalsService {
  view(sessionId: string, key: string, contentId: string, terminalId?: string, shellPath?: string): TerminalView
  close(sessionId: string, key: string, contentId: string, terminalId?: string): void
  launchShells(sessionId: string, signal: AbortSignal): Promise<{ shells: readonly TerminalShell[]; selectedShell?: string }>
  selectShell(path: string): void
  watch(sessionId: string, listener: (terminals: readonly WebTerminalInfo[]) => void): () => void
  bind(sessionId: string, contentId: string, terminalId: string): void
}

export type Translate = (key: string, params?: Record<string, unknown>) => string

export interface PanelInjectedFace {
  getJobs(): JobsService | undefined
  getTerminals(): TerminalsService | undefined
}

export interface TerminalTabActions {
  close?: () => void
}

export interface PreactTabInfo {
  tab?: {
    actions?: TerminalTabActions
  }
}

export interface TerminalPanelProps extends PanelInjectedFace {
  sessionId: string
  useProjection: (key: string, selector?: (value: unknown) => unknown) => unknown
  useTabInfo?: () => PreactTabInfo
  t: Translate
}

export interface TerminalHeaderActionProps {
  openTerminal: () => void
  t: Translate
}
