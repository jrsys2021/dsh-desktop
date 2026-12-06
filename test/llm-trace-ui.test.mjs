// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { executeTraceRequest } from '../packages/dsh-desktop-llm-trace/index.js'
import { TraceRecorder } from '../packages/dsh-desktop-llm-trace/recorder.js'
import { createHttpCapture, observeStream } from '../packages/dsh-desktop-llm-trace/capture.js'

beforeEach(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true })
afterEach(() => {
  document.body.replaceChildren()
  document.head.replaceChildren()
  delete globalThis.IS_REACT_ACT_ENVIRONMENT
})

/** Load client.js against a Host recorder, with the RPC served in-process. */
async function load(recorder) {
  const source = await readFile(resolve('packages/dsh-desktop-llm-trace/client.js'), 'utf8')
  const capture = createHttpCapture(recorder, error => { throw error })
  let definition
  const dictionaries = new Map()
  const effects = []
  const registrations = []
  const tabs = []
  const requests = []
  vm.runInNewContext(source, {
    document, console, Error, setTimeout, clearTimeout, AbortController, AbortSignal, URL, Blob,
    window: { __ModuleLoader__: { load: value => { definition = value } }, confirm: () => true }
  })
  const plugin = definition.factory(id => {
    if (id === 'react') return React
    throw new Error(id)
  })
  expect(plugin.inject).toEqual(['slots', 'locale', 'connection', 'sidebarRightTabs'])
  plugin.apply({
    effect: setup => { const cleanup = setup(); if (cleanup) effects.push(cleanup) },
    locale: {
      register: (ns, messages) => { dictionaries.set(ns, messages); return () => dictionaries.delete(ns) },
      bind: ns => (key, params = {}) => {
        const template = dictionaries.get(ns)?.zh?.[key]
        if (!template) throw new Error(`Missing ${ns}:${key}`)
        return template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match)
      }
    },
    slots: {
      inject: (_name, callback) => callback(),
      register: (config, component) => { registrations.push({ config, component }); return () => {} }
    },
    sidebarRightTabs: { register: definition => { tabs.push(definition); return () => tabs.splice(tabs.indexOf(definition), 1) } },
    connection: {
      rpc: {
        call: async (channel, method, payload, signal) => {
          expect([channel, method]).toEqual(['/api', 'llm-trace'])
          requests.push(payload)
          return executeTraceRequest(recorder, capture, payload, signal)
        }
      }
    }
  })
  return { registrations, effects, dictionaries, tabs, requests, capture }
}

async function mount(recorder, visible = true) {
  const loaded = await load(recorder)
  const registration = loaded.registrations.find(item => item.config.name === 'sidebar.right.pane.tab')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const tabInfo = { tab: { visible } }
  const render = () => act(async () => {
    root.render(React.createElement(registration.component, { ...registration.config.inject(), sessionId: 's1', useTabInfo: () => tabInfo }))
  })
  await render()
  return {
    ...loaded, registration, container,
    async settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) }) },
    async click(element) { await act(async () => { element.click() }) },
    button(text) { return [...container.querySelectorAll('button')].find(item => item.textContent === text) },
    async hide() { tabInfo.tab = { visible: false }; await render() },
    async dispose() {
      await act(async () => { root.unmount() })
      for (const cleanup of loaded.effects.reverse()) cleanup()
    }
  }
}

async function* chunks() {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text: 'Hello there' }
  yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 2 } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

const options = Object.freeze({
  provider: 'deepseek', model: 'deepseek-v4-flash', sessionId: 's1',
  messages: Object.freeze([Object.freeze({ role: 'user', content: Object.freeze([Object.freeze({ type: 'text', text: 'hi model' })]) })])
})

it('keeps the same keys in both base locales and registers a sidebar page type', async () => {
  const { dictionaries, tabs, registrations } = await load(new TraceRecorder())
  const { zh, en } = dictionaries.get('desktop.llmTrace')
  expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
  expect(tabs).toHaveLength(1)
  expect(tabs[0]).toMatchObject({ id: 'dsh-desktop-llm-trace', kind: 'llm-trace' })
  expect(tabs[0].patterns).toBeUndefined()
  expect(registrations[0].config).toMatchObject({ name: 'sidebar.right.pane.tab', key: 'dsh-desktop-llm-trace' })
})

it('starts off, records after the user enables it, and shows request, response and HTTP views', async () => {
  const recorder = new TraceRecorder()
  const view = await mount(recorder)
  try {
    await view.settle()
    expect(view.container.textContent).toContain('记录未开启')
    expect(recorder.enabled).toBe(false)

    await view.click(view.button('开始记录'))
    await view.settle()
    expect(recorder.enabled).toBe(true)
    expect(view.container.querySelector('[role=status]').textContent).toBe('正在记录')

    await act(async () => {
      for await (const _ of observeStream(recorder, view.capture, options, chunks, error => { throw error })) { /* drain */ }
    })
    await view.settle()
    const row = view.container.querySelector('[role=option]')
    expect(row.textContent).toContain('deepseek-v4-flash')
    expect(row.textContent).toContain('完成')
    expect(row.textContent).toContain('输入 12 / 输出 2')
    expect(row.textContent).toContain('Hello there')

    await view.click(row)
    await view.settle()
    expect(view.container.querySelector('[role=tabpanel]').textContent).toContain('hi model')
    expect(view.container.querySelector('[role=tabpanel]').textContent).toContain('本轮新增')

    await view.click(view.button('响应'))
    expect(view.container.querySelector('[role=tabpanel]').textContent).toContain('Hello there')
    await view.click(view.button('HTTP 报文'))
    expect(view.container.querySelector('[role=tabpanel]').textContent).toContain('没有捕获到 HTTP 报文')

    await view.click(view.button('清空'))
    await view.settle()
    expect(view.container.querySelector('[role=option]')).toBeNull()
    expect(recorder.calls.size).toBe(0)
  } finally {
    await view.dispose()
    view.capture.stop()
  }
})

it('stops long polling when the tab is hidden and removes its styles on dispose', async () => {
  const recorder = new TraceRecorder()
  const view = await mount(recorder)
  await view.settle()
  expect(document.getElementById('dsh-desktop-llm-trace-css')).not.toBeNull()
  await view.hide()
  // Waking the recorder must not reach a poll that belongs to a hidden tab.
  const before = view.requests.length
  recorder.touch()
  await view.settle()
  expect(view.requests.length).toBe(before)
  expect(recorder.waiters.size).toBe(0)
  await view.dispose()
  expect(document.getElementById('dsh-desktop-llm-trace-css')).toBeNull()
})
