import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { probeStorageRoot, resolveStorageRoot } from '../../src/main/shell/storage-root'

const appData = resolve('/temporary/app-data')
const appDirectory = resolve('/temporary/app')
const configured = resolve('/custom/root')
const input = (overrides: Partial<Parameters<typeof resolveStorageRoot>[0]> = {}) => resolveStorageRoot({
  appData,
  appDirectory,
  directoryName: 'dsh-desktop',
  args: [],
  env: {},
  portableMarker: false,
  ...overrides
})

describe('Desktop storage root', () => {
  it('keeps the default userData layout under appData', () => {
    expect(input()).toEqual({ root: appData, userData: join(appData, 'dsh-desktop'), source: 'default' })
    expect(input({ directoryName: 'dsh-desktop-dev' }).userData).toBe(join(appData, 'dsh-desktop-dev'))
  })

  it('accepts an explicit data directory in both argument forms', () => {
    for (const args of [[`--data-dir=${configured}`], ['--data-dir', configured]]) {
      expect(input({ args })).toEqual({ root: configured, userData: join(configured, 'dsh-desktop'), source: 'argument' })
    }
  })

  it('ranks argument above environment and portable marker', () => {
    expect(input({
      args: [`--data-dir=${configured}`], env: { DSH_DESKTOP_DATA_DIR: resolve('/env/root') }, portableMarker: true
    }).source).toBe('argument')
    expect(input({ env: { DSH_DESKTOP_DATA_DIR: resolve('/env/root') }, portableMarker: true })).toEqual({
      root: resolve('/env/root'), userData: join(resolve('/env/root'), 'dsh-desktop'), source: 'environment'
    })
  })

  it('uses a portable data directory beside the application only through the marker', () => {
    expect(input({ portableMarker: true })).toEqual({
      root: join(appDirectory, 'data'), userData: join(appDirectory, 'data', 'dsh-desktop'), source: 'portable'
    })
    expect(input({ appDirectory: resolve('/other/app') }).source).toBe('default')
  })

  it('ignores empty environment values and unrelated flags', () => {
    expect(input({ env: { DSH_DESKTOP_DATA_DIR: '   ' } }).source).toBe('default')
    expect(input({ args: ['--data-directory=' + configured, '--safe-mode'] }).source).toBe('default')
  })

  it('normalizes a trailing separator and relative segments', () => {
    expect(input({ args: [`--data-dir=${configured}${process.platform === 'win32' ? '\\' : '/'}nested`] }).root)
      .toBe(join(configured, 'nested'))
  })

  it.each([
    { args: ['--data-dir='] },
    { args: ['--data-dir', ''] },
    { args: ['--data-dir=relative/path'] },
    { args: ['--data-dir', '.'] },
    { args: ['--data-dir'] }
  ])('rejects an unusable argument %j', ({ args }) => {
    expect(() => input({ args })).toThrow('--data-dir')
  })

  it('rejects relative environment directories', () => {
    expect(() => input({ env: { DSH_DESKTOP_DATA_DIR: 'relative/root' } })).toThrow('DSH_DESKTOP_DATA_DIR')
  })
})

describe('Desktop storage root writability', () => {
  it('creates the root and probes it without leaving the probe file behind', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'dsh-storage-root-'))
    try {
      const root = join(parent, 'data')
      await expect(probeStorageRoot(root)).resolves.toBe(true)
      await mkdir(root, { recursive: true })
      await expect(rm(root, { recursive: true, force: true })).resolves.toBeUndefined()
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })

  it('reports a root that cannot be created', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'dsh-storage-blocked-'))
    try {
      const blocker = join(parent, 'file')
      await writeFile(blocker, 'x')
      await expect(probeStorageRoot(join(blocker, 'data'))).resolves.toBe(false)
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })
})
