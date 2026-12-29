import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'vitest'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRoot = resolve(here, '../../packages/dsh-desktop-terminal-panel')
const bundleSource = readFileSync(resolve(pluginRoot, 'dist/client.js'), 'utf8')

function loadBundle() {
  let registration
  const windowMock = {
    __ModuleLoader__: {
      load(entry) {
        registration = entry
      },
    },
  }
  // The bundle only registers a lazy factory at top level; nothing touches the DOM until a component renders.
  new Function('window', bundleSource)(windowMock)
  return registration
}

function createReactMock() {
  const identity = value => value
  const hook = (...args) => args.length > 0 ? args[0] : undefined
  return {
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
    useRef: value => ({ current: value }),
    useCallback: fn => fn,
    useMemo: factory => factory(),
    useSyncExternalStore: (subscribe, getSnapshot) => getSnapshot(),
    createElement: (type, props, ...children) => ({ type, props, children }),
    Fragment: Symbol.for('react.fragment'),
    default: {},
    __hook: hook,
    __identity: identity,
  }
}

function createJsxRuntimeMock() {
  const create = (type, props) => ({ type, props })
  return { jsx: create, jsxs: create, jsxDEV: create, Fragment: Symbol.for('react.fragment') }
}

export const loadPluginExports = () => {
  const registration = loadBundle()
  const react = createReactMock()
  const jsxRuntime = createJsxRuntimeMock()
  const required = []
  const requireMock = (name) => {
    required.push(name)
    if (name === 'react') return react
    if (name === 'react/jsx-runtime') return jsxRuntime
    throw new Error(`Unexpected require('${name}') from client bundle`)
  }
  const exports = registration.factory(requireMock)
  return { registration, exports, required, react, jsxRuntime }
}

