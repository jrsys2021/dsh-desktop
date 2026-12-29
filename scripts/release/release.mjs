import { spawnSync } from 'node:child_process'
import { accessSync, constants, readFileSync } from 'node:fs'
import { dirname, delimiter, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm'

export function nextPatchVersion(version) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version)
  if (!match) throw new Error(`无法从当前版本 ${version} 自动递增 patch，只支持 X.Y.Z 正式版本`)
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`
}

export function resolvePackageTarget(platform, arch) {
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) {
    return { script: `package:mac:${arch}`, output: `dist/dsh-desktop-mac-${arch}.dmg` }
  }
  if (platform === 'win32' && arch === 'x64') {
    return { script: 'package:win', output: 'dist/dsh-desktop-windows-x64-setup.exe' }
  }
  if (platform === 'linux' && arch === 'x64') {
    return { script: 'package:linux:x64', output: 'dist/dsh-desktop-linux-amd64-{version}.deb' }
  }
  return null
}

export function parseReleaseArgs(argv) {
  let mode
  let dryRun = false
  let noBump = false
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') return { help: true }
    if (arg === '--dry-run') {
      dryRun = true
      continue
    }
    if (arg === '--no-bump') {
      noBump = true
      continue
    }
    if (arg === 'local' || arg === 'publish') {
      if (mode) throw new Error('只能指定一个发布模式')
      mode = arg
      continue
    }
    throw new Error(`未知参数: ${arg}`)
  }
  if (!mode) throw new Error('必须指定发布模式 local 或 publish')
  return { mode, dryRun, noBump }
}

function printHelp() {
  console.log(`用法:
  npm run release -- local   自动递增 patch 版本并在当前平台生成安装包
  npm run release -- publish 自动递增 patch 版本、校验、本地打包、提交、打 tag 并推送触发 GitHub Actions

可选参数:
  --no-bump  沿用当前 package.json 版本，不递增版本号
  --dry-run  仅显示将执行的操作，不修改文件或执行命令
  --help     显示此帮助

本地打包按当前系统与架构自动选择：macOS arm64/x64、Windows x64、Linux x64。`)
}

function readVersion() {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  return pkg.version
}

function findSystemNode() {
  if (!process.versions.electron) return process.execPath
  const pathEntries = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  for (const entry of pathEntries) {
    if (entry.split(/[\\/]/).includes('.desktop-bin')) continue
    const candidate = join(entry, process.platform === 'win32' ? 'node.exe' : 'node')
    try {
      accessSync(candidate, constants.X_OK)
    } catch {
      continue
    }
    const cleanEnv = { ...process.env }
    delete cleanEnv.ELECTRON_RUN_AS_NODE
    const probe = spawnSync(candidate, ['-p', 'process.versions.electron ?? ""'], {
      encoding: 'utf8',
      env: cleanEnv
    })
    if (probe.status === 0 && probe.stdout.trim() === '') return candidate
  }
  throw new Error('当前使用 Electron 的 Node 运行时，且 PATH 中未找到可用的系统 Node')
}

function childEnvironment() {
  const node = findSystemNode()
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  env.PATH = `${dirname(node)}${delimiter}${process.env.PATH ?? ''}`
  return env
}

function run(command, args, env, { capture = false } = {}) {
  console.log(`\n$ ${[command, ...args].join(' ')}`)
  const result = spawnSync(command, args, {
    cwd: root,
    env,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    shell: process.platform === 'win32' && command === npmCommand
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = capture ? `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() : ''
    throw new Error(`命令失败（退出码 ${result.status ?? 'unknown'}）: ${[command, ...args].join(' ')}${detail ? `\n${detail}` : ''}`)
  }
  return result
}

function git(args, env, options) {
  return run('git', args, env, { capture: true, ...options }).stdout.trim()
}

function ensureCleanTree(env) {
  const status = git(['status', '--porcelain'], env)
  if (status) throw new Error(`工作区不干净，请先提交或暂存改动:\n${status}`)
}

function ensureMainBranch(env) {
  const branch = git(['branch', '--show-current'], env)
  if (branch !== 'main') throw new Error(`正式发布需要在 main 分支执行，当前分支是 ${branch || '(detached)'}`)
}

