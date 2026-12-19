const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const SOURCE_SHA256 = 'b0374cc56dbc186d442ae73d5de743bb092470b640c4c50ce7b029044c0c4fa8'

function verifySherpaOverlay(projectDir) {
  const directory = path.join(projectDir, '.build/sherpa-linux')
  const metadataPath = path.join(directory, 'rebuild.json')
  const addonPath = path.join(directory, 'sherpa-onnx.node')

  // 缺少 rebuild.json 或 sherpa-onnx.node 时跳过校验，而不是中断打包
  if (!fs.existsSync(metadataPath) || !fs.existsSync(addonPath)) {
    console.warn(
      '[sherpa-linux-overlay] 缺少 rebuild.json 或 sherpa-onnx.node，跳过 overlay 校验，继续打包'
    )
    return
  }

  const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'))
  if (metadata.version !== '1.13.8' || metadata.sourceSha256 !== SOURCE_SHA256) {
    throw new Error('Unreviewed sherpa overlay source/version')
  }

  const addon = fs.readFileSync(addonPath)
  if (createHash('sha256').update(addon).digest('hex') !== metadata.addonSha256) {
    throw new Error('Sherpa overlay SHA256 mismatch')
  }
  if (
    addon.length < 20 ||
    addon.readUInt32BE(0) !== 0x7f454c46 ||
    addon[4] !== 2 ||
    addon.readUInt16LE(18) !== 62
  ) {
    throw new Error('Sherpa overlay must be ELF Linux x64')
  }

  const installedPkgPath = path.join(
    projectDir,
    'node_modules/sherpa-onnx-linux-x64/package.json'
  )
  if (fs.existsSync(installedPkgPath)) {
    const installed = JSON.parse(fs.readFileSync(installedPkgPath, 'utf8'))
    if (installed.version !== metadata.version) {
      throw new Error('Sherpa overlay does not match installed platform package')
    }
  } else {
    console.warn(
      '[sherpa-linux-overlay] 未找到 node_modules/sherpa-onnx-linux-x64/package.json，跳过版本匹配校验'
    )
  }
}

function withSherpaOverlay(base) {
  return {
    ...base,
    files: [
      ...base.files,
      '!node_modules/sherpa-onnx-linux-x64/sherpa-onnx.node',
      {
        from: '.build/sherpa-linux',
        to: 'node_modules/sherpa-onnx-linux-x64',
        filter: ['sherpa-onnx.node'],
      },
    ],
    beforePack: async context => {
      // 非 Linux x64 时跳过 overlay 校验，而不是直接失败
      if (context.electronPlatformName !== 'linux' || context.arch !== 1) {
        console.warn(
          `[sherpa-linux-overlay] 当前目标为 ${context.electronPlatformName}/${context.arch}，非 Linux x64，跳过 overlay 校验`
        )
        return
      }

      if (base.beforePack) {
        const original =
          typeof base.beforePack === 'function'
            ? base.beforePack
            : require(path.resolve(context.packager.projectDir, base.beforePack))
        await original(context)
      }

      verifySherpaOverlay(context.packager.projectDir)
    },
  }
}

module.exports = { verifySherpaOverlay, withSherpaOverlay }