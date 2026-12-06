import { AsyncLocalStorage } from 'node:async_hooks'
import diagnosticsChannel from 'node:diagnostics_channel'
import { UNDICI_CHANNELS, chunkBytes, requestInfo, responseInfo } from './upstream-api.js'

/**
 * Report a recorder failure without letting it reach the model call.
 * @callback ReportError
 * @param {unknown} error
 * @param {string} stage
 */

/**
 * Raw HTTP capture through undici diagnostics channels. Subscribed only while
 * recording, so a disabled trace adds no per-request work. A request is
 * recorded only when it starts inside a traced `llm/stream` call; every other
 * outbound request (web tools, market, updates) is ignored.
 * @param {import('./recorder.js').TraceRecorder} recorder
 * @param {ReportError} report
 */
export function createHttpCapture(recorder, report) {
  const context = new AsyncLocalStorage()
  /** @type {WeakMap<object, string>} undici request -> exchange id */
  const exchanges = new WeakMap()
  let subscribed = false

  const guard = (stage, fn) => message => {
    try { fn(message) } catch (error) { report(error, stage) }
  }
  const exchangeOf = message => message?.request ? exchanges.get(message.request) : undefined
  const handlers = {
    [UNDICI_CHANNELS.create]: guard('http create', message => {
      const callId = context.getStore()
      if (callId === undefined || !message?.request) return
      const id = recorder.beginExchange(callId, requestInfo(message.request))
      if (id !== undefined) exchanges.set(message.request, id)
    }),
    [UNDICI_CHANNELS.bodyChunkSent]: guard('http request body', message => {
      const id = exchangeOf(message)
      const bytes = id === undefined ? undefined : chunkBytes(message.chunk)
      if (bytes !== undefined) recorder.exchangeBody(id, 'request', bytes)
    }),
    [UNDICI_CHANNELS.headers]: guard('http response headers', message => {
      const id = exchangeOf(message)
      if (id !== undefined) recorder.exchangeResponse(id, responseInfo(message.response))
    }),
    [UNDICI_CHANNELS.bodyChunkReceived]: guard('http response body', message => {
      const id = exchangeOf(message)
      const bytes = id === undefined ? undefined : chunkBytes(message.chunk)
      if (bytes !== undefined) recorder.exchangeBody(id, 'response', bytes)
    }),
    [UNDICI_CHANNELS.trailers]: guard('http complete', message => {
      const id = exchangeOf(message)
      if (id !== undefined) recorder.exchangeEnd(id)
    }),
    [UNDICI_CHANNELS.error]: guard('http error', message => {
      const id = exchangeOf(message)
      if (id !== undefined) recorder.exchangeEnd(id, message.error)
    })
  }

  return {
    /** Run `fn` with `callId` as the HTTP attribution context. */
    run(callId, fn) {
      return context.run(callId, fn)
    },
    start() {
      if (subscribed) return
      for (const [name, handler] of Object.entries(handlers)) diagnosticsChannel.subscribe(name, handler)
      subscribed = true
    },
    stop() {
      if (!subscribed) return
      for (const [name, handler] of Object.entries(handlers)) diagnosticsChannel.unsubscribe(name, handler)
      subscribed = false
    },
    get active() {
      return subscribed
    }
  }
}

/**
 * Wrap one waterfall `next()` so every chunk is recorded and forwarded
 * unchanged. Recorder failures are reported and swallowed; failures of the
 * observed stream, downstream middleware and the consumer keep their original
 * behavior, including early `return()` from the consumer.
 * @param {import('./recorder.js').TraceRecorder} recorder
 * @param {{ run<T>(callId: string, fn: () => T): T }} capture
 * @param {unknown} options - frozen GenerateOptions
 * @param {() => AsyncIterable<unknown>} next
 * @param {ReportError} report
 * @returns {AsyncIterable<unknown>}
 */
export function observeStream(recorder, capture, options, next, report) {
  let id
  try {
    id = recorder.begin(options)
  } catch (error) {
    report(error, 'begin')
    return next()
  }
  const safe = (stage, fn) => {
    try { fn() } catch (error) { report(error, stage) }
  }
  let source
  try {
    source = capture.run(id, next)
  } catch (error) {
    safe('end', () => recorder.end(id, error))
    throw error
  }
  return (async function* traced() {
    let iterator
    let finished = false
    try {
      iterator = capture.run(id, () => source[Symbol.asyncIterator]())
      while (true) {
        const step = await capture.run(id, () => iterator.next())
        if (step.done) {
          finished = true
          break
        }
        safe('chunk', () => recorder.chunk(id, step.value))
        yield step.value
      }
    } catch (error) {
      finished = true
      safe('end', () => recorder.end(id, error))
      throw error
    } finally {
      if (!finished) {
        // The consumer stopped early: forward the close like `yield*` would.
        safe('end', () => recorder.end(id))
        if (typeof iterator?.return === 'function') await capture.run(id, () => iterator.return())
      } else if (recorder.calls.get(id)?.endedAt === undefined) {
        safe('end', () => recorder.end(id))
      }
    }
  })()
}
