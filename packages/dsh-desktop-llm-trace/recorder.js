import { createHash } from 'node:crypto'
import { decodeBody, redactHeaders, redactUrl } from './http-format.js'

/** Default memory limits; the whole trace lives only in this Host process. */
export const DEFAULT_LIMITS = Object.freeze({
  maxCalls: 200,
  maxTotalBytes: 96 * 1024 * 1024,
  maxOutputChars: 2 * 1024 * 1024,
  maxBodyBytes: 8 * 1024 * 1024,
  maxExchangesPerCall: 16
})

const PREVIEW_CHARS = 160

/** JSON replacer that keeps byte payloads (images, files) out of the trace. */
function plainReplacer(_key, value) {
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return { type: 'bytes', byteLength: value.byteLength }
  if (typeof value === 'bigint') return value.toString()
  return value
}

/** Serialize a frozen request value; frozen inputs keep identity across calls, so cache by object. */
const serialized = new WeakMap()
function serialize(value) {
  if (value !== null && typeof value === 'object') {
    const cached = serialized.get(value)
    if (cached !== undefined) return cached
  }
  const json = JSON.stringify(value, plainReplacer) ?? 'null'
  const entry = { json, hash: createHash('sha1').update(json).digest('base64url') }
  if (value !== null && typeof value === 'object' && Object.isFrozen(value)) serialized.set(value, entry)
  return entry
}

function failureText(reason) {
  const failure = reason?.failure
  if (failure === undefined) return undefined
  return [failure.code, failure.status, failure.message].filter(item => item !== undefined && item !== '').join(' ')
}

