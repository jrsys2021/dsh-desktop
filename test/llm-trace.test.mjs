import http from 'node:http'
import zlib from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import * as plugin from '../packages/dsh-desktop-llm-trace/index.js'
import { TraceRecorder } from '../packages/dsh-desktop-llm-trace/recorder.js'
import { createHttpCapture, observeStream } from '../packages/dsh-desktop-llm-trace/capture.js'
import { decodeBody, redactHeaders, redactUrl } from '../packages/dsh-desktop-llm-trace/http-format.js'
import { headerPairs } from '../packages/dsh-desktop-llm-trace/upstream-api.js'

const CHUNKS = Object.freeze([
  { type: 'block-start', index: 0, blockType: 'reasoning' },
  { type: 'reasoning-delta', index: 0, text: 'think' },
  { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'think' } },
  { type: 'block-start', index: 1, blockType: 'text' },
  { type: 'text-delta', index: 1, text: 'Hel' },
  { type: 'text-delta', index: 1, text: 'lo' },
  { type: 'tool-call-delta', index: 2, id: 'call_1', name: 'read', argumentsDelta: '{"p":' },
  { type: 'tool-call-delta', index: 2, id: 'call_1', argumentsDelta: '1}' },
  { type: 'usage', usage: { inputTokens: 10, outputTokens: 3 } },
  { type: 'finish', reason: { kind: 'tool-calls' } }
])

const message = (role, text) => Object.freeze({ role, content: Object.freeze([Object.freeze({ type: 'text', text })]) })
const SYSTEM = message('system', 'You are helpful')
const USER = message('user', 'hi')

function request(overrides = {}) {
  return Object.freeze({ provider: 'p', model: 'm', sessionId: 's1', messages: Object.freeze([SYSTEM, USER]), tools: Object.freeze([{ name: 'read' }]), ...overrides })
}

async function* source(chunks = CHUNKS, onClose) {
  try {
    for (const chunk of chunks) yield chunk
  } finally {
    onClose?.()
  }
}

async function collect(iterable, limit = Infinity) {
  const out = []
  for await (const chunk of iterable) {
    out.push(chunk)
    if (out.length >= limit) break
  }
  return out
}

function noReport(error) {
  throw error
}

/** Plugin in a real Cordis context, with a fake Connection capturing the route. */
async function mounted() {
  const ctx = new Context()
  const routes = []
  ctx.provide('connection', { fetch: { register: route => routes.push(route) } })
  await ctx.plugin(plugin)
  await new Promise(resolve => setTimeout(resolve, 0))
  const call = async payload => {
    const response = await routes[0].fetch(new Request('http://host/api/llm-trace', {
      method: 'POST', body: JSON.stringify({ type: 'client-request', rpcId: 'r1', method: 'llm-trace', payload })
    }))
    return (await response.json()).result
  }
  return { ctx, routes, call }
}

const servers = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))))
})

