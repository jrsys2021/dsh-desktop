#!/usr/bin/env node
/**
 * Build the self-contained client.js bundle for the terminal panel plugin.
 *
 * - Uses the repository's esbuild and root devDependencies for @xterm/xterm and
 *   @xterm/addon-fit. Output goes to the ignored dist/ directory and is wired
 *   into the root dev/build/test scripts; it is never committed.
 * - Wraps the CJS output into window.__ModuleLoader__.load({ id, factory }).
 */
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRoot = resolve(here, '..')
const packageName = 'dsh-desktop-terminal-panel'
const repoRoot = resolve(pluginRoot, '../..')
const depsRoot = process.env.DSH_TERMINAL_PANEL_DEPS ?? resolve(repoRoot, 'node_modules')

if (!existsSync(resolve(depsRoot, '@xterm/xterm')) || !existsSync(resolve(depsRoot, '@xterm/addon-fit'))) {
  console.error(
    `Missing xterm build dependencies under ${depsRoot}.\n`
    + 'Install the repository devDependencies first (npm install / npm ci).',
  )
  process.exit(1)
}

const result = await build({
  entryPoints: [resolve(pluginRoot, 'src/client/index.tsx')],
  outfile: resolve(pluginRoot, 'dist/client.js'),
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: ['es2020'],
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime'],
  loader: {
    '.css': 'text',
  },
  nodePaths: [depsRoot],
  minify: true,
  legalComments: 'inline',
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  banner: {
    js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(packageName)}, factory: function (require) { var module = { exports: {} }; var exports = module.exports;`,
  },
  footer: {
    js: '\nreturn module.exports; } });',
  },
  logLevel: 'warning',
  metafile: true,
})

if (result.errors.length > 0) {
  console.error(result.errors)
  process.exit(1)
}

const outputs = result.metafile?.outputs ?? {}
for (const [file, info] of Object.entries(outputs)) {
  console.log(`${file}: ${info.bytes} bytes`)
}
