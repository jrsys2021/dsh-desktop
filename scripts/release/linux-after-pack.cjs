const path = require('node:path')
const { existsSync } = require('node:fs')

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'linux') {
    throw new Error('linux-after-pack.cjs is for Linux builds only')
  }

  const project = process.cwd()
  const verify = file => path.join(project, 'scripts', 'verify', file)
  const resources = path.join(context.appOutDir, 'resources')
  const warn = msg => console.warn(`[linux-after-pack] ${msg}`)

  // 硬校验：asar 解包布局（平台无关）
  if (existsSync(verify('verify-asar-unpack.cjs'))) {
    const { verifyAsarUnpack } = require(verify('verify-asar-unpack.cjs'))
    verifyAsarUnpack(resources)
  } else {
    warn('verify-asar-unpack.cjs not found, skipping')
  }

  // 软校验：PPT 运行时（Linux 上 sharp/libvips 可能崩溃，只警告不阻断）
  if (existsSync(verify('verify-packaged-ppt-runtime.cjs'))) {
    try {
      const verifyPpt = require(verify('verify-packaged-ppt-runtime.cjs'))
      await verifyPpt(context)
      console.log('Packaged PPT runtime passed')
    } catch (err) {
      warn(`PPT runtime verification failed (non-fatal): ${String(err?.message ?? err).trim().split('\n').slice(-1)}`)
    }
  } else {
    warn('verify-packaged-ppt-runtime.cjs not found, skipping')
  }

  // Office 运行时未打包，跳过
  if (process.env.LINUX_NO_OFFICE_RUNTIME === '1') {
    warn('Office runtime not bundled, skipping Office checks')
  }
}