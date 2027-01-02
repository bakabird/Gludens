import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { win32 } from 'node:path'
import type { MessageBoxOptions } from 'electron'
import { DRIVER_VERSION, installDriver } from '../../scripts/setup/cua.mjs'

type Result = 'installed' | 'cancelled' | 'failed'

export function driverPrompt(locale: string): MessageBoxOptions {
  const zh = locale.toLowerCase().startsWith('zh')
  return {
    type: 'question',
    message: zh ? '安装 CUA Driver？' : 'Install CUA Driver?',
    detail: zh
      ? `Gludens 将从 GitHub 下载并校验官方安装脚本，为当前用户安装 CUA Driver ${DRIVER_VERSION}。它用于在后台操作你选择的应用窗口。`
      : `Gludens will download and verify the official installer scripts from GitHub, then install CUA Driver ${DRIVER_VERSION} for this user. It enables background input in the application window you select.`,
    buttons: zh ? ['安装', '取消'] : ['Install', 'Cancel'],
    defaultId: 1, cancelId: 1, noLink: true,
  }
}

// The setup wizard owns the fixed URLs, hashes, version, and installer flags.
// Wait for the child before the wizard removes its private temporary directory.
async function install(platform: 'win32' | 'darwin') {
  await installDriver(platform, fetch, (file, args, options) => new Promise((resolve, reject) => {
    const child = spawn(file, platform === 'win32' ? ['-NonInteractive', ...args] : args, {
      ...options, windowsHide: true, stdio: 'ignore', timeout: 180_000, killSignal: 'SIGKILL',
    })
    child.once('error', reject)
    child.once('close', status => resolve({ status }))
  }))
}

export function createDriverInstaller(check: () => Promise<boolean>, run = install) {
  let pending: Promise<Result> | undefined
  async function request(platform: NodeJS.Platform, confirm: () => Promise<boolean>): Promise<Result> {
    if (platform !== 'darwin' && platform !== 'win32') return 'failed'
    if (await check()) return 'installed'
    if (platform === 'darwin' && Number.parseInt(process.getSystemVersion(), 10) < 14) return 'failed'
    if (!await confirm()) return 'cancelled'
    await run(platform)
    return await check() ? 'installed' : 'failed'
  }
  return (platform: NodeJS.Platform, confirm: () => Promise<boolean>) =>
    pending ??= request(platform, confirm).catch((): Result => 'failed').finally(() => { pending = undefined })
}

// Edge's internal page must open in Edge even when another browser is the default.
export async function openEdgeExtensions(): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const { ProgramFiles, LOCALAPPDATA } = process.env
  for (const base of [process.env['ProgramFiles(x86)'], ProgramFiles, LOCALAPPDATA]) {
    if (!base || !win32.isAbsolute(base)) continue
    const path = win32.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    if (!existsSync(path)) continue
    return new Promise(resolve => {
      const child = spawn(path, ['edge://extensions/'], { stdio: 'ignore', detached: true })
      child.once('error', () => resolve(false))
      child.once('spawn', () => { child.unref(); resolve(true) })
    })
  }
  return false
}
