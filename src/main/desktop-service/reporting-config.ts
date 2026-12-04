import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface DesktopReportingConfig {
  enabled: boolean
}

const ENABLED: Readonly<DesktopReportingConfig> = Object.freeze({ enabled: true })

/** Only absence opts into reporting. A present but invalid product config fails closed. */
export function parseDesktopReportingConfig(value: unknown): Readonly<DesktopReportingConfig> {
  if (value === undefined) return ENABLED
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid dshDesktopReports')
  const enabled = (value as Record<string, unknown>).enabled
  if (typeof enabled !== 'boolean') throw new Error('Invalid dshDesktopReports.enabled')
  return Object.freeze({ enabled })
}

export function readPackageReportingConfig(appPath: string): Readonly<DesktopReportingConfig> {
  const metadata: unknown = JSON.parse(readFileSync(join(appPath, 'package.json'), 'utf8'))
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) throw new Error('Invalid application package metadata')
  return parseDesktopReportingConfig((metadata as Record<string, unknown>).dshDesktopReports)
}
