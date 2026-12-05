// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

beforeEach(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true })
afterEach(() => {
  document.body.replaceChildren()
  document.head.replaceChildren()
  delete globalThis.IS_REACT_ACT_ENVIRONMENT
  vi.restoreAllMocks()
})

// Mirrors the primitives Switch contract: a controlled role=switch button.
function Switch({ checked, onChange, label, disabled }) {
  return React.createElement('button', { type: 'button', role: 'switch', 'aria-checked': checked, 'aria-label': label, disabled, onClick: () => onChange(!checked) })
}

async function load(bridge) {
  const source = await readFile(resolve('packages/dsh-desktop-client-ui/client.js'), 'utf8')
  let definition
  const dictionaries = new Map()
  const effects = []
  const registrations = []
  vm.runInNewContext(source, {
    document, console, Error,
    window: { dshDesktop: bridge, __ModuleLoader__: { load: value => { definition = value } } }
  })
  const plugin = definition.factory(id => {
    if (id === 'react') return React
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Switch, Tooltip: ({ children }) => children }
    throw new Error(id)
  })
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
    }
  })
  return { registrations, effects, dictionaries }
}

async function mount(bridge) {
  const loaded = await load(bridge)
  const registration = loaded.registrations.find(item => item.config.id === 'desktop-builtin-plugins')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => { root.render(React.createElement(registration.component, registration.config.inject())) })
  return {
    ...loaded, registration, container,
    async click(selector) { await act(async () => { container.querySelector(selector).click() }) },
    async dispose() {
      await act(async () => { root.unmount() })
      for (const cleanup of loaded.effects.reverse()) cleanup()
    }
  }
}

const entries = (officeEnabled, officeLoaded = true) => [
  { name: 'dsh-desktop-office', enabled: officeEnabled, loaded: officeLoaded, description: 'raw' },
  { name: 'example-host-plugin', enabled: true, loaded: true, description: 'Example description' }
]

it('does not register the section without the normal-profile bridge', async () => {
  const { registrations, dictionaries } = await load({ openInFinder: vi.fn() })
  expect(registrations.some(item => item.config.id === 'desktop-builtin-plugins')).toBe(false)
  expect(dictionaries.has('dsh-desktop-builtin-plugins')).toBe(false)
})

it('switches a built-in plugin, shows the pending restart, and restarts on request', async () => {
  const bridge = {
    hostPlugins: {
      list: vi.fn(async () => ({ entries: entries(true), restartRequired: false })),
      setEnabled: vi.fn(async () => ({ ok: true, snapshot: { entries: entries(false), restartRequired: true } }))
    },
    restartHarness: vi.fn(async () => ({ ok: true }))
  }
  const view = await mount(bridge)
  try {
    expect(view.registration.config.name).toBe('settings.section')
    expect(view.registration.config.label()).toBe('桌面内置插件')
    const office = view.container.querySelector('[data-dsh-builtin-row="dsh-desktop-office"]')
    expect(office.querySelector('[data-dsh-builtin-name]').textContent).toBe('Office 文档')
    expect(office.querySelector('[role=switch]').getAttribute('aria-checked')).toBe('true')
    expect(office.querySelector('[role=switch]').getAttribute('aria-label')).toBe('启用 Office 文档')
    const other = view.container.querySelector('[data-dsh-builtin-row="example-host-plugin"]')
    expect(other.querySelector('[data-dsh-builtin-name]').textContent).toBe('example-host-plugin')
    expect(other.querySelector('[data-dsh-builtin-desc]').textContent).toBe('Example description')
    expect(view.container.querySelector('[data-dsh-builtin-action]')).toBeNull()

    await view.click('[data-dsh-builtin-row="dsh-desktop-office"] [role=switch]')
    expect(bridge.hostPlugins.setEnabled).toHaveBeenCalledWith('dsh-desktop-office', false)
    const state = view.container.querySelector('[data-dsh-builtin-row="dsh-desktop-office"] [data-dsh-builtin-state]')
    expect(state.textContent).toBe('已停用 · 重启后生效')
    expect(view.container.querySelector('[aria-live]').textContent).toContain('更改将在重启 Harness 后生效。')

    await view.click('[data-dsh-builtin-action]')
    expect(bridge.restartHarness).toHaveBeenCalledOnce()
    expect(document.querySelectorAll('#dsh-desktop-builtin-plugins-style')).toHaveLength(1)
  } finally { await view.dispose() }
  expect(document.getElementById('dsh-desktop-builtin-plugins-style')).toBeNull()
})

it('explains a market conflict and a save failure without changing the switch', async () => {
  const bridge = {
    hostPlugins: {
      list: vi.fn(async () => ({ entries: entries(false, false), restartRequired: false })),
      setEnabled: vi.fn()
        .mockResolvedValueOnce({ ok: false, reason: 'market-active' })
        .mockRejectedValueOnce(new Error('EACCES <raw>'))
    }
  }
  const view = await mount(bridge)
  try {
    await view.click('[data-dsh-builtin-row="dsh-desktop-office"] [role=switch]')
    expect(view.container.querySelector('[role=alert]').textContent).toBe('插件市场中已启用同名插件，请先在插件管理中停用它。')
    expect(view.container.querySelector('[data-dsh-builtin-row="dsh-desktop-office"] [role=switch]').getAttribute('aria-checked')).toBe('false')
    await view.click('[data-dsh-builtin-row="dsh-desktop-office"] [role=switch]')
    expect(view.container.querySelector('[role=alert]').textContent).toBe('无法保存开关：EACCES <raw>')
  } finally { await view.dispose() }
})

it('offers a retry when the list cannot be read', async () => {
  const bridge = {
    hostPlugins: {
      list: vi.fn()
        .mockRejectedValueOnce(new Error('ipc down'))
        .mockResolvedValueOnce({ entries: [], restartRequired: false }),
      setEnabled: vi.fn()
    }
  }
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const view = await mount(bridge)
  try {
    expect(view.container.querySelector('[role=alert]').textContent).toBe('无法读取内置插件状态')
    await view.click('[data-dsh-builtin-action]')
    expect(bridge.hostPlugins.list).toHaveBeenCalledTimes(2)
    expect(view.container.textContent).toContain('当前没有可关闭的内置插件。')
  } finally { await view.dispose() }
})
