import type { Context } from '@deepseek-ai/cordis'

export declare const name: 'dsh-desktop-llm-trace'
/** Connection fetch route serving the client `llm-trace` RPC. */
export declare const ROUTE_PATH: '/api/llm-trace'

export interface TraceConfig {
  maxCalls?: number
  maxTotalBytes?: number
  maxBodyBytes?: number
}

export type TraceResult<T> = { ok: true, value: T } | { ok: false, error: { code: 'llm-trace', message: string, details: Record<string, never> } }

export declare function executeTraceRequest(
  recorder: object,
  capture: { start(): void, stop(): void },
  payload: unknown,
  signal: AbortSignal
): Promise<TraceResult<unknown>>
export declare function apply(ctx: Context, config?: TraceConfig): void
