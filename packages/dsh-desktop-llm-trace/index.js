import { TraceRecorder } from './recorder.js'
import { createHttpCapture, observeStream } from './capture.js'
import { LLM_STREAM_EVENT, clientRequestSchema } from './upstream-api.js'

/**
 * Live view of what the agent sends to and receives from model providers:
 * the provider-neutral request at the `llm/stream` seam, the token stream,
 * and the raw HTTP exchanges the adapter made for that call.
 *
 * Recording is off at every Harness start and lives only in this process's
 * memory. Credential headers and query parameters are masked at capture time.
 */
export const name = 'dsh-desktop-llm-trace'

export const ROUTE_PATH = '/api/llm-trace'
const MAX_REQUEST_BYTES = 4096
const MAX_WAIT_MS = 25_000

function noStore(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

function fail(message) {
  return { ok: false, error: { code: 'llm-trace', message, details: {} } }
}

/**
 * Execute one client endpoint.
 * @param {TraceRecorder} recorder
 * @param {{ start(): void, stop(): void }} capture
 * @param {unknown} payload
 * @param {AbortSignal} signal
 */
export async function executeTraceRequest(recorder, capture, payload, signal) {
  if (payload === null || typeof payload !== 'object') return fail('Use a valid trace request')
  const { endpoint } = payload
  const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : undefined
  switch (endpoint) {
    case 'since': {
      const cursor = Number.isSafeInteger(payload.cursor) ? payload.cursor : 0
      const waitMs = Number.isSafeInteger(payload.waitMs) ? Math.min(Math.max(payload.waitMs, 0), MAX_WAIT_MS) : 0
      if (waitMs > 0) await recorder.wait(cursor, waitMs, signal)
      return { ok: true, value: recorder.since(cursor, sessionId) }
    }
    case 'detail': {
      const detail = typeof payload.id === 'string' ? recorder.detail(payload.id) : undefined
      return detail === undefined ? fail('This call is no longer in the trace buffer') : { ok: true, value: detail }
    }
    case 'set-enabled': {
      if (typeof payload.enabled !== 'boolean') return fail('Choose on or off')
      if (payload.enabled) capture.start()
      else capture.stop()
      recorder.setEnabled(payload.enabled)
      return { ok: true, value: recorder.since(0, sessionId) }
    }
    case 'clear':
      recorder.clear()
      return { ok: true, value: recorder.since(0, sessionId) }
    default:
      return fail('Choose a trace operation')
  }
}

function registerTraceRoute(ctx, recorder, capture) {
  ctx.connection.fetch.register({
    path: ROUTE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      const raw = await request.text()
      if (raw.length > MAX_REQUEST_BYTES) return new Response('Trace request is too large', { status: 413 })
      let message
      try {
        message = clientRequestSchema.parse(JSON.parse(raw))
      } catch {
        return new Response('Use a valid trace request', { status: 400 })
      }
      let result
      try {
        result = message.method === 'llm-trace'
          ? await executeTraceRequest(recorder, capture, message.payload, request.signal)
          : fail('Choose a trace operation')
      } catch (error) {
        ctx.logger?.warn?.(`llm-trace: request ${String(message.payload?.endpoint)} failed: ${error instanceof Error ? error.message : String(error)}`)
        result = fail('Trace request failed')
      }
      return noStore({ type: 'server-response', rpcId: message.rpcId, result })
    }
  })
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ maxCalls?: number, maxTotalBytes?: number, maxBodyBytes?: number }} [config]
 */
export function apply(ctx, config = {}) {
  const limits = {}
  for (const key of ['maxCalls', 'maxTotalBytes', 'maxBodyBytes']) {
    if (Number.isSafeInteger(config?.[key]) && config[key] > 0) limits[key] = config[key]
  }
  const recorder = new TraceRecorder(limits)
  // Report each failing stage once; a recorder bug must not flood the log.
  const reported = new Set()
  const report = (error, stage) => {
    if (reported.has(stage)) return
    reported.add(stage)
    ctx.logger?.warn?.(`llm-trace: ${stage} failed, trace may be incomplete: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  }
  const capture = createHttpCapture(recorder, report)
  ctx.effect(() => () => {
    capture.stop()
    recorder.setEnabled(false)
    recorder.clear()
    recorder.release()
  }, 'llm-trace: recorder')

  ctx.on(LLM_STREAM_EVENT, (options, next) => recorder.enabled
    ? observeStream(recorder, capture, options, next, report)
    : next())

  ctx.inject(['connection'], scoped => registerTraceRoute(scoped, recorder, capture))
}
