import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const collectorPath = resolve('node_modules/app-builder-lib/out/node-module-collector/nodeModulesCollector.js')
const patchFile = resolve('patches/app-builder-lib+26.15.3.patch')
const roots = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-collector-'))
  roots.push(root)
  return root
}

// platform 必须在子进程里固定为 win32：补丁分支只在 Windows 生效，而断言的实际对象是
// 补丁选择的可执行文件、参数和 cwd，与宿主机无关。spawn 在 require 之前替换，模块持有的
// child_process 引用与替换后的对象相同。
const collectorScript = `
const path = require('path')
const cp = require('child_process')
const { EventEmitter } = require('events')
const { Readable } = require('stream')
const [collectorPath, root, output, cwd] = process.argv.slice(1)
Object.defineProperty(process, 'platform', { value: 'win32' })
const spawns = []
cp.spawn = (command, args, options) => {
  spawns.push({ command, args, cwd: options.cwd })
  const child = new EventEmitter()
  child.stdout = new Readable({ read() {} })
  child.stderr = new EventEmitter()
  child.kill = () => {}
  process.nextTick(() => {
    child.stdout.push(null)
    child.emit('close', 0)
  })
  return child
}
const { NodeModulesCollector } = require(collectorPath)
const collector = new NodeModulesCollector(root, { getTempFile: async () => output })
const command = path.join(root, 'npm.cmd')
collector.streamCollectorCommandToFile(command, ['list', '--json'], cwd, output).then(
  () => console.log(JSON.stringify({ spawns, execPath: process.execPath })),
  (error) => {
    console.error(error.stack || String(error))
    process.exit(1)
  },
)
`

function runCollector(root, withCli, cwd = 'E:\\proj') {
  const result = spawnSync(
    process.execPath,
    ['-e', collectorScript, collectorPath, root, join(root, `collector-output-${withCli}.json`), cwd],
    { encoding: 'utf8', timeout: 15_000 },
  )
  if (result.status !== 0) throw new Error(result.stderr || String(result.error))
  return JSON.parse(result.stdout)
}

it('补丁文件名与已安装的 app-builder-lib 版本一致', () => {
  const { version } = require('app-builder-lib/package.json')
  expect(patchFile.endsWith(`app-builder-lib+${version}.patch`)).toBe(true)
})

async function withNpmCli(root) {
  const npmCli = join(root, 'node_modules', 'npm', 'bin', 'npm-cli.js')
  await mkdir(join(root, 'node_modules', 'npm', 'bin'), { recursive: true })
  await writeFile(npmCli, '')
  return npmCli
}

const withDrive = (value, toCase) => value.replace(/^([A-Za-z]):/, (_, drive) => `${toCase(drive)}:`)
const upper = drive => drive.toUpperCase()
const lower = drive => drive.toLowerCase()

it('Windows 下通过当前 Node 直接执行 npm CLI；node_modules 没有链接时不改写 cwd', async () => {
  const root = await fixture()
  const npmCli = await withNpmCli(root)

  const { spawns, execPath } = runCollector(root, true)

  expect(spawns).toHaveLength(1)
  expect(spawns[0].command).toBe(execPath)
  expect(spawns[0].args[0]).toBe(npmCli)
  expect(spawns[0].args.slice(1)).toEqual(['list', '--json'])
  expect(spawns[0].cwd).toBe('E:\\proj')
})

// npm list 只在 cwd 盘符写法与 file: 依赖 junction 目标（即安装时的 cwd）一致时才能解析根依赖；
// 不一致时根依赖被报成 missing，collector 随后把它们从 app.asar 中丢弃。旧补丁固定改成小写，
// 在大写盘符下安装的检出里正好造成这种缺包。这里用真实 junction 覆盖两个方向，只能在 Windows 上运行。
describe.runIf(process.platform === 'win32')('cwd 盘符跟随 node_modules 链接目标', () => {
  async function project(root, linkCase, scoped) {
    const dir = join(root, 'project')
    const target = join(dir, 'packages', 'linked')
    await mkdir(target, { recursive: true })
    await mkdir(join(dir, 'node_modules', '@scope'), { recursive: true })
    await writeFile(join(dir, 'node_modules', 'plain.txt'), '')
    const link = scoped ? join(dir, 'node_modules', '@scope', 'linked') : join(dir, 'node_modules', 'linked')
    await symlink(withDrive(target, linkCase), link, 'junction')
    return dir
  }

  for (const [title, linkCase, cwdCase, scoped] of [
    ['链接目标为小写盘符时把大写 cwd 改为小写', lower, upper, false],
    ['链接目标为大写盘符时把小写 cwd 改为大写', upper, lower, false],
    ['识别 scope 目录下的链接', lower, upper, true],
  ]) {
    it(title, async () => {
      const root = await fixture()
      await withNpmCli(root)
      const dir = await project(root, linkCase, scoped)

      const { spawns } = runCollector(root, true, withDrive(dir, cwdCase))

      expect(spawns[0].cwd).toBe(withDrive(dir, linkCase))
    })
  }
})

it('定位不到 npm CLI 时退回 PowerShell 包装且不改写 cwd', async () => {
  const root = await fixture()

  const { spawns } = runCollector(root, false)

  expect(spawns).toHaveLength(1)
  expect(spawns[0].command).toBe('powershell.exe')
  expect(spawns[0].args).toContain('-EncodedCommand')
  expect(spawns[0].cwd).toBe('E:\\proj')
})