function errorText(error) {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

/**
 * Bounded in-memory record of model calls and the HTTP exchanges they made.
 * Every public method is synchronous and never touches the observed stream;
 * callers still guard against throws so a recorder bug cannot fail a call.
 */
export class TraceRecorder {
  /** @param {Partial<typeof DEFAULT_LIMITS> & { now?: () => number }} [options] */
  constructor(options = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...options }
    this.now = options.now ?? Date.now
    this.enabled = false
    this.revision = 0
    this.nextId = 1
    /** @type {Map<string, any>} insertion-ordered, oldest first */
    this.calls = new Map()
    /** @type {Map<string, { json: string, refs: number }>} */
    this.messages = new Map()
    /** @type {Map<string, any>} */
    this.exchanges = new Map()
    this.totalBytes = 0
    /** @type {Set<() => void>} */
    this.waiters = new Set()
  }

  setEnabled(enabled) {
    if (this.enabled === enabled) return
    this.enabled = enabled
    this.touch()
  }

  touch(call) {
    this.revision += 1
    if (call !== undefined) call.rev = this.revision
    for (const wake of [...this.waiters]) wake()
  }

  /**
   * Start recording one `llm.stream()` call.
   * @param {any} options - frozen GenerateOptions.
   * @returns {string} call id
   */
  begin(options) {
    const id = `c${this.nextId++}`
    const messages = Array.isArray(options?.messages) ? options.messages : []
    const hashes = []
    let bytes = 0
    for (const message of messages) {
      const { json, hash } = serialize(message)
      const stored = this.messages.get(hash)
      if (stored === undefined) {
        this.messages.set(hash, { json, refs: 1 })
        bytes += json.length
      } else stored.refs += 1
      hashes.push(hash)
    }
    const tools = Array.isArray(options?.tools) ? serialize(options.tools) : undefined
    const previous = this.previousCall(options?.sessionId, options?.purpose)
    let common = 0
    if (previous !== undefined) {
      while (common < hashes.length && common < previous.hashes.length && hashes[common] === previous.hashes[common]) common += 1
    }
    const call = {
      id,
      rev: 0,
      sessionId: typeof options?.sessionId === 'string' ? options.sessionId : undefined,
      purpose: typeof options?.purpose === 'string' ? options.purpose : undefined,
      provider: String(options?.provider ?? ''),
      model: String(options?.model ?? ''),
      params: {
        reasoningEffort: options?.reasoningEffort,
        temperature: options?.temperature,
        maxTokens: options?.maxTokens,
        stop: options?.stop
      },
      system: typeof options?.system === 'string' ? options.system : undefined,
      tools: tools?.json,
      toolCount: Array.isArray(options?.tools) ? options.tools.length : 0,
      hashes,
      newFrom: previous === undefined ? 0 : common,
      startedAt: this.now(),
      firstTokenAt: undefined,
      endedAt: undefined,
      status: 'streaming',
      finish: undefined,
      error: undefined,
      usage: undefined,
      blocks: new Map(),
      outputChars: 0,
      outputTruncated: false,
      exchangeIds: [],
      // Shared message bodies are accounted in `messages`, not per call.
      bytes: tools?.json.length ?? 0
    }
    this.calls.set(id, call)
    this.totalBytes += call.bytes + bytes
    this.evict()
    this.touch(call)
    return id
  }

  previousCall(sessionId, purpose) {
    const calls = [...this.calls.values()]
    for (let i = calls.length - 1; i >= 0; i -= 1) {
      const call = calls[i]
      if (call.sessionId === sessionId && call.purpose === purpose) return call
    }
    return undefined
  }

  /** Fold one StreamChunk into the call's response view. */
  chunk(id, chunk) {
    const call = this.calls.get(id)
    if (call === undefined || chunk === null || typeof chunk !== 'object') return
    switch (chunk.type) {
      case 'block-start':
        this.block(call, chunk.index, chunk.blockType)
        break
      case 'text-delta':
      case 'reasoning-delta':
        this.append(call, this.block(call, chunk.index, chunk.type === 'text-delta' ? 'text' : 'reasoning'), 'text', chunk.text)
        break
      case 'tool-call-delta': {
        const block = this.block(call, chunk.index, 'tool-call')
        if (chunk.id !== undefined) block.id = String(chunk.id)
        if (typeof chunk.name === 'string') block.name = chunk.name
        this.append(call, block, 'arguments', chunk.argumentsDelta)
        break
      }
      case 'block-end':
        this.block(call, chunk.index).closed = true
        break
      case 'usage':
        call.usage = chunk.usage
        break
      case 'finish':
        call.finish = chunk.reason
        call.status = chunk.reason?.kind === 'error' ? 'error' : chunk.reason?.kind === 'aborted' ? 'aborted' : 'done'
        call.error = failureText(chunk.reason)
        break
      default:
        return
    }
    this.touch(call)
  }

  block(call, index, type) {
    const key = Number.isInteger(index) ? index : call.blocks.size
    let block = call.blocks.get(key)
    if (block === undefined) {
      block = { index: key, type: type ?? 'unknown', text: '', arguments: '', closed: false }
      call.blocks.set(key, block)
    } else if (type !== undefined && block.type === 'unknown') block.type = type
    return block
  }

  append(call, block, field, value) {
    if (typeof value !== 'string' || value === '') return
    if (call.firstTokenAt === undefined) call.firstTokenAt = this.now()
    const room = this.limits.maxOutputChars - call.outputChars
    if (room <= 0) {
      call.outputTruncated = true
      return
    }
    const kept = value.length > room ? value.slice(0, room) : value
    if (kept.length < value.length) call.outputTruncated = true
    block[field] += kept
    call.outputChars += kept.length
    call.bytes += kept.length
    this.totalBytes += kept.length
  }

  /**
   * Close a call. A stream that ended without a finish chunk (consumer
   * stopped early, or middleware threw) is recorded as such.
   */
  end(id, thrown) {
    const call = this.calls.get(id)
    if (call === undefined) return
    call.endedAt = this.now()
    if (thrown !== undefined) {
      call.status = 'error'
      call.error = errorText(thrown)
    } else if (call.status === 'streaming') {
      call.status = 'aborted'
      call.error ??= 'stream closed before finish'
    }
    this.evict()
    this.touch(call)
  }

  /**
   * Start one HTTP exchange made while `callId` was streaming.
   * @param {string} callId
   * @param {{ method: string, url: string, headers: [string, string][] }} request
   * @returns {string | undefined}
   */
  beginExchange(callId, request) {
    const call = this.calls.get(callId)
    if (call === undefined || call.exchangeIds.length >= this.limits.maxExchangesPerCall) return undefined
    const id = `${callId}.h${call.exchangeIds.length + 1}`
    this.exchanges.set(id, {
      id,
      callId,
      method: request.method,
      url: redactUrl(request.url),
      requestHeaders: redactHeaders(request.headers),
      requestBody: { chunks: [], bytes: 0, truncated: false },
      status: undefined,
      statusText: '',
      responseHeaders: [],
      responseBody: { chunks: [], bytes: 0, truncated: false },
      startedAt: this.now(),
      responseAt: undefined,
      endedAt: undefined,
      error: undefined
    })
    call.exchangeIds.push(id)
    this.touch(call)
    return id
  }

  exchangeBody(id, side, bytes) {
    const exchange = this.exchanges.get(id)
    if (exchange === undefined) return
    const body = side === 'request' ? exchange.requestBody : exchange.responseBody
    const room = this.limits.maxBodyBytes - body.bytes
    if (room <= 0) {
      body.truncated = true
      return
    }
    const kept = bytes.length > room ? bytes.subarray(0, room) : bytes
    if (kept.length < bytes.length) body.truncated = true
    body.chunks.push(kept)
    body.bytes += kept.length
    this.totalBytes += kept.length
    const call = this.calls.get(exchange.callId)
    if (call !== undefined) {
      call.bytes += kept.length
      this.touch(call)
    }
  }

  exchangeResponse(id, response) {
    const exchange = this.exchanges.get(id)
    if (exchange === undefined) return
    exchange.status = response.status
    exchange.statusText = response.statusText
    exchange.responseHeaders = redactHeaders(response.headers)
    exchange.responseAt = this.now()
    this.touch(this.calls.get(exchange.callId))
  }

  exchangeEnd(id, error) {
    const exchange = this.exchanges.get(id)
    if (exchange === undefined || exchange.endedAt !== undefined) return
    exchange.endedAt = this.now()
    if (error !== undefined) exchange.error = errorText(error)
    this.touch(this.calls.get(exchange.callId))
  }

  /** Drop the oldest settled calls until both limits hold. Live calls are kept. */
  evict() {
    for (const call of [...this.calls.values()]) {
      if (this.calls.size <= this.limits.maxCalls && this.totalBytes <= this.limits.maxTotalBytes) return
      if (call.endedAt === undefined) continue
      this.drop(call)
    }
  }

  drop(call) {
    this.calls.delete(call.id)
    this.totalBytes -= call.bytes
    for (const hash of call.hashes) {
      const stored = this.messages.get(hash)
      if (stored === undefined) continue
      stored.refs -= 1
      if (stored.refs <= 0) {
        this.messages.delete(hash)
        this.totalBytes -= stored.json.length
      }
    }
    for (const id of call.exchangeIds) this.exchanges.delete(id)
  }

  clear() {
    for (const call of [...this.calls.values()]) this.drop(call)
    this.totalBytes = 0
    this.touch()
  }

  summary(call) {
    let preview = ''
    for (const block of call.blocks.values()) if (block.type === 'text') preview += block.text
    const exchanges = call.exchangeIds.map(id => this.exchanges.get(id)).filter(Boolean)
    return {
      id: call.id,
      rev: call.rev,
      sessionId: call.sessionId,
      purpose: call.purpose,
      provider: call.provider,
      model: call.model,
      status: call.status,
      error: call.error,
      startedAt: call.startedAt,
      firstTokenAt: call.firstTokenAt,
      endedAt: call.endedAt,
      usage: call.usage,
      messageCount: call.hashes.length,
      newMessageCount: call.hashes.length - call.newFrom,
      toolCount: call.toolCount,
      outputChars: call.outputChars,
      preview: preview.length > PREVIEW_CHARS ? `…${preview.slice(-PREVIEW_CHARS)}` : preview,
      http: exchanges.map(item => ({ id: item.id, method: item.method, url: item.url, status: item.status, error: item.error }))
    }
  }

  /**
   * Summaries changed after `cursor`, plus the live id set so a client can
   * drop evicted rows.
   * @param {number} cursor
   * @param {string} [sessionId]
   */
  since(cursor, sessionId) {
    const visible = [...this.calls.values()].filter(call => sessionId === undefined || call.sessionId === sessionId)
    return {
      enabled: this.enabled,
      cursor: this.revision,
      live: visible.map(call => call.id),
      calls: visible.filter(call => call.rev > cursor).map(call => this.summary(call))
    }
  }

  /**
   * Resolve once the revision moves past `cursor`, the timeout passes, or the
   * signal aborts. Never rejects.
   */
  wait(cursor, timeoutMs, signal) {
    if (this.revision > cursor || signal?.aborted) return Promise.resolve()
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer)
        this.waiters.delete(done)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, timeoutMs)
      this.waiters.add(done)
      signal?.addEventListener('abort', done, { once: true })
    })
  }

  /** Wake every pending long poll; used on dispose. */
  release() {
    for (const wake of [...this.waiters]) wake()
  }

  /** Full request, response and raw HTTP for one call, or undefined when evicted. */
  detail(id) {
    const call = this.calls.get(id)
    if (call === undefined) return undefined
    return {
      ...this.summary(call),
      request: {
        provider: call.provider,
        model: call.model,
        purpose: call.purpose,
        sessionId: call.sessionId,
        params: call.params,
        system: call.system,
        newFrom: call.newFrom,
        messages: call.hashes.map(hash => {
          const stored = this.messages.get(hash)
          return stored === undefined ? null : JSON.parse(stored.json)
        }),
        tools: call.tools === undefined ? [] : JSON.parse(call.tools)
      },
      response: {
        blocks: [...call.blocks.values()].map(({ index, type, text, arguments: args, id: callId, name, closed }) => ({
          index, type, closed, ...text ? { text } : {}, ...args ? { arguments: args } : {}, ...callId ? { id: callId } : {}, ...name ? { name } : {}
        })),
        usage: call.usage,
        finish: call.finish,
        truncated: call.outputTruncated
      },
      exchanges: call.exchangeIds.map(exchangeId => this.exchanges.get(exchangeId)).filter(Boolean).map(item => ({
        id: item.id,
        method: item.method,
        url: item.url,
        status: item.status,
        statusText: item.statusText,
        startedAt: item.startedAt,
        responseAt: item.responseAt,
        endedAt: item.endedAt,
        error: item.error,
        requestHeaders: item.requestHeaders,
        responseHeaders: item.responseHeaders,
        requestBody: decodeBody(Buffer.concat(item.requestBody.chunks), item.requestHeaders, item.requestBody.truncated),
        responseBody: decodeBody(Buffer.concat(item.responseBody.chunks), item.responseHeaders, item.responseBody.truncated)
      }))
    }
  }
}
