window.__ModuleLoader__.load({
  id: 'dsh-desktop-llm-trace',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    const React = require('react')
    const h = React.createElement

    const NS = 'desktop.llmTrace'
    const TAB_ID = 'dsh-desktop-llm-trace'
    const TAB_KIND = 'llm-trace'
    const STYLE_ID = 'dsh-desktop-llm-trace-css'
    const POLL_WAIT_MS = 20_000
    const RETRY_MS = 3_000
    // Every streamed chunk wakes the long poll; batch updates at this interval.
    const POLL_MIN_INTERVAL_MS = 250
    const DETAIL_REFRESH_MS = 1_000
    const TEXT_PREVIEW_CHARS = 200_000

    const zh = {
      'tab.title': '模型调用',
      'tab.description': '实时查看智能体与大模型之间的请求、响应和原始 HTTP 报文',
      'toolbar.record': '记录',
      'toolbar.recording': '正在记录',
      'toolbar.paused': '未记录',
      'toolbar.scope': '范围',
      'toolbar.scopeSession': '当前会话',
      'toolbar.scopeAll': '全部会话',
      'toolbar.clear': '清空',
      'toolbar.export': '导出 JSON',
      'toolbar.exporting': '正在导出…',
      'off.title': '记录未开启',
      'off.body': '开启后，本次 Harness 运行期间的模型请求、响应和原始 HTTP 报文会保存在内存中，重启后清空。请求内容可能包含文件、工具输出等敏感信息；认证头和密钥参数会被遮盖。',
      'off.enable': '开始记录',
      'empty': '还没有模型调用。发送一条消息后会在这里出现。',
      'loading': '加载中…',
      'error.poll': '无法获取调用记录，稍后自动重试：{message}',
      'error.detail': '无法加载详情：{message}',
      'error.action': '操作失败：{message}',
      'export.confirm': '导出文件将包含完整的对话内容和请求报文（认证信息已遮盖）。确定导出吗？',
      'status.streaming': '进行中',
      'status.done': '完成',
      'status.error': '错误',
      'status.aborted': '已中止',
      'purpose.chat': '对话',
      'row.messages': '{count} 条消息（新增 {added}）',
      'row.tokens': '输入 {input} / 输出 {output}',
      'row.duration': '{seconds} 秒',
      'row.firstToken': '首 token {seconds} 秒',
      'detail.select': '选择一条调用查看详情。',
      'detail.request': '请求',
      'detail.response': '响应',
      'detail.http': 'HTTP 报文',
      'detail.raw': '原始 JSON',
      'detail.params': '参数',
      'detail.system': 'System',
      'detail.messages': '消息（{count}）',
      'detail.newMessage': '本轮新增',
      'detail.tools': '工具定义（{count}）',
      'detail.noOutput': '暂无输出',
      'detail.truncated': '输出超过记录上限，已截断。',
      'detail.noHttp': '没有捕获到 HTTP 报文。适配器可能未使用 Node fetch，或请求发生在记录开启之前。',
      'detail.requestHeaders': '请求头',
      'detail.responseHeaders': '响应头',
      'detail.requestBody': '请求体',
      'detail.responseBody': '响应体',
      'detail.bytes': '{bytes} 字节',
      'detail.waiting': '等待响应…',
      'detail.showAll': '显示全部（{chars} 字符）',
      'detail.close': '关闭详情'
    }
    const en = {
      'tab.title': 'Model calls',
      'tab.description': 'Watch requests, responses and raw HTTP between the agent and models in real time',
      'toolbar.record': 'Record',
      'toolbar.recording': 'Recording',
      'toolbar.paused': 'Not recording',
      'toolbar.scope': 'Scope',
      'toolbar.scopeSession': 'This session',
      'toolbar.scopeAll': 'All sessions',
      'toolbar.clear': 'Clear',
      'toolbar.export': 'Export JSON',
      'toolbar.exporting': 'Exporting…',
      'off.title': 'Recording is off',
      'off.body': 'When on, model requests, responses and raw HTTP exchanges from this Harness run are kept in memory and cleared on restart. Requests may contain files, tool output and other sensitive data; auth headers and key parameters are masked.',
      'off.enable': 'Start recording',
      'empty': 'No model calls yet. They appear here after you send a message.',
      'loading': 'Loading…',
      'error.poll': 'Could not load calls, retrying shortly: {message}',
      'error.detail': 'Could not load details: {message}',
      'error.action': 'Action failed: {message}',
      'export.confirm': 'The export contains full conversation content and request payloads (credentials are masked). Export now?',
      'status.streaming': 'Streaming',
      'status.done': 'Done',
      'status.error': 'Error',
      'status.aborted': 'Aborted',
      'purpose.chat': 'Chat',
      'row.messages': '{count} messages ({added} new)',
      'row.tokens': 'in {input} / out {output}',
      'row.duration': '{seconds}s',
      'row.firstToken': 'first token {seconds}s',
      'detail.select': 'Select a call to see its details.',
      'detail.request': 'Request',
      'detail.response': 'Response',
      'detail.http': 'HTTP',
      'detail.raw': 'Raw JSON',
      'detail.params': 'Parameters',
      'detail.system': 'System',
      'detail.messages': 'Messages ({count})',
      'detail.newMessage': 'New this turn',
      'detail.tools': 'Tool definitions ({count})',
      'detail.noOutput': 'No output yet',
      'detail.truncated': 'Output exceeded the capture limit and was truncated.',
      'detail.noHttp': 'No HTTP exchange was captured. The adapter may not use Node fetch, or the request started before recording.',
      'detail.requestHeaders': 'Request headers',
      'detail.responseHeaders': 'Response headers',
      'detail.requestBody': 'Request body',
      'detail.responseBody': 'Response body',
      'detail.bytes': '{bytes} bytes',
      'detail.waiting': 'Waiting for response…',
      'detail.showAll': 'Show all ({chars} characters)',
      'detail.close': 'Close details'
    }

    const CSS = `
.dlt-root{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--dsw-alias-label-primary);font-size:12px}
.dlt-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.dlt-toolbar select,.dlt-btn{font:inherit;color:inherit;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:3px 8px}
.dlt-btn{cursor:pointer}
.dlt-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dlt-btn:disabled{opacity:.5;cursor:default}
.dlt-btn:focus-visible,.dlt-row:focus-visible,.dlt-tab:focus-visible,.dlt-root summary:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.dlt-btn[aria-pressed=true]{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary)}
.dlt-spacer{flex:1}
.dlt-status{color:var(--dsw-alias-label-secondary)}
.dlt-alert{margin:8px 10px;color:var(--dsw-alias-state-error-primary)}
.dlt-body{display:flex;flex-direction:column;flex:1;min-height:0}
.dlt-list{flex:1 1 40%;min-height:80px;overflow:auto}
.dlt-row{display:block;width:100%;text-align:left;font:inherit;color:inherit;background:none;border:0;border-bottom:1px solid var(--dsw-alias-border-l2);padding:6px 10px;cursor:pointer}
.dlt-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dlt-row[aria-selected=true]{background:var(--dsw-alias-bg-layer-2)}
.dlt-row-head{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.dlt-row-meta{color:var(--dsw-alias-label-secondary);margin-top:2px;display:flex;gap:8px;flex-wrap:wrap}
.dlt-row-preview{color:var(--dsw-alias-label-tertiary);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dlt-badge{border:1px solid var(--dsw-alias-border-l2);border-radius:4px;padding:0 4px}
.dlt-badge[data-status=error]{color:var(--dsw-alias-state-error-primary);border-color:currentColor}
.dlt-badge[data-status=done]{color:var(--dsw-alias-state-success-primary);border-color:currentColor}
.dlt-badge[data-status=streaming]{color:var(--dsw-alias-state-business-primary);border-color:currentColor}
.dlt-detail{flex:1 1 60%;min-height:120px;display:flex;flex-direction:column;border-top:1px solid var(--dsw-alias-border-l2)}
.dlt-tabs{display:flex;gap:2px;padding:4px 8px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.dlt-tab{font:inherit;color:var(--dsw-alias-label-secondary);background:none;border:0;border-bottom:2px solid transparent;padding:4px 8px;cursor:pointer}
.dlt-tab[aria-selected=true]{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-state-business-primary)}
.dlt-panel{flex:1;overflow:auto;padding:8px 10px}
.dlt-root details{margin:4px 0;border:1px solid var(--dsw-alias-border-l2);border-radius:6px}
.dlt-root summary{cursor:pointer;padding:4px 8px;color:var(--dsw-alias-label-secondary)}
.dlt-root details[data-new=true]>summary{color:var(--dsw-alias-state-business-primary)}
.dlt-pre{margin:0;padding:6px 8px;white-space:pre-wrap;word-break:break-word;font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:11px;max-height:480px;overflow:auto;background:var(--dsw-alias-bg-layer-1)}
.dlt-kv{display:grid;grid-template-columns:max-content 1fr;gap:2px 10px;padding:6px 8px;font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:11px;word-break:break-all}
.dlt-kv dt{color:var(--dsw-alias-label-secondary)}
.dlt-kv dd{margin:0}
.dlt-note{color:var(--dsw-alias-label-tertiary);padding:4px 0}
.dlt-empty{padding:16px 10px;color:var(--dsw-alias-label-secondary)}
.dlt-empty h3{margin:0 0 6px;font-size:13px;color:var(--dsw-alias-label-primary)}
`

    function installStyles() {
      if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.setAttribute('data-plugin-css', TAB_ID)
      style.textContent = CSS
      document.head.appendChild(style)
      return () => style.remove()
    }

    function errorMessage(error) {
      return error instanceof Error ? error.message : String(error)
    }

    function isAbort(error) {
      return error?.name === 'AbortError' || error?.name === 'TimeoutError'
    }

    /**
     * One shared poller per plugin instance. Tabs retain it while visible;
     * the long poll stops when no visible tab remains.
     */
    function createTraceStore(connection) {
      let state = { enabled: false, loaded: false, cursor: 0, calls: [], error: '', busy: false }
      const listeners = new Set()
      let retained = 0
      let controller
      let disposed = false
      let generation = 0

      const publish = (change) => {
        state = { ...state, ...change }
        for (const listener of listeners) listener()
      }

      async function call(payload, signal, timeoutMs = 10_000) {
        const timeout = AbortSignal.timeout(timeoutMs)
        const combined = signal ? AbortSignal.any([timeout, signal]) : timeout
        const result = await connection.rpc.call('/api', 'llm-trace', payload, combined)
        combined.throwIfAborted()
        if (!result?.ok) throw new Error(result?.error?.message ?? 'trace request failed')
        return result.value
      }

      function merge(update, reset) {
        const live = new Set(update.live)
        const byId = new Map(reset ? [] : state.calls.filter(item => live.has(item.id)).map(item => [item.id, item]))
        for (const item of update.calls) byId.set(item.id, item)
        const calls = update.live.map(id => byId.get(id)).filter(Boolean)
        publish({ enabled: update.enabled, cursor: update.cursor, calls, loaded: true, error: '' })
      }

      function pause(ms, signal) {
        return new Promise(resolve => {
          const timer = setTimeout(resolve, ms)
          signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
        })
      }

      async function loop(own, signal) {
        let cursor = 0
        while (!signal.aborted && own === generation) {
          try {
            const update = await call({ endpoint: 'since', cursor, waitMs: cursor === 0 ? 0 : POLL_WAIT_MS }, signal, POLL_WAIT_MS + 10_000)
            if (own !== generation) return
            merge(update, cursor === 0)
            cursor = update.cursor
            await pause(POLL_MIN_INTERVAL_MS, signal)
          } catch (error) {
            if (signal.aborted || own !== generation) return
            publish({ error: errorMessage(error), loaded: true })
            cursor = 0
            await pause(RETRY_MS, signal)
          }
        }
      }

      function start() {
        if (controller || disposed) return
        controller = new AbortController()
        generation += 1
        void loop(generation, controller.signal)
      }

      function stop() {
        controller?.abort()
        controller = undefined
        generation += 1
      }

      async function action(payload) {
        if (state.busy) return
        publish({ busy: true })
        try {
          const update = await call(payload)
          // Restart the poll from scratch so the new state is authoritative.
          merge(update, true)
          if (controller) { stop(); start() }
        } catch (error) {
          publish({ error: errorMessage(error) })
        } finally {
          publish({ busy: false })
        }
      }

      return {
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        getSnapshot: () => state,
        retain() {
          retained += 1
          start()
          return () => {
            retained -= 1
            if (retained <= 0) stop()
          }
        },
        setEnabled: (enabled) => action({ endpoint: 'set-enabled', enabled }),
        clear: () => action({ endpoint: 'clear' }),
        detail: (id, signal) => call({ endpoint: 'detail', id }, signal, 30_000),
        dispose() {
          disposed = true
          stop()
          listeners.clear()
        }
      }
    }

    function useStore(store) {
      return React.useSyncExternalStore(store.subscribe, store.getSnapshot)
    }

    function seconds(from, to) {
      if (from === undefined || to === undefined) return undefined
      return ((to - from) / 1000).toFixed(1)
    }

    function timeOf(ms) {
      const date = new Date(ms)
      return date.toLocaleTimeString(undefined, { hour12: false }) + '.' + String(date.getMilliseconds()).padStart(3, '0')
    }

    function StatusBadge({ status, t }) {
      return h('span', { className: 'dlt-badge', 'data-status': status }, t(`status.${status}`))
    }

    function CallRow({ item, selected, onSelect, t }) {
      const meta = [t('row.messages', { count: item.messageCount, added: item.newMessageCount })]
      if (item.usage) meta.push(t('row.tokens', { input: item.usage.inputTokens + (item.usage.cacheReadTokens ?? 0), output: item.usage.outputTokens }))
      const first = seconds(item.startedAt, item.firstTokenAt)
      if (first !== undefined) meta.push(t('row.firstToken', { seconds: first }))
      const total = seconds(item.startedAt, item.endedAt)
      if (total !== undefined) meta.push(t('row.duration', { seconds: total }))
      for (const http of item.http) meta.push(`${http.method} ${http.status ?? '…'}`)
      return h('button', {
        type: 'button', role: 'option', className: 'dlt-row', 'aria-selected': selected, onClick: () => onSelect(item.id)
      },
      h('div', { className: 'dlt-row-head' },
        h(StatusBadge, { status: item.status, t }),
        h('span', { className: 'dlt-badge' }, item.purpose ?? t('purpose.chat')),
        h('strong', null, item.model),
        h('span', { className: 'dlt-status' }, item.provider),
        h('span', { className: 'dlt-spacer' }),
        h('span', { className: 'dlt-status' }, timeOf(item.startedAt))),
      h('div', { className: 'dlt-row-meta' }, meta.map((text, index) => h('span', { key: index }, text))),
      item.error ? h('div', { className: 'dlt-row-meta', style: { color: 'var(--dsw-alias-state-error-primary)' } }, item.error) : null,
      item.preview ? h('div', { className: 'dlt-row-preview' }, item.preview) : null)
    }

    function LongText({ text, t }) {
      const [full, setFull] = React.useState(false)
      if (typeof text !== 'string') return null
      const long = text.length > TEXT_PREVIEW_CHARS && !full
      return h(React.Fragment, null,
        h('pre', { className: 'dlt-pre' }, long ? text.slice(0, TEXT_PREVIEW_CHARS) : text),
        long ? h('button', { type: 'button', className: 'dlt-btn', onClick: () => setFull(true) }, t('detail.showAll', { chars: text.length })) : null)
    }

    function pretty(value) {
      if (typeof value === 'string') {
        try { return JSON.stringify(JSON.parse(value), null, 2) } catch { return value }
      }
      return JSON.stringify(value, null, 2)
    }

    function Section({ title, open, isNew, children }) {
      return h('details', { open, 'data-new': isNew === true }, h('summary', null, title), children)
    }

    function KeyValues({ entries }) {
      return h('dl', { className: 'dlt-kv' }, entries.flatMap(([key, value], index) => [
        h('dt', { key: `k${index}` }, key), h('dd', { key: `v${index}` }, value)
      ]))
    }

    function messageTitle(message, index) {
      if (message === null) return `#${index}`
      const blocks = Array.isArray(message.content) ? message.content : []
      const first = blocks.find(block => typeof block?.text === 'string')?.text ?? blocks.map(block => block?.type).join(', ')
      return `#${index} ${message.role ?? ''} · ${String(first).slice(0, 80)}`
    }

    function RequestPanel({ detail, t }) {
      const { request } = detail
      const params = Object.entries({ provider: request.provider, model: request.model, purpose: request.purpose, sessionId: request.sessionId, ...request.params })
        .filter(([, value]) => value !== undefined).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)])
      return h(React.Fragment, null,
        h(Section, { title: t('detail.params'), open: true }, h(KeyValues, { entries: params })),
        request.system ? h(Section, { title: t('detail.system') }, h(LongText, { text: request.system, t })) : null,
        h(Section, { title: t('detail.messages', { count: request.messages.length }), open: true },
          request.messages.map((message, index) => h(Section, {
            key: index,
            isNew: index >= request.newFrom,
            title: (index >= request.newFrom ? `${t('detail.newMessage')} · ` : '') + messageTitle(message, index)
          }, h(LongText, { text: pretty(message), t })))),
        h(Section, { title: t('detail.tools', { count: request.tools.length }) }, h(LongText, { text: pretty(request.tools), t })))
    }

    function ResponsePanel({ detail, t }) {
      const { response } = detail
      return h(React.Fragment, null,
        response.blocks.length === 0 ? h('p', { className: 'dlt-note' }, t('detail.noOutput')) : null,
        response.blocks.map(block => h(Section, {
          key: block.index,
          open: true,
          title: [block.type, block.name, block.id].filter(Boolean).join(' · ')
        }, h(LongText, { text: block.type === 'tool-call' ? pretty(block.arguments ?? '') : (block.text ?? ''), t }))),
        response.truncated ? h('p', { className: 'dlt-note' }, t('detail.truncated')) : null,
        response.usage || response.finish ? h(KeyValues, {
          entries: [
            ...response.usage ? Object.entries(response.usage).map(([key, value]) => [key, String(value)]) : [],
            ...response.finish ? [['finish', JSON.stringify(response.finish)]] : []
          ]
        }) : null)
    }

    function BodyView({ body, t }) {
      return h(React.Fragment, null,
        h('p', { className: 'dlt-note' }, t('detail.bytes', { bytes: body.bytes }) + (body.note ? ` · ${body.note}` : '')),
        body.text !== undefined ? h(LongText, { text: body.text, t }) : null)
    }

    function HttpPanel({ detail, t }) {
      if (detail.exchanges.length === 0) return h('p', { className: 'dlt-note' }, t('detail.noHttp'))
      return detail.exchanges.map(exchange => h(Section, {
        key: exchange.id,
        open: true,
        title: `${exchange.method} ${exchange.url} → ${exchange.status ?? t('detail.waiting')} ${exchange.statusText ?? ''}${exchange.error ? ` · ${exchange.error}` : ''}`
      },
      h(Section, { title: t('detail.requestHeaders') }, h(KeyValues, { entries: exchange.requestHeaders })),
      h(Section, { title: t('detail.requestBody') }, h(BodyView, { body: exchange.requestBody, t })),
      h(Section, { title: t('detail.responseHeaders') }, h(KeyValues, { entries: exchange.responseHeaders })),
      h(Section, { title: t('detail.responseBody'), open: true }, h(BodyView, { body: exchange.responseBody, t }))))
    }

    const PANELS = [
      ['request', 'detail.request', RequestPanel],
      ['response', 'detail.response', ResponsePanel],
      ['http', 'detail.http', HttpPanel],
      ['raw', 'detail.raw', ({ detail, t }) => h(LongText, { text: JSON.stringify(detail, null, 2), t })]
    ]

    /** Loads one call's detail; refreshes while it streams and drops stale responses. */
    function useDetail(store, summary) {
      const [state, setState] = React.useState({ detail: undefined, error: '' })
      const id = summary?.id
      const rev = summary?.rev
      const streaming = summary?.status === 'streaming'
      const lastFetch = React.useRef(0)
      React.useEffect(() => { setState({ detail: undefined, error: '' }); lastFetch.current = 0 }, [id])
      React.useEffect(() => {
        if (id === undefined) return
        const controller = new AbortController()
        const delay = streaming ? Math.max(0, DETAIL_REFRESH_MS - (Date.now() - lastFetch.current)) : 0
        const timer = setTimeout(() => {
          lastFetch.current = Date.now()
          store.detail(id, controller.signal)
            .then(detail => { if (!controller.signal.aborted) setState({ detail, error: '' }) })
            .catch(error => { if (!controller.signal.aborted && !isAbort(error)) setState(previous => ({ ...previous, error: errorMessage(error) })) })
        }, delay)
        return () => { clearTimeout(timer); controller.abort() }
      }, [store, id, rev, streaming])
      return state
    }

    function DetailView({ store, summary, t }) {
      const [panel, setPanel] = React.useState('request')
      const { detail, error } = useDetail(store, summary)
      const Panel = PANELS.find(([key]) => key === panel)?.[2] ?? RequestPanel
      return h('section', { className: 'dlt-detail', 'aria-label': summary.model },
        h('div', { className: 'dlt-tabs', role: 'tablist' },
          PANELS.map(([key, label]) => h('button', {
            key, type: 'button', role: 'tab', className: 'dlt-tab', 'aria-selected': panel === key, onClick: () => setPanel(key)
          }, t(label)))),
        h('div', { className: 'dlt-panel', role: 'tabpanel' },
          error ? h('p', { className: 'dlt-alert', role: 'alert' }, t('error.detail', { message: error })) : null,
          detail === undefined ? (error ? null : h('p', { className: 'dlt-note', role: 'status' }, t('loading'))) : h(Panel, { detail, t })))
    }

    function download(name, value) {
      const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url
      link.download = name
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    }

    function TraceView(props) {
      const { store, t, sessionId, useTabInfo } = props
      // Older sidebar-right builds pass no hook; treat the tab as visible there.
      const info = typeof useTabInfo === 'function' ? useTabInfo() : undefined
      const visible = info?.tab?.visible !== false
      const state = useStore(store)
      const [scope, setScope] = React.useState('session')
      const [selected, setSelected] = React.useState()
      const [exporting, setExporting] = React.useState(false)
      const [exportError, setExportError] = React.useState('')

      React.useEffect(() => visible ? store.retain() : undefined, [store, visible])
      React.useEffect(() => {
        if (!exporting) return
        const controller = new AbortController()
        const calls = state.calls.filter(item => scope === 'all' || item.sessionId === sessionId)
        ;(async () => {
          const details = []
          for (const item of calls) {
            try { details.push(await store.detail(item.id, controller.signal)) } catch (error) { if (controller.signal.aborted) return; if (!isAbort(error)) details.push({ id: item.id, error: errorMessage(error) }) }
          }
          if (!controller.signal.aborted) download(`llm-trace-${new Date().toISOString().replace(/[:.]/g, '-')}.json`, details)
        })().catch(error => setExportError(errorMessage(error))).finally(() => { if (!controller.signal.aborted) setExporting(false) })
        return () => controller.abort()
        // Export snapshots the list at the moment the user asked; later list
        // updates must not restart a running export.
      }, [exporting])

      const calls = React.useMemo(
        () => state.calls.filter(item => scope === 'all' || item.sessionId === sessionId).slice().reverse(),
        [state.calls, scope, sessionId])
      const summary = calls.find(item => item.id === selected)

      const onExport = () => {
        setExportError('')
        if (window.confirm(t('export.confirm'))) setExporting(true)
      }

      return h('div', { className: 'dlt-root' },
        h('div', { className: 'dlt-toolbar' },
          h('button', {
            type: 'button', className: 'dlt-btn', 'aria-pressed': state.enabled, disabled: state.busy || !state.loaded,
            onClick: () => store.setEnabled(!state.enabled)
          }, t('toolbar.record')),
          h('span', { className: 'dlt-status', role: 'status', 'aria-live': 'polite' }, state.enabled ? t('toolbar.recording') : t('toolbar.paused')),
          h('span', { className: 'dlt-spacer' }),
          h('label', null, t('toolbar.scope'), ' ',
            h('select', { value: scope, onChange: event => setScope(event.target.value) },
              h('option', { value: 'session' }, t('toolbar.scopeSession')),
              h('option', { value: 'all' }, t('toolbar.scopeAll')))),
          h('button', { type: 'button', className: 'dlt-btn', disabled: state.busy || state.calls.length === 0, onClick: () => { setSelected(undefined); store.clear() } }, t('toolbar.clear')),
          h('button', { type: 'button', className: 'dlt-btn', disabled: exporting || calls.length === 0, onClick: onExport }, exporting ? t('toolbar.exporting') : t('toolbar.export'))),
        state.error ? h('p', { className: 'dlt-alert', role: 'alert' }, t('error.poll', { message: state.error })) : null,
        exportError ? h('p', { className: 'dlt-alert', role: 'alert' }, t('error.action', { message: exportError })) : null,
        !state.loaded
          ? h('p', { className: 'dlt-empty', role: 'status' }, t('loading'))
          : !state.enabled && calls.length === 0
            ? h('div', { className: 'dlt-empty' },
              h('h3', null, t('off.title')),
              h('p', null, t('off.body')),
              h('button', { type: 'button', className: 'dlt-btn', disabled: state.busy, onClick: () => store.setEnabled(true) }, t('off.enable')))
            : h('div', { className: 'dlt-body' },
              h('div', { className: 'dlt-list', role: 'listbox', 'aria-label': t('tab.title') },
                calls.length === 0 ? h('p', { className: 'dlt-empty' }, t('empty')) : calls.map(item => h(CallRow, {
                  key: item.id, item, selected: item.id === selected, onSelect: id => setSelected(id === selected ? undefined : id), t
                }))),
              summary ? h(DetailView, { key: summary.id, store, summary, t }) : h('p', { className: 'dlt-empty' }, t('detail.select'))))
    }

    const inject = ['slots', 'locale', 'connection', 'sidebarRightTabs']
    function apply(ctx) {
      ctx.effect(installStyles, 'dsh-desktop-llm-trace: styles')
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-desktop-llm-trace: dictionaries')
      const t = ctx.locale.bind(NS)
      const store = createTraceStore(ctx.connection)
      ctx.effect(() => () => store.dispose(), 'dsh-desktop-llm-trace: poller')
      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: TAB_ID,
        kind: TAB_KIND,
        title: () => t('tab.title'),
        keepMounted: true,
        guide: [{ id: 'open', order: 70, title: () => t('tab.title'), description: () => t('tab.description') }]
      }), 'dsh-desktop-llm-trace: sidebar tab')
      ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab',
        key: TAB_ID,
        locale: NS,
        inject: () => ({ store, t })
      }, TraceView))
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  }
})