test('client bundle registers the expected ModuleLoader id and only host-provided imports', () => {
  const { registration, exports, required } = loadPluginExports()
  assert.equal(registration.id, 'dsh-desktop-terminal-panel')
  assert.equal(typeof registration.factory, 'function')
  assert.deepEqual([...new Set(required)].sort(), ['react', 'react/jsx-runtime'])
  assert.deepEqual(exports.inject, ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs'])
  assert.equal(typeof exports.apply, 'function')
})

test('client bundle is self-contained and keeps host boundaries', () => {
  assert.ok(bundleSource.length < 2_000_000, 'bundle should stay compact')
  assert.ok(bundleSource.includes('dsh-desktop-terminal-panel'), 'plugin styles must be inlined')
  assert.ok(bundleSource.includes('proposeDimensions'), 'FitAddon must be bundled')
  assert.ok(bundleSource.includes('xterm-screen') && bundleSource.includes('scrollback'), 'xterm must be bundled')
  assert.equal(bundleSource.includes('document.body'), false)
  assert.equal(bundleSource.includes('<iframe'), false)
  assert.equal(bundleSource.includes('dsh-client-ui-primitives'), false)
})

test('apply registers translations, the sidebar tab, body, guide and header shortcut', () => {
  const { exports } = loadPluginExports()
  const effectLabels = []
  const locales = []
  const slots = []
  const injected = []
  const tabDefinitions = []
  const openedTabs = []
  const ctx = {
    effect(fn, label) {
      effectLabels.push(label)
      return fn()
    },
    locale: {
      register(namespace, dictionaries) {
        locales.push({ namespace, dictionaries })
        return () => {}
      },
      bind: () => (key) => key,
    },
    sidebarRightTabs: {
      register(definition) {
        tabDefinitions.push(definition)
        return () => {}
      },
    },
    sidebarRight: {
      openTabIn(sessionId, kind) {
        openedTabs.push({ sessionId, kind })
      },
    },
    slots: {
      inject(owner, callback) {
        injected.push(owner)
        return callback()
      },
      register(options, component) {
        slots.push({ options, component })
        return () => {}
      },
    },
    get(name) {
      if (name === 'jobs') return { state: { subscribe: () => () => {}, getSnapshot: () => ({ rows: {}, observed: {} }) } }
      if (name === 'webTerminals') return { view: () => { throw new Error('not called during apply') } }
      return undefined
    },
  }
  exports.apply(ctx)
  assert.equal(locales.length, 1)
  assert.equal(locales[0].namespace, 'desktop-terminal-panel')
  const { zh, en } = locales[0].dictionaries
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), 'zh and en keys must match')
  assert.ok(Object.keys(zh).length > 30)
  assert.ok(Object.values(en).every(value => typeof value === 'string' && value.length > 0))

  assert.equal(tabDefinitions.length, 1)
  const definition = tabDefinitions[0]
  assert.equal(definition.id, exports.TAB_ID)
  assert.equal(definition.kind, exports.TAB_KIND)
  assert.equal(definition.multiple, false)
  assert.equal(definition.keepMounted, true)
  assert.equal(definition.title(), 'panel.title')
  assert.equal(definition.guide.length, 1)
  assert.equal(definition.guide[0].title(), 'panel.title')
  assert.equal(definition.guide[0].description(), 'panel.guideDescription')
  assert.equal(typeof definition.guide[0].icon, 'function')

  assert.deepEqual(injected, ['sidebar.right.pane.tab', 'conversation.session.header.actions'])
  assert.equal(slots.length, 2)
  const body = slots.find(entry => entry.options.name === 'sidebar.right.pane.tab')
  const header = slots.find(entry => entry.options.name === 'conversation.session.header.actions')
  assert.equal(body.options.key, exports.TAB_ID)
  assert.equal(body.options.locale, 'desktop-terminal-panel')
  assert.equal(typeof body.component, 'function')
  const face = body.options.inject()
  assert.equal(typeof face.getJobs, 'function')
  assert.equal(typeof face.getTerminals, 'function')
  assert.equal(face.getJobs().state.getSnapshot().observed !== undefined, true)
  assert.throws(() => face.getTerminals().view(), /not called/)
  assert.equal(header.options.id, 'dsh-desktop-terminal')
  assert.equal(header.options.order, 40)
  assert.equal(typeof header.component, 'function')
  const headerFace = header.options.inject('session-1')
  headerFace.openTerminal()
  assert.deepEqual(openedTabs, [{ sessionId: 'session-1', kind: exports.TAB_KIND }])
  assert.ok(effectLabels.includes('dsh-desktop-terminal-panel.client.locale'))
  assert.ok(effectLabels.includes('dsh-desktop-terminal-panel.client.sidebar-tab'))
  assert.ok(effectLabels.includes('dsh-desktop-terminal-panel.client.sidebar-body'))
  assert.ok(effectLabels.includes('dsh-desktop-terminal-panel.client.header-action'))
})

test('service lookups degrade gracefully when the host lacks optional services', () => {
  const { exports } = loadPluginExports()
  let face
  const ctx = {
    effect(fn) { return fn() },
    locale: { register: () => () => {}, bind: () => (key) => key },
    sidebarRightTabs: { register: () => () => {} },
    sidebarRight: { openTabIn: () => {} },
    slots: {
      inject: (_owner, callback) => callback(),
      register: (options) => {
        if (options.name === 'sidebar.right.pane.tab') face = options.inject()
        return () => {}
      },
    },
  }
  exports.apply(ctx)
  assert.equal(face.getJobs(), undefined)
  assert.equal(face.getTerminals(), undefined)
})

test('host entry registers the read-only session projection under the desktop key', async () => {
  const host = await import('../../packages/dsh-desktop-terminal-panel/index.js')
  const registered = []
  await host.apply({
    sessionProjections: {
      register(unit) {
        registered.push(unit)
        return { dispose() {} }
      },
    },
  })
  assert.equal(host.name, 'dsh-desktop-terminal-panel')
  assert.equal(registered.length, 1)
  assert.equal(registered[0].key, 'desktopTerminalPanel')
  assert.equal(registered[0].stateVersion, 1)
})
