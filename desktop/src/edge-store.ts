import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { EdgeStore } from './edge-tab.js'

type Storage = Pick<Electron.SafeStorage, 'decryptString' | 'encryptString' | 'isEncryptionAvailable'>

// Only the Windows host opens this store, after Electron is ready. Keep
// pairing material outside project data, preferences and task history.
export function edgeStore(path: string, storage: Storage): EdgeStore {
  return {
    load() {
      if (!existsSync(path)) return
      const data = JSON.parse(storage.decryptString(readFileSync(path)))
      if (!Number.isInteger(data.port) || data.port < 1 || data.port > 65535 ||
          !/^chrome-extension:\/\/[a-p]{32}$/.test(data.origin) || !/^[\w-]{43}$/.test(data.key)) {
        throw new Error('Invalid Edge pairing')
      }
      return data
    },
    save(credential) {
      if (!storage.isEncryptionAvailable()) throw new Error('Cannot protect Edge pairing')
      mkdirSync(dirname(path), { recursive: true })
      const tmp = path + '.tmp'
      try {
        writeFileSync(tmp, storage.encryptString(JSON.stringify(credential)), { mode: 0o600 })
        renameSync(tmp, path)
      } finally { rmSync(tmp, { force: true }) }
    },
    clear() { rmSync(path, { force: true }) },
  }
}
