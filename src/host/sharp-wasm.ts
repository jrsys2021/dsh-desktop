import { createRequire, registerHooks, type ModuleHooks } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const SHARP_WASM_PACKAGE = '@img/sharp-wasm32'

const SHARP_LINUX_NATIVE = /^@img\/sharp-(?:libvips-)?linux(?:musl)?-[^/]+(?:\/|$)/u

/** Linux native backends bundle GLib that collides with Electron's; profiles borrow the runtime's matching wasm build. */
export function installSharpWasmResolution(
  runtimeDir: string,
  platform: NodeJS.Platform = process.platform
): ModuleHooks | undefined {
  if (platform !== 'linux') return undefined
  const runtimeRequire = createRequire(join(runtimeDir, 'package.json'))
  let bundled: string | null | undefined
  const bundledVersion = (): string | null => {
    if (bundled === undefined) {
      try {
        bundled = (JSON.parse(readFileSync(runtimeRequire.resolve(`${SHARP_WASM_PACKAGE}/package`), 'utf8')) as { version?: string }).version ?? null
      } catch {
        bundled = null
      }
    }
    return bundled
  }
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      if (SHARP_LINUX_NATIVE.test(specifier)) throw missingModule(specifier)
      if (specifier !== SHARP_WASM_PACKAGE && !specifier.startsWith(`${SHARP_WASM_PACKAGE}/`)) {
        return nextResolve(specifier, context)
      }
      try {
        return nextResolve(specifier, context)
      } catch (cause) {
        if (!isMissingModule(cause)) throw cause
        const requester = owningPackage(context.parentURL)
        if (requester?.name !== 'sharp' || requester.version !== bundledVersion()) throw cause
        return { url: pathToFileURL(runtimeRequire.resolve(specifier)).href, shortCircuit: true }
      }
    }
  })
}

function isMissingModule(cause: unknown): boolean {
  const code = (cause as NodeJS.ErrnoException | null)?.code
  return code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND'
}

function missingModule(specifier: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`Cannot find module '${specifier}'`), { code: 'MODULE_NOT_FOUND' })
}

function owningPackage(url: string | undefined): { name?: string; version?: string } | undefined {
  if (url?.startsWith('file:') !== true) return undefined
  for (let directory = dirname(fileURLToPath(url)); directory !== dirname(directory); directory = dirname(directory)) {
    const manifest = join(directory, 'package.json')
    if (!existsSync(manifest)) continue
    const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown; version?: unknown }
    if (typeof parsed.name === 'string') {
      return { name: parsed.name, ...(typeof parsed.version === 'string' ? { version: parsed.version } : {}) }
    }
  }
  return undefined
}