function ensureTagAbsent(env, version) {
  const result = spawnSync('git', ['rev-parse', '--quiet', '--verify', `refs/tags/v${version}`], {
    cwd: root,
    env
  })
  if (result.status === 0) throw new Error(`标签 v${version} 已存在，拒绝覆盖`)
}

function bumpPatch(env, expectedVersion) {
  run(npmCommand, ['version', 'patch', '--no-git-tag-version'], env, { capture: true })
  const actual = readVersion()
  if (actual !== expectedVersion) throw new Error(`版本更新失败：期望 ${expectedVersion}，实际 ${actual}`)
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  if (lock.version !== expectedVersion || lock.packages?.['']?.version !== expectedVersion) {
    throw new Error('package-lock.json 版本未同步更新')
  }
}

function restoreVersionFiles(env) {
  try {
    git(['reset', '-q', '--', 'package.json', 'package-lock.json'], env, { capture: true })
    git(['checkout', '--', 'package.json', 'package-lock.json'], env, { capture: true })
    console.error('已恢复 package.json 与 package-lock.json')
  } catch (error) {
    console.error(`恢复版本文件失败: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function main() {
  const options = parseReleaseArgs(process.argv.slice(2))
  if (options.help) {
    printHelp()
    return
  }
  const initialVersion = readVersion()
  const nextVersion = options.noBump ? initialVersion : nextPatchVersion(initialVersion)
  if (options.noBump) {
    console.log(`版本保持不变: ${nextVersion}`)
  } else {
    console.log(`版本将递增: ${initialVersion} -> ${nextVersion}`)
  }
  const target = resolvePackageTarget(process.platform, process.arch)
  const packageStep = target
    ? `本地打包（npm run ${target.script}）`
    : `本地打包（当前平台 ${process.platform}/${process.arch} 不支持）`
  if (options.dryRun) {
    console.log(`\n[dry-run] mode=${options.mode}`)
    const versionStep = options.noBump ? '沿用当前版本' : '更新版本'
    if (options.mode === 'publish') {
      console.log(`将执行: 检查 git -> ${versionStep} -> typecheck -> 全量测试 -> ${packageStep} -> commit -> tag -> push`)
    } else {
      console.log(`将执行: 检查 git -> ${versionStep} -> ${packageStep}`)
    }
    console.log('不会修改文件，也不会执行命令。')
    return
  }
  if (!target) {
    throw new Error(`当前平台 ${process.platform}/${process.arch} 不支持本地打包；支持 darwin/arm64、darwin/x64、win32/x64、linux/x64`)
  }

  const env = childEnvironment()
  ensureCleanTree(env)
  if (options.mode === 'publish') {
    ensureMainBranch(env)
    ensureTagAbsent(env, nextVersion)
  }

  let bumped = false
  let committed = false
  try {
    if (!options.noBump) {
      bumpPatch(env, nextVersion)
      bumped = true
    }
    if (options.mode === 'publish') {
      run(npmCommand, ['run', 'typecheck'], env)
      run(npmCommand, ['test'], env)
    }
    run(npmCommand, ['run', target.script], env)
    if (options.mode === 'local') {
      console.log(`\n本地包已生成: ${target.output.replace('{version}', nextVersion)}`)
      if (options.noBump) {
        console.log('版本号未改变，未修改版本文件。')
      } else {
        console.log('版本文件保持未提交状态，请检查后提交。')
      }
      return
    }
    ensureTagAbsent(env, nextVersion)
    if (!options.noBump) git(['add', 'package.json', 'package-lock.json'], env)
    const staged = git(['status', '--porcelain'], env)
    const unexpected = staged.split('\n').filter(Boolean).filter(line => {
      if (options.noBump) return true
      return !/^[MADRCU? ]{1,2} (package\.json|package-lock\.json)$/.test(line)
    })
    if (unexpected.length > 0) throw new Error(`打包后出现未预期的变更:\n${unexpected.join('\n')}`)
    if (staged) {
      git(['commit', '-m', `发布 v${nextVersion}`], env)
      committed = true
    }
    git(['tag', `v${nextVersion}`], env)
    git(['push', '--atomic', 'origin', 'main', `refs/tags/v${nextVersion}`], env)
    console.log(`\n已推送 v${nextVersion}，GitHub Actions 发布流程已触发。`)
    console.log('正式发布仍需按 release runbook 完成飞书人工确认。')
  } catch (error) {
    if (bumped && !committed) restoreVersionFiles(env)
    throw error
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
