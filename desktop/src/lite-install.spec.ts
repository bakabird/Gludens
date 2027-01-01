import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDriverInstaller, driverPrompt, openEdgeExtensions } from './lite-install.js'

vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), spawn: vi.fn(),
}))
vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(), existsSync: vi.fn(),
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('Lite CUA installation', () => {
  it('defaults to cancellation and skips all downloads when declined or already installed', async () => {
    for (const locale of ['en', 'zh-CN']) {
      const prompt = driverPrompt(locale)
      expect(prompt.defaultId).toBe(1)
      expect(prompt.cancelId).toBe(1)
      expect(prompt.detail).toContain('GitHub')
    }
    const run = vi.fn()
    const confirm = vi.fn().mockResolvedValue(false)
    const install = createDriverInstaller(vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false), run)
    expect(await install('win32', confirm)).toBe('installed')
    expect(await install('win32', confirm)).toBe('cancelled')
    expect(await install('linux', confirm)).toBe('failed')
    expect(confirm).toHaveBeenCalledOnce()
    expect(run).not.toHaveBeenCalled()
  })

  it('deduplicates concurrent requests, verifies the result and allows retries', async () => {
    const check = vi.fn().mockResolvedValue(false)
    const confirm = vi.fn().mockResolvedValue(true)
    const run = vi.fn().mockRejectedValueOnce(new Error('download failed')).mockResolvedValue(undefined)
    const install = createDriverInstaller(check, run)
    const first = install('win32', confirm)
    expect(install('win32', confirm)).toBe(first)
    expect(await first).toBe('failed')
    expect(await install('win32', confirm)).toBe('failed')
    check.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    expect(await install('win32', confirm)).toBe('installed')
    expect(check).toHaveBeenCalledTimes(5)
    expect(confirm).toHaveBeenCalledTimes(3)
    expect(run).toHaveBeenCalledTimes(3)
  })

  it('does not execute a corrupted installer', async () => {
    const download = vi.fn(async () => new Response('modified installer'))
    vi.stubGlobal('fetch', download)
    const install = createDriverInstaller(async () => false)
    expect(await install('win32', async () => true)).toBe('failed')
    expect(download).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/raw\.githubusercontent\.com\/trycua\/cua\/[0-9a-f]{40}\/.*install\.ps1$/), expect.any(Object))
    expect(spawn).not.toHaveBeenCalled()
  })

  it('requires macOS 14 for new installs', async () => {
    const run = vi.fn()
    const install = createDriverInstaller(async () => false, run)
    const confirm = vi.fn().mockResolvedValue(true)
    vi.stubGlobal('process', { ...process, getSystemVersion: () => '13.6' })
    expect(await install('darwin', confirm)).toBe('failed')
    expect(confirm).not.toHaveBeenCalled()
    vi.stubGlobal('process', { ...process, getSystemVersion: () => '14.0' })
    await install('darwin', confirm)
    expect(run).toHaveBeenCalledWith('darwin')
  })
})

it('only opens the built-in extensions page using an installed Edge executable', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32', env: { ProgramFiles: 'C:\\Program Files' } })
  vi.mocked(existsSync).mockReturnValue(false)
  expect(await openEdgeExtensions()).toBe(false)
  expect(spawn).not.toHaveBeenCalled()
  vi.mocked(existsSync).mockReturnValue(true)
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() })
  vi.mocked(spawn).mockReturnValueOnce(child as never)
  const opening = openEdgeExtensions()
  child.emit('spawn')
  expect(await opening).toBe(true)
  expect(spawn).toHaveBeenCalledWith('C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    ['edge://extensions/'], { stdio: 'ignore', detached: true })
  expect(child.unref).toHaveBeenCalledOnce()
})
