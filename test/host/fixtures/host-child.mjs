import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const report = process.env.FIXTURE_REPORT
const mode = process.env.FIXTURE_MODE

function writeReport(secret) {
  if (typeof report !== 'string' || report.length === 0) return
  writeFileSync(report, JSON.stringify(mode === 'launch-args'
    ? {
      bootstrap: process.env.DSH_DESKTOP_HIDE_CONSOLE_BOOTSTRAP ?? '',
      execArgv: process.execArgv,
      argvHasSecret: process.argv.some(argument => argument.includes(secret)),
      environmentHasSecret: Object.values(process.env).some(value => typeof value === 'string' && value.includes(secret))
    }
    : {
      home: process.env.DSH_HOME ?? '',
      profile: process.env.DSH_DESKTOP_PROFILE ?? '',
      productName: process.env.DSH_DESKTOP_PRODUCT_NAME ?? '',
      execPath: process.execPath,
      secret,
      argvHasSecret: process.argv.some(argument => argument.includes(secret)),
      environmentHasSecret: Object.values(process.env).some(value => typeof value === 'string' && value.includes(secret))
    }))
}

function handleShutdown() {
  if (mode === 'inherited-pipes') {
    // Outlive the Host while holding its stdout/stderr open, like a plugin proxy.
    const proxy = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 4000)'], {
      stdio: ['ignore', 'inherit', 'inherit'], env: process.env
    })
    proxy.unref()
  }
  process.send?.({ type: 'shutdown-complete' }, () => { process.exit(0) })
}

const readyUrl = process.env.FIXTURE_READY_URL ?? 'http://127.0.0.1:9/'

if (mode === 'ready-before-auth') {
  process.send?.({ type: 'ready', url: readyUrl, injections: ['boot'] })
  process.on('message', message => {
    if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'shutdown') handleShutdown()
  })
} else {
  process.send?.({ type: 'starting', runId: '00000000-0000-4000-8000-000000000001' })
  process.on('message', message => {
    if (typeof message !== 'object' || message === null || !('type' in message)) return
    if (message.type === 'fixture-ping') {
      process.send?.({ type: 'fixture-pong' })
      return
    }
    if (message.type === 'desktop-auth' && typeof message.secret === 'string') {
      writeReport(message.secret)
      if (mode === 'output') {
        process.stdout.write('child-stdout\n')
        process.stderr.write('child-stderr http://127.0.0.1:9/?token=secret dsh-desktop-session=secret\n')
        process.exit(0)
      }
      if (mode === 'fatal') {
        process.send?.({ type: 'fatal', message: 'fixture failed' })
        process.exit(1)
      }
      if (mode === 'invalid') {
        process.send?.({ type: 'nope' })
        setTimeout(() => { process.exit(0) }, 1000)
        return
      }
      process.send?.({ type: 'ready', url: readyUrl, injections: ['boot'] })
      return
    }
    if (message.type === 'shutdown') handleShutdown()
  })
}
