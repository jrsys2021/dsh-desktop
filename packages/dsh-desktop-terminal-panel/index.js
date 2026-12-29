/** Host half of the terminal panel plugin: session projection plus the shared model/user terminal. */
import { createTerminalPanelProjection } from './projection.js'
import { installSharedTerminal } from './shared-terminal.js'

export const name = 'dsh-desktop-terminal-panel'
export const inject = ['sessionProjections']

/**
 * Register the projection unit and the shared-terminal tool bridge. The
 * returned handles are owned by this plugin's fiber, so unloading releases
 * them automatically.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export async function apply(ctx) {
  await ctx.sessionProjections.register(createTerminalPanelProjection())
  if (typeof ctx.on !== 'function') return
  const dispose = installSharedTerminal(ctx)
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'dsh-desktop-terminal-panel: shared terminal')
  }
}
