import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { installSharpWasmResolution } from '../../src/host/sharp-wasm.ts'

// Electron-as-node on Linux cannot load sharp's native backend in-process.
// Mirror the host runtime's WebAssembly resolution before the test imports sharp.
if (process.platform === 'linux' && process.versions.electron !== undefined) {
  installSharpWasmResolution(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'))
}
