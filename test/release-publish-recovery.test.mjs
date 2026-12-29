import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { parse } from 'yaml'
import { describe, expect, it } from 'vitest'

const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8'))
const { jobs } = workflow
const updateStrategy = JSON.parse(readFileSync('package.json', 'utf8')).dshDesktopUpdates?.strategy ?? 'policy'
function enabled(job, inputs = {}, results = {}, ref = 'refs/heads/main', event = 'workflow_dispatch', outputs = {}) {
  const expression = jobs[job].if.replace(/needs[.]([a-z0-9]+(?:-[a-z0-9]+)+)/g, (_, name) => `needs['${name}']`)
  return runInNewContext(expression, {
    github: { event_name: event, ref },
    inputs: { mode: 'development', target: 'all', version: '', ...inputs },
    needs: Object.fromEntries(['validate-dispatch', 'macos', 'windows-x64', 'linux-x64', 'sign-windows'].map(name => {
      const defaults = name === 'validate-dispatch'
        ? { macos_signing: 'true', windows_signing: 'true' }
        : name === 'macos' ? { signed: 'true' } : {}
      return [name, { result: results[name] ?? 'success', outputs: { ...defaults, ...(outputs[name] ?? {}) } }]
    })),
    always: () => true,
    startsWith: (value, prefix) => value.startsWith(prefix)
  })
}
const step = name => jobs.publish.steps.find(item => item.name === name)

