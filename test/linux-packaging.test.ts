import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const manifest = require('../package.json')
const development = require('../electron-builder.linux-dev.cjs')
const production = require('../electron-builder.linux.cjs')

describe('Linux native packaging', () => {
  it('accepts both channels with the installed builder schema', async () => {
    const { validateConfiguration } = require('app-builder-lib/out/util/config/config.js')
    for (const config of [production, development]) {
      await expect(validateConfiguration(config, { isEnabled: false })).resolves.toBeUndefined()
    }
  })

  it('requires the matching native runtime before building either channel', () => {
    for (const name of ['package:linux:x64', 'package:dev:linux:x64']) {
      expect(manifest.scripts[name]).toMatch(new RegExp('^node scripts/verify/verify-target[.]mjs linux x64 && npm run build && '))
    }
    expect(manifest.scripts['package:dev:linux:x64']).toContain('--config electron-builder.linux-dev.cjs')
    expect(manifest.scripts['package:linux:x64']).toContain('LINUX_NO_OFFICE_RUNTIME=1 electron-builder --linux deb --x64 --publish never')
    expect(manifest.scripts['package:linux:x64']).toContain('-c.afterPack=scripts/release/linux-after-pack.cjs')
  })

  it('ships a deb with a stable executable and retains every runtime gate', () => {
    expect(manifest.build.linux).toMatchObject({
      executableName: 'dsh-desktop',
      maintainer: 'DataElement',
      category: 'Utility',
      target: [{ target: 'deb', arch: ['x64'] }]
    })
    expect(manifest.build.linux.artifactName).toBe('dsh-desktop-linux-${arch}-${version}.${ext}')
    expect(manifest.build.afterPack).toBe('scripts/release/after-pack.cjs')
    expect(manifest.build.asarUnpack).toContain('node_modules/@deepseek-ai/libreoffice-kit-*/**/*')
  })

  it('keeps sharp on its WebAssembly backend', () => {
    const exclusions = ['!**/sharp-linux*.node', '!**/libvips-cpp.so.*']
    expect(manifest.optionalDependencies).toEqual(expect.objectContaining({ '@img/sharp-wasm32': expect.any(String) }))
    expect(manifest.build.files).toEqual(expect.arrayContaining(exclusions))

    // electron-builder merges the string groups around file-set objects; the
    // exclusions must follow node_modules and precede the object entries.
    const files = manifest.build.files as unknown[]
    const firstFileSet = files.findIndex(entry => typeof entry === 'object' && entry !== null)
    for (const exclusion of exclusions) {
      expect(files.indexOf(exclusion)).toBeGreaterThan(files.indexOf('node_modules/**/*'))
      expect(files.indexOf(exclusion)).toBeLessThan(firstFileSet)
    }
  })

  it('keeps development executable and desktop identity separate', () => {
    expect(development.appId).not.toBe(manifest.build.appId)
    expect(development.linux.executableName).toBe('dsh-desktop-dev')
    expect(development.extraMetadata.dshDesktopChannel).toBe('development')
    expect(development.linux.target).toEqual(manifest.build.linux.target)
    expect(development.afterPack).toBe(manifest.build.afterPack)
  })
})
