import { HOST_PLUGIN_NAME } from './host-plugin-name'

/**
 * Built-in (Desktop host-inserted) plugin switches exchanged between the app
 * renderer and Main. The state persists in `DSH_HOME/desktop-host-plugins.json`
 * and takes effect when the Host starts again.
 */
export interface HostPluginSwitchEntry {
  /** Package name of the inserted plugin; also its Loader entry id. */
  readonly name: string
  /** Saved preference for the next Host start. */
  readonly enabled: boolean
  /** Whether the running Host was started with this plugin inserted. */
  readonly loaded: boolean
  /** Package description from the installation, when present. */
  readonly description?: string
}

export interface HostPluginSwitchSnapshot {
  readonly entries: readonly HostPluginSwitchEntry[]
  /** True when a saved preference differs from what the running Host loaded. */
  readonly restartRequired: boolean
}

export type HostPluginSwitchResult =
  | { readonly ok: true, readonly snapshot: HostPluginSwitchSnapshot }
  /**
   * `unknown-plugin`: not a switchable built-in plugin.
   * `market-active`: an enabled market copy with the same name owns the Profile entry.
   * `failed`: persistence failed; `detail` carries the diagnostic.
   */
  | { readonly ok: false, readonly reason: 'unknown-plugin' | 'market-active' | 'failed', readonly detail?: string }

/** Validated arguments of one switch request. Renderer input is untrusted. */
export function parseHostPluginSwitchRequest(name: unknown, enabled: unknown): { name: string, enabled: boolean } | undefined {
  if (typeof name !== 'string' || !HOST_PLUGIN_NAME.test(name) || typeof enabled !== 'boolean') return undefined
  return { name, enabled }
}
