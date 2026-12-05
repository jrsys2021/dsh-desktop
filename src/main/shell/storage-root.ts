import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'

/**
 * Where Desktop keeps its own state. The default stays under the OS application
 * data directory; a portable build or an explicit override moves the whole tree
 * beside the application. `userData` keeps the product directory name in every
 * case, so production and development never share one tree.
 */
export type StorageRootSource = 'argument' | 'environment' | 'portable' | 'default'

export interface StorageRoot {
  root: string
  userData: string
  source: StorageRootSource
}

export interface StorageRootInput {
  /** Electron's `appData`, the default parent of `userData`. */
  appData: string
  /** Directory that holds the executable; a portable build puts its data here. */
  appDirectory: string
  /** Product directory name, already validated by the identity resolver. */
  directoryName: string
  args: readonly string[]
  env: NodeJS.ProcessEnv
  /** A marker file beside the executable; packaging writes it for portable builds. */
  portableMarker: boolean
}

export const DATA_DIRECTORY_ARGUMENT = '--data-dir'
export const DATA_DIRECTORY_ENV = 'DSH_DESKTOP_DATA_DIR'

function absoluteDirectory(value: string, field: string): string {
  const trimmed = value.trim()
  if (trimmed === '') throw new Error(field + ' must be a non-empty directory path.')
  // A relative root would depend on the launcher's cwd, which differs between
  // shortcuts, terminal launches and relaunches.
  if (!isAbsolute(trimmed)) throw new Error(field + ' must be an absolute directory path.')
  return resolve(trimmed)
}

/**
 * The `--data-dir` value, whichever spelling the launcher used. A bare flag
 * without a value is an error rather than a silent fallback.
 */
export function dataDirectoryArgument(args: readonly string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (argument === undefined) continue
    if (argument === DATA_DIRECTORY_ARGUMENT) {
      const value = args[index + 1]
      if (value === undefined) throw new Error(DATA_DIRECTORY_ARGUMENT + ' requires a directory path.')
      return value
    }
    if (argument.startsWith(DATA_DIRECTORY_ARGUMENT + '=')) {
      return argument.slice(DATA_DIRECTORY_ARGUMENT.length + 1)
    }
  }
  return undefined
}

export function resolveStorageRoot(input: StorageRootInput): StorageRoot {
  const argument = dataDirectoryArgument(input.args)
  const environment = input.env[DATA_DIRECTORY_ENV]
  const chosen = argument !== undefined
    ? { value: absoluteDirectory(argument, DATA_DIRECTORY_ARGUMENT), source: 'argument' as const }
    : environment !== undefined && environment.trim() !== ''
      ? { value: absoluteDirectory(environment, DATA_DIRECTORY_ENV), source: 'environment' as const }
      : input.portableMarker
        ? { value: join(input.appDirectory, 'data'), source: 'portable' as const }
        : { value: input.appData, source: 'default' as const }
  return { root: chosen.value, userData: join(chosen.value, input.directoryName), source: chosen.source }
}

/**
 * Prove the root can be written before any state is created there. Callers fall
 * back to the default root and report the failure; a path that happens to exist
 * is not evidence, because Program Files and read-only media accept neither.
 */
export async function probeStorageRoot(directory: string): Promise<boolean> {
  const probe = join(directory, '.dsh-write-probe-' + randomUUID())
  try {
    await mkdir(directory, { recursive: true })
    await writeFile(probe, 'ok')
    await rm(probe, { force: true })
    return true
  } catch {
    // The boolean is the whole answer here; the caller reports the directory.
    return false
  }
}
