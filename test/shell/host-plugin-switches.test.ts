import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostPluginSwitches } from '../../src/main/shell/host-plugin-switches'
import { parseHostPluginSwitchRequest } from '../../src/shared/host-plugin-switches'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function fixture(): Promise<{ home: string, app: string }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-host-switches-'))
  roots.push(root)
  const app = join(root, 'app')
  const office = join(app, 'node_modules', 'dsh-desktop-office')
  await mkdir(office, { recursive: true })
  await writeFile(join(app, 'package.json'), '{"name":"fixture-desktop"}\n')
  await writeFile(join(office, 'package.json'), JSON.stringify({ name: 'dsh-desktop-office', description: '  Office tools  ', exports: { './package.json': './package.json' } }))
  return { home: join(root, 'home'), app }
}

function switches(home: string, app: string, onError = vi.fn()): HostPluginSwitches {
  return new HostPluginSwitches({ dshHome: home, metadata: {}, packageAnchor: join(app, 'package.json'), onError })
}

describe('Desktop built-in plugin switches', () => {
  it('lists switchable built-in plugins without the client UI and reads optional descriptions', async () => {
    const { home, app } = await fixture()
    const snapshot = await switches(home, app).snapshot()
    expect(snapshot.entries.map(entry => entry.name)).toEqual([
      'dsh-desktop-workbenches',
      'dsh-desktop-market-installer',
      'dsh-desktop-office',
      'dsh-ppt-composer',
      'dsh-desktop-llm-trace'
    ])
    expect(snapshot.entries.every(entry => entry.enabled && entry.loaded)).toBe(true)
    expect(snapshot.entries.find(entry => entry.name === 'dsh-desktop-office')?.description).toBe('Office tools')
    expect(snapshot.entries.find(entry => entry.name === 'dsh-ppt-composer')).not.toHaveProperty('description')
    expect(snapshot.restartRequired).toBe(false)
  })

  it('persists a switch for the next start and reports a pending restart until relaunch', async () => {
    const { home, app } = await fixture()
    const subject = switches(home, app)
    subject.markLaunched(await subject.disabledForLaunch())
    const result = await subject.setEnabled('dsh-desktop-office', false)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.snapshot.entries.find(entry => entry.name === 'dsh-desktop-office')).toMatchObject({ enabled: false, loaded: true })
    expect(result.snapshot.restartRequired).toBe(true)
    expect(JSON.parse(await readFile(join(home, 'desktop-host-plugins.json'), 'utf8'))).toEqual({ version: 1, disabled: ['dsh-desktop-office'] })

    const disabled = await subject.disabledForLaunch()
    expect(disabled).toEqual(['dsh-desktop-office'])
    subject.markLaunched(disabled)
    const relaunched = await subject.snapshot()
    expect(relaunched.entries.find(entry => entry.name === 'dsh-desktop-office')).toMatchObject({ enabled: false, loaded: false })
    expect(relaunched.restartRequired).toBe(false)
  })

  it('refuses plugins that are not switchable built-ins, including the client UI', async () => {
    const { home, app } = await fixture()
    const subject = switches(home, app)
    expect(await subject.setEnabled('dsh-desktop-client-ui', false)).toEqual({ ok: false, reason: 'unknown-plugin' })
    expect(await subject.setEnabled('some-market-plugin', false)).toEqual({ ok: false, reason: 'unknown-plugin' })
    await expect(readFile(join(home, 'desktop-host-plugins.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not re-enable a built-in plugin while an enabled market copy owns the same name', async () => {
    const { home, app } = await fixture()
    const subject = switches(home, app)
    await subject.setEnabled('dsh-desktop-office', false)
    const profile = join(home, 'profiles', 'desktop')
    await mkdir(join(profile, 'node_modules', 'dsh-desktop-office'), { recursive: true })
    await writeFile(join(profile, 'node_modules', 'dsh-desktop-office', 'package.json'), '{"name":"dsh-desktop-office"}')
    await writeFile(join(profile, 'package.json'), JSON.stringify({
      dependencies: { 'dsh-desktop-office': '1.0.0' },
      dsh: { profile: { bundles: ['dsh-desktop-office'] } }
    }))
    expect(await subject.setEnabled('dsh-desktop-office', true)).toEqual({ ok: false, reason: 'market-active' })
    expect(JSON.parse(await readFile(join(home, 'desktop-host-plugins.json'), 'utf8')).disabled).toEqual(['dsh-desktop-office'])

    await mkdir(join(profile, '.dsh-market'), { recursive: true })
    await writeFile(join(profile, '.dsh-market', 'state.json'), JSON.stringify({ disabled: ['dsh-desktop-office'] }))
    expect((await subject.setEnabled('dsh-desktop-office', true)).ok).toBe(true)
  })

  it('keeps every built-in plugin at launch when the state file is malformed, and reports it', async () => {
    const { home, app } = await fixture()
    await mkdir(home, { recursive: true })
    await writeFile(join(home, 'desktop-host-plugins.json'), '{broken')
    const onError = vi.fn()
    const subject = switches(home, app, onError)
    expect(await subject.disabledForLaunch()).toEqual([])
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 'read built-in plugin switches')
    const result = await subject.setEnabled('dsh-desktop-office', false)
    expect(result).toMatchObject({ ok: false, reason: 'failed' })
    expect(await readFile(join(home, 'desktop-host-plugins.json'), 'utf8')).toBe('{broken')
  })

  it('validates renderer switch requests', () => {
    expect(parseHostPluginSwitchRequest('dsh-desktop-office', false)).toEqual({ name: 'dsh-desktop-office', enabled: false })
    expect(parseHostPluginSwitchRequest('@scope/plugin', true)).toEqual({ name: '@scope/plugin', enabled: true })
    expect(parseHostPluginSwitchRequest('../escape', true)).toBeUndefined()
    expect(parseHostPluginSwitchRequest('dsh-desktop-office', 'false')).toBeUndefined()
    expect(parseHostPluginSwitchRequest(1, true)).toBeUndefined()
  })
})
