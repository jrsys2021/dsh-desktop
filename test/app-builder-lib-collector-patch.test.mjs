import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'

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
const [collectorPath, root, output] = process.argv.slice(1)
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
collector.streamCollectorCommandToFile(command, ['list', '--json'], 'E:\\\\proj', output).then(
  () => console.log(JSON.stringify({ spawns, execPath: process.execPath })),
  (error) => {
    console.error(error.stack || String(error))
    process.exit(1)
  },
)
`

function runCollector(root, withCli) {
  const result = spawnSync(
    process.execPath,
    ['-e', collectorScript, collectorPath, root, join(root, `collector-output-${withCli}.json`)],
    { encoding: 'utf8', timeout: 15_000 },
  )
  if (result.status !== 0) throw new Error(result.stderr || String(result.error))
  return JSON.parse(result.stdout)
}

it('补丁文件名与已安装的 app-builder-lib 版本一致', () => {
  const { version } = require('app-builder-lib/package.json')
  expect(patchFile.endsWith(`app-builder-lib+${version}.patch`)).toBe(true)
})

it('Windows 下通过当前 Node 直接执行 npm CLI，并保持盘符小写', async () => {
  const root = await fixture()
  const npmCli = join(root, 'node_modules', 'npm', 'bin', 'npm-cli.js')
  await mkdir(join(root, 'node_modules', 'npm', 'bin'), { recursive: true })
  await writeFile(npmCli, '')

  const { spawns, execPath } = runCollector(root, true)

  expect(spawns).toHaveLength(1)
  expect(spawns[0].command).toBe(execPath)
  expect(spawns[0].args[0]).toBe(npmCli)
  expect(spawns[0].args.slice(1)).toEqual(['list', '--json'])
  expect(spawns[0].cwd).toBe('e:\\proj')
})

it('定位不到 npm CLI 时退回 PowerShell 包装且不改写 cwd', async () => {
  const root = await fixture()

  const { spawns } = runCollector(root, false)

  expect(spawns).toHaveLength(1)
  expect(spawns[0].command).toBe('powershell.exe')
  expect(spawns[0].args).toContain('-EncodedCommand')
  expect(spawns[0].cwd).toBe('E:\\proj')
})