describe('official release publication recovery', () => {
  it('rejects invalid source runs and signed artifacts through the real validator', () => {
    const result = spawnSync('python3', ['test/release-publish-source.py'], { encoding: 'utf8', timeout: 15_000 })
    expect(result.error).toBeUndefined()
    expect(result.status, result.stderr).toBe(0)
  })

  it('reuses the existing publish job and never schedules build or sign jobs', () => {
    for (const ref of ['refs/heads/main', 'refs/tags/v1.2.3']) {
      for (const job of ['macos', 'windows-x64', 'linux-x64', 'sign-windows']) {
        expect(enabled(job, { mode: 'publish' }, {}, ref)).toBe(false)
      }
      expect(enabled('publish', { mode: 'publish' }, { macos: 'skipped', 'sign-windows': 'skipped' }, ref)).toBe(true)
    }
    expect(enabled('publish', { mode: 'publish' }, { 'validate-dispatch': 'failure' })).toBe(false)
    expect(jobs.publish.needs).toContain('validate-dispatch')
    expect(jobs.publish.needs).toContain('linux-x64')
    expect(jobs['publish-prerelease'].needs).toContain('linux-x64')
    expect(jobs['publish-signed-test'].needs).toContain('linux-x64')
    expect(step('Download verified signed artifacts from original run').with['artifact-ids']).toBe('${{ steps.source.outputs.artifact_ids }}')
    expect(jobs.publish.steps.filter(item => item.uses === 'actions/download-artifact@v4' && !item.with['artifact-ids'])
      .every(item => item.if === "inputs.mode != 'publish'")).toBe(true)
  })

  it.each(['development', 'signed', 'prerelease', 'resign'])('preserves native scheduling for %s', mode => {
    for (const target of ['all', 'macos', 'windows', 'linux']) {
      expect(enabled('macos', { mode, target })).toBe(target !== 'windows' && target !== 'linux')
      expect(enabled('windows-x64', { mode, target })).toBe(mode !== 'resign' && target !== 'macos' && target !== 'linux')
      expect(enabled('linux-x64', { mode, target })).toBe(mode !== 'resign' && target !== 'macos' && target !== 'windows')
      const windowsResult = mode === 'resign' || target === 'macos' || target === 'linux' ? 'skipped' : 'success'
      expect(enabled('sign-windows', { mode, target }, { 'windows-x64': windowsResult }))
        .toBe(mode === 'resign' || (mode !== 'development' && target !== 'macos' && target !== 'linux'))
      expect(enabled('publish', { mode, target })).toBe(false)
    }
    expect(enabled('publish', { mode }, {}, 'refs/tags/v1.2.3', 'push')).toBe(true)
    expect(enabled('publish', { mode }, { 'sign-windows': 'failure' }, 'refs/tags/v1.2.3', 'push')).toBe(false)
    expect(enabled('publish', { mode }, { 'linux-x64': 'failure' }, 'refs/tags/v1.2.3', 'push')).toBe(false)
    expect(enabled('windows-x64', { mode }, {}, 'refs/pull/1/merge', 'pull_request')).toBe(true)
    expect(enabled('linux-x64', { mode }, {}, 'refs/pull/1/merge', 'pull_request')).toBe(true)
  })

  it('skips signing and publication when signing secrets are unavailable', () => {
    const outputs = { 'validate-dispatch': { macos_signing: 'false', windows_signing: 'false' } }
    expect(enabled('sign-windows', { mode: 'signed', target: 'all' }, { 'windows-x64': 'success' }, undefined, undefined, outputs)).toBe(false)
    expect(enabled('sign-windows', { mode: 'resign', target: 'windows' }, { 'windows-x64': 'skipped' }, undefined, undefined, outputs)).toBe(false)

    expect(enabled('publish', { mode: 'signed' }, {}, 'refs/tags/v1.2.3', 'push', {
      macos: { signed: 'false' }
    })).toBe(false)
    expect(enabled('publish-signed-test', { mode: 'signed', target: 'all' }, {}, undefined, 'workflow_dispatch', {
      macos: { signed: 'false' }
    })).toBe(false)
    expect(enabled('publish-prerelease', {
      mode: 'prerelease', target: 'all', version: '1.0.0-test.1'
    }, {}, undefined, 'workflow_dispatch', {
      macos: { signed: 'false' }
    })).toBe(false)
  })

  it('reports missing signing secrets without failing validation', () => {
    const run = jobs['validate-dispatch'].steps
      .find(item => item.name === 'Inspect signing secret availability').run
    const directory = mkdtempSync(join(tmpdir(), 'dsh-signing-secrets-'))
    const output = join(directory, 'github-output')
    const runWith = secrets => spawnSync('bash', ['-c', run], {
      env: {
        ...process.env,
        ...Object.fromEntries(['APPLE_CSC_LINK', 'APPLE_CSC_KEY_PASSWORD', 'APPLE_API_KEY_CONTENT',
          'APPLE_API_KEY_ID', 'APPLE_API_ISSUER', 'APPLE_TEAM_ID', 'WINDOWS_SIGNING_PIN'].map(key =>
          [key, secrets ? 'fixture' : ''])),
        GITHUB_OUTPUT: output
      },
      encoding: 'utf8'
    })
    try {
      const missing = runWith(false)
      expect(missing.status, missing.stderr).toBe(0)
      expect(readFileSync(output, 'utf8')).toContain('macos_signing=false\nwindows_signing=false\n')

      rmSync(output)
      const present = runWith(true)
      expect(present.status, present.stderr).toBe(0)
      expect(readFileSync(output, 'utf8')).toContain('macos_signing=true\nwindows_signing=true\n')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('validates the five-field form for every operation and rejects mismatched inputs', () => {
    const script = jobs['validate-dispatch'].steps.find(item => item.name === 'Validate workflow_dispatch inputs').run
    const validate = overrides => spawnSync('bash', ['-c', script], { env: {
      ...process.env, MODE: 'publish', TARGET: 'all', VERSION: 'v1.2.3', SOURCE_RUN_ID: '42',
      CHECKS: 'standard', ...overrides
    }, encoding: 'utf8' }).status
    expect(validate({})).toBe(0)
    for (const input of [{ TARGET: 'windows' }, { VERSION: 'main' }, { SOURCE_RUN_ID: '' },
      { SOURCE_RUN_ID: '0' }, { VERSION: '1.2.3' }, { CHECKS: 'invalid' }, { MODE: 'unknown' }]) expect(validate(input)).toBe(1)
    expect(validate({ MODE: 'development', VERSION: '', SOURCE_RUN_ID: '' })).toBe(0)
    expect(validate({ MODE: 'development' })).toBe(1)
    expect(validate({ MODE: 'development', TARGET: 'linux', VERSION: '', SOURCE_RUN_ID: '' })).toBe(0)
    for (const mode of ['signed', 'prerelease']) {
      expect(validate({ MODE: mode, VERSION: '1.2.3-test.1', SOURCE_RUN_ID: '' })).toBe(0)
      expect(validate({ MODE: mode, VERSION: '', SOURCE_RUN_ID: '' })).toBe(1)
      expect(validate({ MODE: mode, SOURCE_RUN_ID: '' })).toBe(1)
      expect(validate({ MODE: mode, VERSION: '1.2.3' })).toBe(1)
    }
    expect(validate({ MODE: 'resign', TARGET: 'windows', VERSION: '1.2.3' })).toBe(0)
    expect(validate({ MODE: 'resign', VERSION: '1.2.3' })).toBe(1)
    expect(validate({ MODE: 'resign', TARGET: 'windows', VERSION: '1.2.3', SOURCE_RUN_ID: '0' })).toBe(1)
    expect(validate({ CHECKS: 'extended' })).toBe(0)
  })

  it('binds release consumers to validated identity and retains the new run approval', () => {
    expect(jobs.publish.env.RELEASE_TAG).toContain('inputs.version')
    for (const item of jobs.publish.steps) expect(item.env?.RELEASE_TAG).toBeUndefined()
    for (const name of ['Wait for Feishu release confirmation', 'Inject approved popup notes into update feeds']) {
      expect(step(name).run).toContain('env GITHUB_SHA="$RELEASE_SOURCE_SHA"')
      expect(step(name).run).not.toContain('GITHUB_RUN_ID=')
      expect(step(name).run).not.toContain('GITHUB_RUN_ATTEMPT=')
    }
    expect(step('Verify release assets before publication').run).toContain('RELEASE_TAG#v')
    expect(step('Mirror release assets to ModelScope').run).toContain('tag = os.environ["RELEASE_TAG"]')
    expect(step('Mirror release assets to ModelScope').run).not.toContain('GITHUB_REF_NAME')
    const index = name => jobs.publish.steps.findIndex(item => item.name === name)
    expect(index('Wait for Feishu release confirmation')).toBeGreaterThanOrEqual(0)
    expect(index('Recheck immutable source after human approval')).toBeGreaterThanOrEqual(0)
    const consumers = ['Create or update release', 'Mirror release assets to ModelScope']
    const rollout = 'Configure initial 5% rollout on crash service'
    expect(['policy', 'feed', 'off']).toContain(updateStrategy)
    if (updateStrategy === 'policy') consumers.push(rollout)
    else if (updateStrategy === 'feed') expect(step(rollout)).toBeUndefined()
    for (const name of consumers) {
      expect(index(name)).toBeGreaterThan(index('Wait for Feishu release confirmation'))
      expect(index(name)).toBeGreaterThan(index('Recheck immutable source after human approval'))
    }
    expect(step('Create or update release').run).toContain('--verify-tag')
  })
})
