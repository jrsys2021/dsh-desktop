import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { readDisabledHostPlugins, setHostPluginEnabled } from '../profile/host-plugin-state'
import { listDisabledProfilePlugins } from '../profile/plugin-disable'
import { listInstalledProfilePlugins } from '../recovery/plugin-recovery'

// Mirrors DESKTOP_PROFILE in ./safe-mode-page, which pulls in the Electron protocol module.
const DESKTOP_PROFILE = 'desktop'
import type {
  HostPluginSwitchEntry,
  HostPluginSwitchResult,
  HostPluginSwitchSnapshot
} from '../../shared/host-plugin-switches'
import { switchableDesktopHostPlugins } from './product-patch'

export interface HostPluginSwitchesOptions {
  dshHome: string
  /** Application package metadata (`dshDesktopHostPlugins`). */
  metadata: unknown
  /** Installation anchor used to read package descriptions. */
  packageAnchor: string
  /** Normal profile whose market packages may collide; defaults to `desktop`. */
  profile?: string
  onError?: (error: unknown, context: string) => void
}

/**
 * Desktop built-in plugin switches. Preferences persist immediately; the
 * product patch reads them on the next Host start, so the running Host keeps
 * what it loaded until the user restarts.
 */
export class HostPluginSwitches {
  private loaded: ReadonlySet<string> | undefined
  private readonly descriptions = new Map<string, string | undefined>()

  constructor(private readonly options: HostPluginSwitchesOptions) {}

  /** Names switched off for the next start. A malformed state file must not
   * block startup: it is reported and every built-in plugin stays enabled.
   */
  async disabledForLaunch(): Promise<string[]> {
    try {
      return await readDisabledHostPlugins(this.options.dshHome)
    } catch (error: unknown) {
      this.options.onError?.(error, 'read built-in plugin switches')
      return []
    }
  }

  /** Record what the Host about to start will insert. */
  markLaunched(disabled: readonly string[]): void {
    const omitted = new Set(disabled)
    this.loaded = new Set(this.names().filter(name => !omitted.has(name)))
  }

  async snapshot(): Promise<HostPluginSwitchSnapshot> {
    const disabled = new Set(await readDisabledHostPlugins(this.options.dshHome))
    const entries: HostPluginSwitchEntry[] = []
    for (const name of this.names()) {
      const enabled = !disabled.has(name)
      const description = await this.describe(name)
      entries.push({
        name,
        enabled,
        // Before the first launch completes there is nothing loaded to differ from.
        loaded: this.loaded?.has(name) ?? enabled,
        ...(description === undefined ? {} : { description })
      })
    }
    return { entries, restartRequired: entries.some(entry => entry.enabled !== entry.loaded) }
  }

  async setEnabled(name: string, enabled: boolean): Promise<HostPluginSwitchResult> {
    if (!this.names().includes(name)) return { ok: false, reason: 'unknown-plugin' }
    try {
      // An enabled market copy with the same name in the running profile would
      // collide with the in-box insertion at the next start. The user resolves
      // it in plugin management; this page never switches market packages.
      if (enabled && await this.marketCopyActive(name)) return { ok: false, reason: 'market-active' }
      await setHostPluginEnabled(this.options.dshHome, name, enabled)
      return { ok: true, snapshot: await this.snapshot() }
    } catch (error: unknown) {
      this.options.onError?.(error, `switch built-in plugin ${name}`)
      return { ok: false, reason: 'failed', detail: error instanceof Error ? error.message : String(error) }
    }
  }

  private async marketCopyActive(name: string): Promise<boolean> {
    const profile = this.options.profile ?? DESKTOP_PROFILE
    const installed = await listInstalledProfilePlugins(this.options.dshHome, profile)
    if (!installed.includes(name)) return false
    return !(await listDisabledProfilePlugins(this.options.dshHome, [name], profile)).includes(name)
  }

  private names(): string[] {
    return switchableDesktopHostPlugins(this.options.metadata)
  }

  private async describe(name: string): Promise<string | undefined> {
    if (this.descriptions.has(name)) return this.descriptions.get(name)
    let description: string | undefined
    try {
      const manifestPath = createRequire(this.options.packageAnchor).resolve(`${name}/package.json`)
      const manifest: unknown = JSON.parse(await readFile(manifestPath, 'utf8'))
      const value: unknown = manifest !== null && typeof manifest === 'object' ? Reflect.get(manifest, 'description') : undefined
      description = typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
    } catch {
      // Descriptions are optional display text. A package without an exported
      // package.json still gets a switch; its load failure surfaces at startup.
      description = undefined
    }
    this.descriptions.set(name, description)
    return description
  }
}
