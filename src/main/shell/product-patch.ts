import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Scalar, stringify } from 'yaml'
import { parseDeclaredHostPlugins } from '../../shared/host-plugin-name'

/** Product metadata is authoritative; never discover a product through a parent checkout. */

interface DesktopInsertRow {
  id: string
  name: string
  config?: Record<string, unknown>
}

type DesktopPatchEntry =
  | { id: string, disabled: true }
  | { id: string, config: Record<string, unknown> }
  | { insert: readonly DesktopInsertRow[] }

function jsExpr(expression: string): Scalar<string> {
  const node = new Scalar(expression)
  node.tag = '!!js'
  return node
}

function declaredHostPluginRows(metadata: unknown): DesktopInsertRow[] {
  return (parseDeclaredHostPlugins(metadata) ?? []).map(name => ({ id: name, name }))
}

/**
 * Desktop profile overlay. Analytics, the official account page, and official
 * model API session-log upload stay off. The official sidebar brand is replaced
 * by the product client UI.
 * The normal profile also mounts workbenches, the plugin market installer,
 * Office, and PPT. Safe Mode keeps the account and brand overlay only.
 */
const DESKTOP_PRODUCT_PATCH_BASE_ENTRIES: readonly DesktopPatchEntry[] = [
  { id: 'desktop-product-telemetry', disabled: true },
  { id: 'product-analytics', disabled: true },
  { id: 'ui-settings-account', disabled: true },
  { id: 'ui-account-notifications', disabled: true },
  { id: 'ui-brand-official', disabled: true },
  { id: 'session-log-deepseek', disabled: true },
  { id: 'ui-settings-session-log', disabled: true },
  { id: 'deepseek-account', config: { desktopPlatform: null } }
]

const DESKTOP_CLIENT_UI_ROW: DesktopInsertRow = {
  id: 'dsh-desktop-client-ui',
  name: 'dsh-desktop-client-ui'
}

function desktopNormalRows(): DesktopInsertRow[] {
  return [
    {
      id: 'dsh-desktop-workbenches',
      name: 'dsh-desktop-workbenches',
      config: { root: jsExpr("dshHomePath('desktop-workbenches')") }
    },
    {
      id: 'dsh-desktop-market-installer',
      name: 'dsh-desktop-market-installer'
    },
    {
      id: 'dsh-desktop-office',
      name: 'dsh-desktop-office',
      config: {
        resources: jsExpr('process.env.DSH_DESKTOP_OFFICE_RESOURCES'),
        cli: jsExpr('process.env.DSH_DESKTOP_OFFICE_CLI')
      }
    },
    // Keep the existing kimi-ppt directory so projects created by the previous shell still open.
    {
      id: 'dsh-ppt-composer',
      name: 'dsh-ppt-composer',
      config: { root: jsExpr("dshHomePath('kimi-ppt')") }
    },
    // Model call trace: off at every start, in-memory only.
    {
      id: 'dsh-desktop-llm-trace',
      name: 'dsh-desktop-llm-trace'
    }
  ]
}

// Windows development only. The packaged overlay never includes this row.
// @deepseek-ai/dsh-hmr waits forever for a watcher ready event on Windows.
const WINDOWS_DEV_HMR_DISABLE_ENTRY: DesktopPatchEntry = {
  id: 'hmr',
  disabled: true
}

/** Rows a user may switch off. The client UI stays: it owns the switch page,
 * restart and Safe Mode entries, and other host plugins inject it.
 */
function switchableHostRows(metadata?: unknown): DesktopInsertRow[] {
  const rows = [...declaredHostPluginRows(metadata), ...desktopNormalRows()]
  const seen = new Set<string>([DESKTOP_CLIENT_UI_ROW.name])
  return rows.filter(row => {
    if (seen.has(row.name)) return false
    seen.add(row.name)
    return true
  })
}

/** Package names of the built-in plugins the normal profile may switch off. */
export function switchableDesktopHostPlugins(metadata?: unknown): string[] {
  return switchableHostRows(metadata).map(row => row.name)
}

export interface DesktopProductPatchOptions {
  skipBlockingHmr?: boolean
  /** Built-in plugins switched off by the user; ignored in Safe Mode. */
  disabledHostPlugins?: readonly string[]
}

function desktopPatchEntries(
  mode: DesktopProductPatchMode,
  metadata?: unknown,
  options?: DesktopProductPatchOptions
): DesktopPatchEntry[] {
  // Drop the insertion instead of appending a disabled row: an inserted row
  // that is never inserted cannot load, and its config expressions never run.
  const disabled = new Set(options?.disabledHostPlugins ?? [])
  const insertRows: DesktopInsertRow[] = mode === 'safe'
    ? [DESKTOP_CLIENT_UI_ROW]
    : [DESKTOP_CLIENT_UI_ROW, ...switchableHostRows(metadata).filter(row => !disabled.has(row.name))]
  // The official skill-office row is mounted by the web app's own patch and
  // only lists the Office skills; the desktop Office plugin adds the business
  // skills. Switching Office off has to silence both, not just the inserted row.
  const officeDisabledEntries: DesktopPatchEntry[] = mode === 'desktop' && disabled.has('dsh-desktop-office')
    ? [{ id: 'skill-office', disabled: true }]
    : []
  return [
    ...DESKTOP_PRODUCT_PATCH_BASE_ENTRIES,
    { insert: insertRows },
    ...officeDisabledEntries,
    ...(options?.skipBlockingHmr === true ? [WINDOWS_DEV_HMR_DISABLE_ENTRY] : [])
  ]
}

export const DESKTOP_SAFE_PRODUCT_PATCH = stringify(desktopPatchEntries('safe'), { lineWidth: 0 })

export function buildDesktopProductPatch(metadata?: unknown): string {
  return stringify(desktopPatchEntries('desktop', metadata), { lineWidth: 0 })
}

export const DESKTOP_PRODUCT_PATCH = buildDesktopProductPatch()

export type DesktopProductPatchMode = 'desktop' | 'safe'

export async function writeDesktopProductPatch(
  dshHome: string,
  mode: DesktopProductPatchMode = 'desktop',
  metadata?: unknown,
  options?: DesktopProductPatchOptions
): Promise<string> {
  await mkdir(dshHome, { recursive: true })
  const path = join(dshHome, 'desktop-product.patch.yml')
  const text = stringify(desktopPatchEntries(mode, metadata, options), { lineWidth: 0 })
  await writeFile(path, text)
  return path
}
