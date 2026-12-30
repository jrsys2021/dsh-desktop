import { defineTool } from '@deepseek-ai/dsh-tools'
import { approveEscalation } from '@deepseek-ai/dsh-sandbox'
import { prepareLocalInstall } from './local-install.mjs'

/** Registerable agent tool; all package mutation remains owned by Plugin Manager. */
export function localWorkbenchInstallTool(ctx, restartStatus) {
  return defineTool({
    name: 'install_local_workbench',
    description: '将已构建的本地工作台 .tgz 通过插件管理器安装到当前 Desktop Profile。在用户要求你开发并安装工作台后使用；无需手动进入安装页面。安装会影响此 Profile 中的每个会话。仅在用户授权更新现有工作台时才传入 replace。查看 application：applied 表示需验证其界面，restart-required 表示请用户在当前任务完成后重启 Harness。failed、cancelled 或 overridden 表示工作台未处于启用状态。绝不要重启你自己正在运行的 Harness 会话。不得使用 CLI 或修改 Profile 绕过被拒绝的安装。',
    parameters: {
      path: { type: 'string', required: true, description: '这台 Desktop 主机上已校验的 .tgz 的绝对路径（最大 8 MiB）。' },
      replace: { type: 'boolean', description: '仅当更新已获授权时替换同一软件包；默认为 false。' },
      approvedBuilds: { type: 'array', items: { type: 'string' }, description: '来自 pendingBuilds 的包名，仅在明确批准执行其安装脚本后传入。' }
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    isConcurrencySafe: () => false,
    presentCall: args => ({ card: 'generic', kind: 'execute', title: '安装本地工作台', rawInput: args }),
    async execute(args, exec) {
      const policy = ctx.sandboxPolicy.resolve(exec.agent ? { session: exec.agent.session } : {})
      await approveEscalation({
        requestedMode: 'danger-full-access', effectiveMode: policy.mode, subject: '本地工作台安装',
        justification: '在共享 Desktop Profile 中安装本地工作台。已安装的插件代码在工作区沙箱之外运行。'
      }, { approver: ctx.get('approval'), agent: exec.agent, callId: exec.callId,
        toolName: 'install_local_workbench', signal: exec.signal })
      exec.signal.throwIfAborted()
      const target = await prepareLocalInstall(args.path)
      try {
        exec.signal.throwIfAborted()
        const requestId = `workbench-${exec.callId}`
        const cancel = () => {
          void ctx.pluginManager.cancelInstall(requestId).catch(error => ctx.logger?.warn?.('Local workbench cancellation failed: %s', error.message))
        }
        exec.signal.addEventListener('abort', cancel, { once: true })
        let result
        try {
          result = await ctx.pluginManager.installBundle(target.spec, {
            expectedName: target.name, expectedVersion: target.version, replace: args.replace === true,
            requestId, ...(args.approvedBuilds === undefined ? {} : { approvedBuilds: args.approvedBuilds })
          })
        } finally { exec.signal.removeEventListener('abort', cancel) }
        if (!result || !['applied', 'restart-required', 'failed', 'cancelled', 'overridden'].includes(result.application)) {
          throw new Error('插件管理器未返回生命周期结果。')
        }
        if (result.application === 'applied') {
          try { await restartStatus.acknowledge(target.name) }
          catch (error) { ctx.logger?.warn?.('Local installation applied, but restart status reconciliation failed: %s', error.message) }
        }
        return JSON.stringify({ packageName: target.name, version: target.version, ...result })
      } finally {
        // A cleanup error must not hide an already completed manager operation.
        try { await target.cleanup() }
        catch (error) { ctx.logger?.warn?.('Could not remove local install staging: %s', error.message) }
      }
    }
  })
}
