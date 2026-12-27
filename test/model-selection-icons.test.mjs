import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'

it.each(['dsh-client-ui-model-selection', 'dsh-client-ui-settings-models'])('%s uses only icons exported by the installed primitives package', async (packageName) => {
  const require = createRequire(import.meta.url)
  const client = await readFile(require.resolve(`@deepseek-ai/${packageName}/package.json`).replace('package.json', 'lib/client.js'), 'utf8')
  // 0.3 serves the component and icon API from /client; the package root is
  // only the Host row with its empty apply().
  const primitives = await readFile(require.resolve('@deepseek-ai/dsh-client-ui-primitives/client'), 'utf8')
  const exports = new Set([...primitives.matchAll(/exports\.([A-Za-z0-9_$]+)\s*=/g)].map(match => match[1]))
  expect(exports.size).toBeGreaterThan(0)
  const icons = [...new Set([...client.matchAll(/_deepseek_ai_dsh_client_ui_primitives(?:_client)?\.(Icon\w+)/g)].map(match => match[1]))]
  expect(icons.length).toBeGreaterThan(0)
  for (const icon of icons) expect(exports.has(icon), `missing model selector icon ${icon}`).toBe(true)
})
