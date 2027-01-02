import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createCuaProvider } from '@ludens/baseware/drivers/cua/provider.ts'
import type { Controller } from '@ludens/baseware/contracts'

export interface WindowInput {
  bringToFront?(signal: AbortSignal): Promise<void>
  send(tool: string, args: Record<string, unknown>, signal: AbortSignal, onDispatch?: () => void): Promise<void>
  close(): Promise<void>
}

type Size = { width: number; height: number }
type Provider = Awaited<ReturnType<typeof createCuaProvider>>

function executable() {
  const name = process.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver'
  const local = join(homedir(), '.local', 'bin', name)
  if (existsSync(local)) return local
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const installed = join(process.env.LOCALAPPDATA, 'Programs', 'Cua', 'cua-driver', 'bin', name)
    if (existsSync(installed)) return installed
  }
  return name
}

export function hasCuaDriver(): Promise<boolean> {
  return new Promise(resolve => {
    execFile(executable(), ['--version'], { windowsHide: true, timeout: 3000, maxBuffer: 16_384 },
      (error, stdout) => resolve(!error && !!stdout.trim()))
  })
}

// Keep Lite's narrow game controls. Never expose general MCP tools or a desktop target.
export async function openCuaWindow(nativeId: string, size: Size, signal: AbortSignal,
  disconnected: (error: Error) => void, connect = createCuaProvider,
  onFocusLost?: () => void): Promise<WindowInput> {
  const [pid, window_id] = nativeId.split(':').map(Number)
  if (![pid, window_id].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('无效的应用窗口。')
  const target = { pid, window_id }
  const epoch = 'lite-' + nativeId
  let provider: Provider
  try {
    provider = await connect({ command: executable(), args: ['mcp', '--legacy-mcp'], clock: { id: epoch, now: Date.now } })
  } catch (error) {
    throw new Error('无法启动 CUA，请检查 cua-driver 的安装及权限。' + String(error))
  }
  provider.onDisconnect(disconnected)
  const tools = new Map<string, Controller>(provider.capabilities.controllers.map(c => [c.tool.name, c]))
  const reader = tools.get('get_window_state')
  let closing: Promise<void> | undefined
  function close() {
    return closing ??= (async () => {
      try {
        // All controllers of this private provider share one lease and MCP session.
        await reader?.release?.(epoch)
      } finally {
        await provider.close()
      }
    })()
  }

  async function call(name: string, args: Record<string, unknown>, cancel: AbortSignal, onDispatch?: () => void) {
    const tool = tools.get(name)
    if (!tool) throw new Error('请更新 CUA Driver，缺少 ' + name)
    cancel.throwIfAborted()
    onDispatch?.()
    const result = await tool.execute(name === 'active_context' ? {} : { ...args, ...target }, {
      epoch, signal: AbortSignal.any([cancel, AbortSignal.timeout(15_000)]),
    })
    if (result.status !== 'completed' || result.result.isError) {
      throw new Error(result.stderr.slice(0, 400) || 'CUA 拒绝了窗口操作。')
    }
    return result.result.structuredContent
  }

  async function capture(cancel: AbortSignal) {
    const state = await call('get_window_state', {
      include_accessibility_tree: false, include_screenshot: true, max_image_dimension: Math.max(size.width, size.height),
    }, cancel)
    if (!state || state.pid !== pid || state.window_id !== window_id || state.screenshot_frame_valid !== true ||
        !Number.isInteger(state.screenshot_width) || !Number.isInteger(state.screenshot_height) ||
        typeof state.capture_id !== 'string' || !state.capture_id) throw new Error('CUA 无法确认所选窗口的画面，请重新选择。')
    const width = Number(state.screenshot_width), height = Number(state.screenshot_height)
    if (width <= 0 || height <= 0 || Math.abs(width * size.height / height - size.width) > Math.max(3, size.width * 0.02)) {
      throw new Error('CUA 截图和录制窗口比例不一致，已停止操作。')
    }
    return { capture_id: state.capture_id, coordinate_space: size }
  }

  try {
    signal.throwIfAborted()
    await reader?.acquire?.(epoch)
    await capture(signal)
    signal.throwIfAborted()
  } catch (error) {
    await close().catch(() => {})
    throw error
  }

  return {
    async bringToFront(cancel) {
      const result = await call('bring_to_front', {}, cancel)
      if (result?.activated !== true || result.pid !== pid || result.front_window_id !== window_id) {
        throw new Error('CUA 无法前置所选窗口，请检查窗口状态。')
      }
    },
    async send(tool, args, cancel, onDispatch) {
      if (closing) throw new Error('CUA 会话已关闭。')
      if (!['click', 'hover', 'drag', 'scroll', 'press_key', 'type_text'].includes(tool)) {
        throw new Error('不支持该应用操作。')
      }
      const properties = tools.get(tool)?.tool.inputSchema.properties as Record<string, { enum?: string[] }> | undefined
      const mode = onFocusLost ? 'foreground' : 'background'
      if (!properties?.delivery_mode?.enum?.includes(mode)) {
        throw new Error(onFocusLost ? 'CUA 不支持此前台操作。' : 'CUA 不支持此后台操作。')
      }
      // Pixel input consumes one fresh exact-window capture, including an entire drag path.
      const frame = tool === 'press_key' || tool === 'type_text' ? {} : await capture(cancel)
      // Capture can take hundreds of milliseconds. Recheck focus immediately before dispatch.
      if (onFocusLost) {
        const active = await call('active_context', {}, cancel)
        if (active?.screen_locked !== false || active.frontmost_pid !== pid || active.frontmost_window_id !== window_id) {
          onFocusLost()
          throw new Error('游戏窗口已失去焦点。')
        }
      }
      await call(tool, { ...args, ...frame, delivery_mode: mode }, cancel, onDispatch)
    },
    close,
  }
}