async function provider() {
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', data => { body += data })
    req.on('end', () => {
      if (req.url.startsWith('/gzip')) {
        res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' })
        res.end(zlib.gzipSync(JSON.stringify({ echo: body })))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'set-cookie': 'sid=abc' })
      res.write('data: {"delta":"Hel"}\n\n')
      setTimeout(() => res.end('data: {"delta":"lo"}\n\n'), 5)
    })
  })
  servers.push(server)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${server.address().port}`
}

describe('llm trace stream observation', () => {
  it('forwards every chunk unchanged and folds the response view', async () => {
    const recorder = new TraceRecorder()
    const capture = createHttpCapture(recorder, noReport)
    const out = await collect(observeStream(recorder, capture, request(), () => source(), noReport))
    expect(out).toEqual(CHUNKS)
    out.forEach((chunk, index) => expect(chunk).toBe(CHUNKS[index]))

    const [summary] = recorder.since(0).calls
    expect(summary).toMatchObject({ status: 'done', provider: 'p', model: 'm', messageCount: 2, newMessageCount: 2, toolCount: 1, preview: 'Hello' })
    const detail = recorder.detail(summary.id)
    expect(detail.request.messages).toEqual([JSON.parse(JSON.stringify(SYSTEM)), JSON.parse(JSON.stringify(USER))])
    expect(detail.response.blocks).toEqual([
      { index: 0, type: 'reasoning', closed: true, text: 'think' },
      { index: 1, type: 'text', closed: false, text: 'Hello' },
      { index: 2, type: 'tool-call', closed: false, arguments: '{"p":1}', id: 'call_1', name: 'read' }
    ])
    expect(detail.response.usage).toEqual({ inputTokens: 10, outputTokens: 3 })
  })

  it('keeps the model call alive when the recorder throws', async () => {
    const recorder = new TraceRecorder()
    recorder.chunk = () => { throw new Error('recorder bug') }
    const reports = []
    const out = await collect(observeStream(recorder, createHttpCapture(recorder, noReport), request(), () => source(), (error, stage) => reports.push(stage)))
    expect(out).toEqual(CHUNKS)
    expect(reports).toContain('chunk')

    const broken = new TraceRecorder()
    broken.begin = () => { throw new Error('begin bug') }
    const passthrough = source()
    expect(observeStream(broken, createHttpCapture(broken, noReport), request(), () => passthrough, () => {})).toBe(passthrough)
  })

  it('forwards an early consumer stop to the source and records it as aborted', async () => {
    const recorder = new TraceRecorder()
    let closed = false
    const out = await collect(observeStream(recorder, createHttpCapture(recorder, noReport), request(), () => source(CHUNKS, () => { closed = true }), noReport), 2)
    expect(out).toHaveLength(2)
    expect(closed).toBe(true)
    expect(recorder.since(0).calls[0]).toMatchObject({ status: 'aborted', error: 'stream closed before finish' })
  })

  it('rethrows downstream failures after recording them', async () => {
    const recorder = new TraceRecorder()
    async function* failing() {
      yield CHUNKS[0]
      throw new Error('middleware failed')
    }
    await expect(collect(observeStream(recorder, createHttpCapture(recorder, noReport), request(), failing, noReport))).rejects.toThrow('middleware failed')
    expect(recorder.since(0).calls[0]).toMatchObject({ status: 'error', error: 'Error: middleware failed' })
  })

  it('marks only the messages appended since the previous call of the same session and purpose', async () => {
    const recorder = new TraceRecorder()
    const capture = createHttpCapture(recorder, noReport)
    await collect(observeStream(recorder, capture, request(), () => source(), noReport))
    await collect(observeStream(recorder, capture, request({ purpose: 'title' }), () => source(), noReport))
    await collect(observeStream(recorder, capture, request({ messages: Object.freeze([SYSTEM, USER, message('assistant', 'Hello'), message('user', 'more')]) }), () => source(), noReport))
    const calls = recorder.since(0).calls
    expect(calls.map(call => call.newMessageCount)).toEqual([2, 2, 2])
    expect(recorder.detail(calls[2].id).request.newFrom).toBe(2)
    // SYSTEM and USER are stored once despite three references.
    expect(recorder.messages.size).toBe(4)
  })
})

describe('llm trace memory bounds', () => {
  it('evicts the oldest settled calls and releases their shared messages', async () => {
    const recorder = new TraceRecorder({ maxCalls: 2 })
    const capture = createHttpCapture(recorder, noReport)
    for (const text of ['a', 'b', 'c']) {
      await collect(observeStream(recorder, capture, request({ messages: Object.freeze([SYSTEM, message('user', text)]) }), () => source(), noReport))
    }
    const { live } = recorder.since(0)
    expect(live).toEqual(['c2', 'c3'])
    expect(recorder.detail('c1')).toBeUndefined()
    expect(recorder.messages.size).toBe(3)
    recorder.clear()
    expect(recorder.messages.size).toBe(0)
    expect(recorder.totalBytes).toBe(0)
  })

  it('truncates oversized output and bodies instead of growing without limit', () => {
    const recorder = new TraceRecorder({ maxOutputChars: 4, maxBodyBytes: 3 })
    const id = recorder.begin(request())
    recorder.chunk(id, { type: 'text-delta', index: 0, text: 'abcdef' })
    const exchange = recorder.beginExchange(id, { method: 'POST', url: 'http://x/', headers: [] })
    recorder.exchangeBody(exchange, 'request', Buffer.from('12345'))
    recorder.end(id)
    const detail = recorder.detail(id)
    expect(detail.response).toMatchObject({ truncated: true, blocks: [{ text: 'abcd' }] })
    expect(detail.exchanges[0].requestBody).toMatchObject({ text: '123', bytes: 3, note: 'truncated at capture limit' })
  })
})

describe('llm trace raw HTTP capture', () => {
  it('records the exchange made inside a traced call, masks credentials and inflates gzip', async () => {
    const base = await provider()
    const recorder = new TraceRecorder()
    const capture = createHttpCapture(recorder, noReport)
    capture.start()
    try {
      async function* adapter(path) {
        const response = await fetch(`${base}${path}?key=SECRETQUERY&alt=sse`, {
          method: 'POST',
          headers: { authorization: 'Bearer SECRETKEY', 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'm', path })
        })
        await response.text()
        yield* source()
      }
      await Promise.all([
        collect(observeStream(recorder, capture, request(), () => adapter('/sse'), noReport)),
        collect(observeStream(recorder, capture, request({ sessionId: 's2' }), () => adapter('/gzip'), noReport)),
        fetch(`${base}/outside`, { method: 'POST', body: 'untraced' }).then(response => response.text())
      ])
      await new Promise(resolve => setTimeout(resolve, 20))

      const sse = recorder.detail(recorder.since(0, 's1').live[0]).exchanges
      const gzip = recorder.detail(recorder.since(0, 's2').live[0]).exchanges
      expect(sse).toHaveLength(1)
      expect(gzip).toHaveLength(1)
      expect(sse[0]).toMatchObject({ method: 'POST', status: 200, error: undefined })
      expect(sse[0].url).toBe(`${base}/sse?key=${encodeURIComponent('[redacted 11 chars]')}&alt=sse`)
      expect(sse[0].requestBody.text).toBe('{"model":"m","path":"/sse"}')
      expect(sse[0].responseBody.text).toBe('data: {"delta":"Hel"}\n\ndata: {"delta":"lo"}\n\n')
      expect(sse[0].endedAt).toBeDefined()
      expect(gzip[0].responseBody.text).toBe(JSON.stringify({ echo: '{"model":"m","path":"/gzip"}' }))
      const serialized = JSON.stringify([sse, gzip])
      expect(serialized).not.toContain('SECRETKEY')
      expect(serialized).not.toContain('SECRETQUERY')
      expect(serialized).not.toContain('sid=abc')
      expect(serialized).not.toContain('untraced')
    } finally {
      capture.stop()
    }
  })

  it('formats headers and bodies defensively', () => {
    expect(headerPairs(['a', 'b', Buffer.from('c'), Buffer.from('d')])).toEqual([['a', 'b'], ['c', 'd']])
    expect(headerPairs('a: b\r\nc: d\r\n')).toEqual([['a', 'b'], ['c', 'd']])
    expect(redactHeaders([['X-Api-Key', 'k123'], ['Accept', 'json'], ['x-session-token', 't']])).toEqual([
      ['X-Api-Key', '[redacted 4 chars]'], ['Accept', 'json'], ['x-session-token', '[redacted 1 chars]']
    ])
    expect(redactUrl('https://x/v1?alt=sse')).toBe('https://x/v1?alt=sse')
    expect(decodeBody(Buffer.from([1, 2]), [['content-type', 'image/png']], false)).toMatchObject({ bytes: 2, note: expect.stringContaining('binary') })
    expect(decodeBody(Buffer.from('xx'), [['content-encoding', 'gzip']], false).note).toMatch(/decode failed/)
  })
})

describe('llm trace plugin', () => {
  it('stays out of the stream until enabled, then records and serves long polls', async () => {
    const { ctx, routes, call } = await mounted()
    try {
      expect(routes.map(route => route.path)).toEqual(['/api/llm-trace'])
      const untouched = source()
      expect(ctx.waterfall('llm/stream', request(), () => untouched)).toBe(untouched)
      expect(await call({ endpoint: 'since', cursor: 0 })).toMatchObject({ ok: true, value: { enabled: false, live: [] } })

      const enabled = await call({ endpoint: 'set-enabled', enabled: true })
      expect(enabled).toMatchObject({ ok: true, value: { enabled: true } })
      const pending = call({ endpoint: 'since', cursor: enabled.value.cursor, waitMs: 5000, sessionId: 's1' })
      expect(await collect(ctx.waterfall('llm/stream', request(), () => source()))).toEqual(CHUNKS)
      const update = await pending
      expect(update.ok).toBe(true)
      expect(update.value.calls[0]).toMatchObject({ sessionId: 's1', model: 'm' })

      const detail = await call({ endpoint: 'detail', id: update.value.live[0] })
      expect(detail.value.request.tools).toEqual([{ name: 'read' }])
      expect(await call({ endpoint: 'detail', id: 'missing' })).toMatchObject({ ok: false })
      expect(await call({ endpoint: 'nope' })).toMatchObject({ ok: false })
      expect((await call({ endpoint: 'clear' })).value.live).toEqual([])
    } finally {
      await ctx.registry.delete(plugin)
    }
  })
})
