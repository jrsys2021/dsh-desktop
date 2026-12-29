import { describe, expect, it } from 'vitest'
import { nextPatchVersion, parseReleaseArgs } from '../scripts/release/release.mjs'

describe('release script', () => {
  it('increments only the patch component', () => {
    expect(nextPatchVersion('0.12.1')).toBe('0.12.2')
    expect(nextPatchVersion('1.9.99')).toBe('1.9.100')
  })

  it('rejects versions that are not plain X.Y.Z', () => {
    expect(() => nextPatchVersion('0.13.0-test.1')).toThrow('只支持 X.Y.Z')
    expect(() => nextPatchVersion('v0.12.1')).toThrow('只支持 X.Y.Z')
  })

  it('parses local and publish modes with dry-run', () => {
    expect(parseReleaseArgs(['local'])).toEqual({ mode: 'local', dryRun: false, noBump: false })
    expect(parseReleaseArgs(['publish', '--dry-run'])).toEqual({ mode: 'publish', dryRun: true, noBump: false })
    expect(parseReleaseArgs(['--help'])).toEqual({ help: true })
  })

  it('keeps the current version when --no-bump is passed', () => {
    expect(parseReleaseArgs(['local', '--no-bump'])).toEqual({ mode: 'local', dryRun: false, noBump: true })
    expect(parseReleaseArgs(['publish', '--no-bump', '--dry-run'])).toEqual({ mode: 'publish', dryRun: true, noBump: true })
  })

  it('rejects missing, duplicate, and unknown arguments', () => {
    expect(() => parseReleaseArgs([])).toThrow('必须指定发布模式')
    expect(() => parseReleaseArgs(['local', 'publish'])).toThrow('只能指定一个发布模式')
    expect(() => parseReleaseArgs(['local', '--other'])).toThrow('未知参数')
  })
})
