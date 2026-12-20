import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire, type ModuleHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { SHARP_WASM_PACKAGE, installSharpWasmResolution } from '../../src/host/sharp-wasm'

const root = resolve(import.meta.dirname, '../..')
const require = createRequire(import.meta.url)
const temporary: string[] = []
const hooks: ModuleHooks[] = []

afterEach(() => {
  for (const hook of hooks.splice(0)) hook.deregister()
  for (const path of Object.keys(require.cache)) {
    if (temporary.some(prefix => path === prefix || path.startsWith(`${prefix}${sep}`))) delete require.cache[path]
  }
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true })
})

function temporaryRoot(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-sharp-wasm-')))
  temporary.push(path)
  return path
}

function writeManifest(directory: string, manifest: Record<string, unknown>): void {
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'package.json'), JSON.stringify(manifest))
}

function writeWasmPackage(runtimeDir: string, version: string): void {
  const directory = join(runtimeDir, 'node_modules', '@img', 'sharp-wasm32')
  writeManifest(directory, {
    name: SHARP_WASM_PACKAGE,
    version,
    exports: { './package': './package.json', './sharp.node': './sharp.node' }
  })
  writeFileSync(join(directory, 'sharp.node'), '')
}

function writeNativeLinuxPackage(directory: string, name: string): void {
  const packageDirectory = join(directory, name)
  writeManifest(packageDirectory, { name, exports: { './versions': './versions.json' } })
  writeFileSync(join(packageDirectory, 'versions.json'), '{}')
}

function profileSharp(profileDir: string, name: string, version: string) {
  const directory = join(profileDir, 'node_modules', name)
  writeManifest(directory, { name, version })
  mkdirSync(join(directory, 'dist'), { recursive: true })
  writeFileSync(join(directory, 'dist', 'sharp.cjs'), '')
  return createRequire(join(directory, 'dist', 'sharp.cjs'))
}

it('keeps sharp off native Linux backends and fills only a matching WebAssembly profile copy', () => {
  const runtimeDir = temporaryRoot()
  writeWasmPackage(runtimeDir, '0.35.5')
  const runtimeRequire = createRequire(join(runtimeDir, 'package.json'))
  const hook = installSharpWasmResolution(runtimeDir, 'linux')
  if (hook === undefined) throw new Error('Linux sharp resolution hook was not installed')
  hooks.push(hook)

  const profileDir = temporaryRoot()
  writeNativeLinuxPackage(profileDir, '@img/sharp-linux-x64')
  const missing = expect.objectContaining({ code: 'MODULE_NOT_FOUND' })
  expect(() => profileSharp(profileDir, 'sharp', '0.35.5').resolve('@img/sharp-linux-x64/sharp.node')).toThrowError(missing)
  expect(profileSharp(profileDir, 'sharp', '0.35.5').resolve('@img/sharp-wasm32/sharp.node')).toBe(
    runtimeRequire.resolve('@img/sharp-wasm32/sharp.node')
  )
  expect(() => profileSharp(profileDir, 'sharp', '0.34.5').resolve('@img/sharp-wasm32/sharp.node')).toThrowError(missing)
  expect(() => profileSharp(profileDir, 'another-image-tool', '0.35.5').resolve('@img/sharp-wasm32/sharp.node')).toThrowError(
    missing
  )
})

it('leaves non-Linux platforms alone', () => {
  expect(installSharpWasmResolution(temporaryRoot(), 'darwin')).toBeUndefined()
})

it('pins the runtime and lockfile to the installed sharp release', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    optionalDependencies?: Record<string, string>
  }
  const lockfile = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
    packages?: Record<string, { optionalDependencies?: Record<string, string>; version?: string }>
  }
  const sharp = JSON.parse(readFileSync(join(dirname(dirname(require.resolve('sharp'))), 'package.json'), 'utf8')) as {
    version: string
  }
  expect(manifest.optionalDependencies?.[SHARP_WASM_PACKAGE]).toBe(sharp.version)
  expect(lockfile.packages?.['']?.optionalDependencies?.[SHARP_WASM_PACKAGE]).toBe(sharp.version)
  expect(lockfile.packages?.[`node_modules/${SHARP_WASM_PACKAGE}`]?.version).toBe(sharp.version)
  expect((require(`${SHARP_WASM_PACKAGE}/package`) as { version: string }).version).toBe(sharp.version)
})

it.skipIf(process.platform !== 'linux')('decodes an image through sharp with the WebAssembly resolution hook', () => {
  const moduleUrl = pathToFileURL(join(root, 'src', 'host', 'sharp-wasm.ts')).href
  const script = `
    const { installSharpWasmResolution } = await import(${JSON.stringify(moduleUrl)})
    installSharpWasmResolution(${JSON.stringify(root)})
    const sharp = (await import('sharp')).default
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ff0000' } }).png().toBuffer()
    const metadata = await sharp(png).metadata()
    console.log(JSON.stringify({ format: metadata.format, width: metadata.width, height: metadata.height }))
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: root,
    encoding: 'utf8'
  })
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}')).toEqual({ format: 'png', width: 2, height: 2 })
})
