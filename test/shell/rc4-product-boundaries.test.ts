import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SAFE_MODE_BUNDLES } from '../../src/main/recovery/safe-mode-profile'

const root = join(import.meta.dirname, '../..')
const require = createRequire(import.meta.url)

describe('rc.4 product boundaries', () => {
  it('keeps retired bundles and desktop-only bundles out of Safe Mode', () => {
    const official = require('@deepseek-ai/dsh-official-bundles') as {
      DESKTOP_ONLY_BUNDLES: ReadonlySet<string>
      OPTIONAL_BUNDLES: readonly string[]
      RETIRED_BUNDLES: readonly string[]
      PROFILE_TEMPLATES: Record<string, { bundles: readonly string[] }>
    }
    expect(official.RETIRED_BUNDLES).toContain('@deepseek-ai/dsh-deepseek-chat-import')
    expect(official.PROFILE_TEMPLATES.web?.bundles).toEqual([
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app'
    ])
    expect(official.OPTIONAL_BUNDLES).not.toContain('@deepseek-ai/dsh-cua-bundle')
    expect(official.DESKTOP_ONLY_BUNDLES).toContain('@deepseek-ai/dsh-office-frame-forwarding-bundle')
    expect(SAFE_MODE_BUNDLES).toEqual([
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app'
    ])
  })

  it('keeps application updates on the product feed and out of the official update modules', async () => {
    const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as {
      build: { publish: { url: string }[]; asarUnpack: string[]; mac: { extendInfo: Record<string, string> } }
    }
    expect(packageJson.build.publish.map(item => item.url)).toEqual(['https://dshdesktop.com/updates/latest/'])
    expect(packageJson.build.asarUnpack).toContain('node_modules/@deepseek-ai/dsh-experimental-cua-macos/native/**/*')
    expect(packageJson.build.mac.extendInfo.NSScreenCaptureUsageDescription).toMatch(/Computer Use/)
    const sources = await Promise.all([
      'src/main/shell/app.ts',
      'src/main/shell/window/ipc.ts',
      'src/preload/app.ts',
      'src/host/index.ts',
      'src/main/update/update-manager.ts'
    ].map(file => readFile(join(root, file), 'utf8')))
    const combined = sources.join('\n')
    expect(combined).not.toMatch(/update-configuration|update-settings|updates\/electron-updater|desktop-stable|updatesChannel/)
    expect(combined).not.toMatch(/updates\.deepseek|electron-updater\.github/)
  })
})
