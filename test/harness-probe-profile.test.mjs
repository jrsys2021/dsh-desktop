import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, expect, it } from 'vitest'
import { composeEntries, loadOverlayPatches, loadProfileDirectory } from '@deepseek-ai/dsh-app-boot'
import { prepareProbeProfile } from '../scripts/verify/probe-electron-node-runtime.mjs'
import { DESKTOP_SAFE_PRODUCT_PATCH } from '../src/main/shell/product-patch'
import { parse } from 'yaml'

const require = createRequire(import.meta.url)
const { prepareHarnessProbeProfile, verifyHarness } = require('../scripts/verify/verify-packaged-harness.cjs')
const { createProbeDesktopAuth } = require('../scripts/verify/desktop-auth.cjs')
const temporary = []
const telemetryIds = ['desktop-product-telemetry', 'product-analytics']
const installAnchor = resolve('node_modules/@deepseek-ai/dsh/package.json')

afterEach(async () => {
  await Promise.all(temporary.splice(0).map(home => rm(home, { recursive: true, force: true })))
})

function flatten(entries) {
  return entries.flatMap(entry => [entry, ...(Array.isArray(entry.config) ? flatten(entry.config) : [])])
}

it.each([
  ['Electron Node', prepareProbeProfile],
  ['packaged Harness', prepareHarnessProbeProfile]
])('%s probe disables the actual bundled telemetry rows through a product overlay', async (_label, prepare) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-probe-profile-test-'))
  temporary.push(home)
  const { profile, patchFile } = await prepare(home)
  expect(patchFile).toBe(join(home, 'harness', 'desktop-product.patch.yml'))
  expect(await readFile(join(profile, 'cordis.patch.yml'), 'utf8')).toBe('[]\n')
  expect(await readFile(join(profile, 'cordis.yml'), 'utf8')).toBe('[]\n')
  const manifest = JSON.parse(await readFile(join(profile, 'package.json'), 'utf8'))
  expect(manifest.dependencies).toEqual({})
  expect(manifest.dsh.profile.bundles).toEqual(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])

  const overlay = loadOverlayPatches('dsh', patchFile)
  const productTelemetry = parse(DESKTOP_SAFE_PRODUCT_PATCH).filter(row => telemetryIds.includes(row.id))
  expect(overlay).toEqual(productTelemetry)
  expect(overlay).toEqual(telemetryIds.map(id => ({ id, disabled: true })))

  // Exercise Harness' real bundle loading and patch composition rather than matching source text.
  const loaded = loadProfileDirectory('dsh', profile, installAnchor)
  expect(loaded.skippedBundles).toEqual([])
  const layers = [...loaded.layers.map(layer => layer.patches), loaded.patches]
  const before = flatten(composeEntries(layers))
  const after = flatten(composeEntries([...layers, overlay]))
  for (const id of telemetryIds) {
    expect(before.find(row => row.id === id)?.disabled).not.toBe(true)
    expect(before.some(row => row.id === id)).toBe(true)
    expect(after.find(row => row.id === id)).toMatchObject({ disabled: true })
  }
  // Required flags and all unrelated rows remain intact; no serviceVersion is fabricated.
  expect(after).toEqual(before.map(row => telemetryIds.includes(row.id) ? { ...row, disabled: true } : row))
})

it.each(['probe-electron-node-runtime.mjs', 'verify-packaged-harness.cjs'])(
  '%s passes its disposable product overlay to the Host after inherited environment', async script => {
    const source = await readFile(resolve('scripts/verify', script), 'utf8')
    expect(source).toMatch(/env: \{ \.\.\.process\.env,[\s\S]*?DSH_DESKTOP_PATCH_FILE: patchFile/u)
  }
)

it('generates a Host-compatible desktop-auth message and cookie', () => {
  const auth = createProbeDesktopAuth()
  expect(auth.message).toEqual({ type: 'desktop-auth', secret: auth.secret })
  expect(auth.secret).toMatch(/^[A-Za-z0-9_-]{43}$/u)
  expect(auth.cookie).toBe(`dsh-desktop-session=${auth.secret}`)
})

it('packaged Harness verifier sends desktop-auth and authenticates with its cookie', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-verify-harness-test-'))
  temporary.push(home)
  const appRoot = join(home, 'app.asar')
  const resources = join(home, 'resources')
  await mkdir(join(appRoot, 'out', 'main'), { recursive: true })
  await mkdir(join(appRoot, 'node_modules'), { recursive: true })
  await mkdir(resources, { recursive: true })
  await writeFile(join(appRoot, 'package.json'), JSON.stringify({ name: 'probe-app', private: true }))
  await symlink(
    resolve('node_modules/parse5'),
    join(appRoot, 'node_modules', 'parse5'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  await writeFile(
    join(appRoot, 'out', 'main', 'host.js'),
    `const http = require('node:http')
let started = false
process.on('message', (message) => {
  if (started || message?.type !== 'desktop-auth' || typeof message.secret !== 'string') return
  started = true
  const cookie = 'dsh-desktop-session=' + message.secret
  const server = http.createServer((request, response) => {
    if (request.headers.cookie !== cookie) { response.statusCode = 401; response.end('unauthorized'); return }
    if (request.url === '/') {
      response.setHeader('content-type', 'text/html')
      response.end('<script src="/@deepseek-ai/dsh-client-modules/client.js"></script>')
      return
    }
    if (request.url === '/@deepseek-ai/dsh-client-modules/client.js') {
      response.setHeader('content-type', 'text/javascript')
      response.end("window.__ModuleLoader__.load({ id: '@deepseek-ai/dsh-client-modules' })")
      return
    }
    response.statusCode = 404
    response.end()
  })
  server.listen(0, '127.0.0.1', () => {
    process.send({ type: 'ready', url: 'http://127.0.0.1:' + server.address().port + '/' })
  })
})
process.on('disconnect', () => process.exit(0))
`
  )
  await verifyHarness(appRoot, resources, process.execPath)
}, 30000)
