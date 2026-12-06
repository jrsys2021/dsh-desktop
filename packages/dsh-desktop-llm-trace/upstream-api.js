/**
 * Version-sensitive upstream contracts in one place. Re-check every export
 * here when Harness (`@deepseek-ai/dsh-llm`) or the undici bundled with
 * Electron's Node changes.
 */
import { clientRequestSchema } from '@deepseek-ai/dsh-client-connection'

export { clientRequestSchema }

/**
 * Waterfall dispatched by `LlmRuntime.stream()` in @deepseek-ai/dsh-llm
 * 0.2.2-rc.x: `(options: GenerateOptions, next) => AsyncIterable<StreamChunk>`.
 * Options arrive deep-frozen; listener throws reach the model caller.
 */
export const LLM_STREAM_EVENT = 'llm/stream'

/**
 * undici diagnostics channels. Node's built-in fetch (undici 7.x in
 * Electron 44) and the userland undici 8.x that dsh-http-proxy installs as the
 * global dispatcher publish the same process-wide names, including the body
 * chunk channels this plugin needs.
 */
export const UNDICI_CHANNELS = Object.freeze({
  create: 'undici:request:create',
  bodyChunkSent: 'undici:request:bodyChunkSent',
  headers: 'undici:request:headers',
  bodyChunkReceived: 'undici:request:bodyChunkReceived',
  trailers: 'undici:request:trailers',
  error: 'undici:request:error'
})

function text(value) {
  if (typeof value === 'string') return value
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('latin1')
  return String(value)
}

/**
 * Normalize undici header shapes to `[name, value][]`: a flat
 * `[k, v, k, v]` array of strings or Buffers (request/response in 6+), or a
 * raw `k: v\r\n` string (older request objects).
 * @param {unknown} raw
 * @returns {[string, string][]}
 */
export function headerPairs(raw) {
  if (typeof raw === 'string') {
    return raw.split('\r\n').filter(Boolean).map(line => {
      const at = line.indexOf(':')
      return at < 0 ? [line.trim(), ''] : [line.slice(0, at).trim(), line.slice(at + 1).trim()]
    })
  }
  if (!Array.isArray(raw)) return []
  const pairs = []
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const value = raw[i + 1]
    pairs.push([text(raw[i]), Array.isArray(value) ? value.map(text).join(', ') : text(value)])
  }
  return pairs
}

/**
 * Read the request line from an undici `Request` published on `create`.
 * @param {unknown} request
 * @returns {{ method: string, url: string, headers: [string, string][] }}
 */
export function requestInfo(request) {
  const value = request !== null && typeof request === 'object' ? request : {}
  const origin = value.origin === undefined ? '' : String(value.origin).replace(/\/$/, '')
  const path = typeof value.path === 'string' ? value.path : ''
  return {
    method: typeof value.method === 'string' ? value.method : 'GET',
    url: origin + path,
    headers: headerPairs(value.headers)
  }
}

/**
 * Read the status line published on `headers`.
 * @param {unknown} response
 * @returns {{ status: number, statusText: string, headers: [string, string][] }}
 */
export function responseInfo(response) {
  const value = response !== null && typeof response === 'object' ? response : {}
  return {
    status: typeof value.statusCode === 'number' ? value.statusCode : 0,
    statusText: typeof value.statusText === 'string' ? value.statusText : '',
    headers: headerPairs(value.headers)
  }
}

/**
 * Body chunks are Buffers, Uint8Arrays, or strings depending on the body
 * source; copy them so later pool reuse cannot change recorded bytes.
 * @param {unknown} chunk
 * @returns {Buffer | undefined}
 */
export function chunkBytes(chunk) {
  if (typeof chunk === 'string') return Buffer.from(chunk, 'utf8')
  if (chunk instanceof Uint8Array) return Buffer.from(chunk)
  return undefined
}
