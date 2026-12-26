import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { registeredWorkspace } from '@ludens/protocol/ludens'

import { browserViewportPreference, type BrowserViewportPreference } from '@ludens/protocol/viewport'

export interface BrowserUrlPreferenceStore {
  readViewport?(sessionId: string): Promise<BrowserViewportPreference | undefined>
  writeViewport?(sessionId: string, viewport: BrowserViewportPreference): Promise<void>
  readLastUrl(sessionId: string): Promise<string | undefined>
  writeLastUrl(sessionId: string, url: string): Promise<void>
}

function isPersistableExternalUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

async function readJsonObject(filePath: string): Promise<Record<string, unknown>> {
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return isPlainObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

async function writeJsonAtomic(filePath: string, value: Record<string, unknown>): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${randomUUID()}.tmp`
  try {
    await writeFile(tempPath, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
    await rename(tempPath, filePath)
  } finally {
    await rm(tempPath, { force: true }).catch(() => {})
  }
}

/**
 * Persists the most recent external (`http:`/`https:`) navigation URL per `sessionId`.
 * - Registered workspaces store it inside `<workspace>/.ludens/settings.json` under `browser.sessions[sessionId]`
 *   (preserving all existing workspace settings such as perception overrides).
 * - Unregistered / ad-hoc sessions fall back to `<home>/browser-preferences.json`.
 */
export function createBrowserUrlPreferenceStore(home: string): BrowserUrlPreferenceStore {
  const writeQueues = new Map<string, Promise<void>>()

  const resolveStoragePath = async (sessionId: string): Promise<{ path: string; isWorkspaceSettings: boolean }> => {
    try {
      const reg = await registeredWorkspace(sessionId, home)
      if (reg?.workspace) {
        return {
          path: join(reg.workspace, '.ludens', 'settings.json'),
          isWorkspaceSettings: true,
        }
      }
    } catch {
      // Fall back to home-level preferences when sessionId is not a registered workspace.
    }
    return {
      path: join(home, 'browser-preferences.json'),
      isWorkspaceSettings: false,
    }
  }

  const enqueue = (filePath: string, task: () => Promise<void>): Promise<void> => {
    const previous = writeQueues.get(filePath) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(task)
    writeQueues.set(filePath, next)
    void next.catch(() => {}).finally(() => {
      if (writeQueues.get(filePath) === next) {
        writeQueues.delete(filePath)
      }
    })
    return next
  }

  const readSession = async (id: string) => {
    const { path, isWorkspaceSettings } = await resolveStoragePath(id)
    await writeQueues.get(path)?.catch(() => {})
    const doc = await readJsonObject(path)
    const container = isWorkspaceSettings ? (isPlainObject(doc.browser) ? doc.browser : {}) : doc
    const sessions = isPlainObject(container.sessions) ? container.sessions : {}
    const entry = isPlainObject(sessions[id]) ? sessions[id] : {}
    return { entry, fallbackUrl: isWorkspaceSettings ? container.lastUrl : undefined }
  }

  const updateSession = async (id: string, patch: { lastUrl?: string; viewport?: BrowserViewportPreference }) => {
    const { path, isWorkspaceSettings } = await resolveStoragePath(id)
    await enqueue(path, async () => {
      const doc = await readJsonObject(path)
      const container = isWorkspaceSettings ? (isPlainObject(doc.browser) ? doc.browser : {}) : doc
      const sessions = isPlainObject(container.sessions) ? container.sessions : {}
      const entry = isPlainObject(sessions[id]) ? sessions[id] : {}
      container.sessions = { ...sessions, [id]: { ...entry, ...patch, updatedAt: new Date().toISOString() } }
      if (isWorkspaceSettings) {
        if (patch.lastUrl) container.lastUrl = patch.lastUrl
        doc.browser = container
      } else {
        doc.version = 1
      }
      await writeJsonAtomic(path, doc)
    })
  }

  return {
    async readViewport(id) {
      const { entry } = await readSession(id)
      const v = entry.viewport
      return isPlainObject(v) ? browserViewportPreference(v.browserPreset, v.width, v.height) : undefined
    },
    writeViewport: (id, viewport) => updateSession(id, { viewport }),
    async readLastUrl(sessionId) {
      if (!sessionId.trim()) return undefined
      const { entry, fallbackUrl } = await readSession(sessionId.trim())
      if (isPersistableExternalUrl(entry.lastUrl)) return entry.lastUrl.trim()
      return isPersistableExternalUrl(fallbackUrl) ? fallbackUrl.trim() : undefined
    },
    async writeLastUrl(sessionId, url) {
      if (!sessionId.trim() || !isPersistableExternalUrl(url)) return
      await updateSession(sessionId.trim(), { lastUrl: new URL(url.trim()).toString() })
    },
  }
}
