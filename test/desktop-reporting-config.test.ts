import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseDesktopReportingConfig, readPackageReportingConfig } from '../src/main/desktop-service/reporting-config'
import { readPackageUpdateConfig } from '../src/main/update/package-update-config'

describe('product reporting configuration', () => {
  it('opts into reporting only when metadata is absent', () => {
    expect(parseDesktopReportingConfig(undefined)).toEqual({ enabled: true })
    expect(parseDesktopReportingConfig({ enabled: false })).toEqual({ enabled: false })
  })

  it.each([null, [], {}, { enabled: 'no' }, { enabled: 0 }])('rejects invalid explicit metadata: %j', value => {
    expect(() => parseDesktopReportingConfig(value)).toThrow()
  })

  it('reads the supplied installation package rather than the working directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'desktop-reporting-config-'))
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ dshDesktopReports: { enabled: false } }))
      expect(readPackageReportingConfig(dir).enabled).toBe(false)
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ dshDesktopReports: null }))
      expect(() => readPackageReportingConfig(dir)).toThrow('Invalid dshDesktopReports')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('ships the private fork with updates and reporting disabled', () => {
    expect(readPackageReportingConfig(process.cwd()).enabled).toBe(false)
    expect(readPackageUpdateConfig(process.cwd()).strategy).toBe('off')
  })
})
