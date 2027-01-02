import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import type { LiteAppWindow } from '@ludens/protocol/app-rpc'
import { openCuaWindow, type WindowInput } from './cua-window.js'
import { playCuaGestures } from './cua-gestures.js'
import { EdgeTab, type EdgePairing } from './edge-tab.js'
import type { BrowserInputStep, BrowserHostCaptureResult, ViewportFrameFormat, ViewportState } from '@ludens/protocol/viewport'
import type {
  BrowserSessionBackend, BrowserSessionDispatchMouseInput, BrowserSessionFrame,
} from './browser-host.js'

interface Command {
  file: string
  args: string[]
}

type WindowScope = 'browser' | 'app' | 'all'

export function windowHelper(directory: string): Command | undefined {
  if (process.platform === 'darwin') return { file: join(directory, 'LiteWindow'), args: [] }
  if (process.platform === 'win32') return {
    file: join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', join(directory, 'LiteWindow.ps1')],
  }
}

// Never accept a path, process ID or native window handle from a task.
export class AppWindowRegistry {
  private windows = new Map<string, LiteAppWindow>()
  private listings = new Map<WindowScope, Promise<LiteAppWindow[]>>()
  private nativeListing?: Promise<LiteAppWindow[]>
  private busy = false
  private approved?: { token: string; expires: number; unity: boolean }

  constructor(
    private command: Command | undefined, private toPng: (jpeg: Buffer) => Buffer,
    private connect: typeof openCuaWindow = openCuaWindow,
    private edge?: EdgePairing,
  ) {}

  list(scope: WindowScope = 'all'): Promise<LiteAppWindow[]> {
    const pending = this.listings.get(scope)
    if (pending) return pending
    const listing = this.refresh(scope).finally(() => this.listings.delete(scope))
    this.listings.set(scope, listing)
    return listing
  }

  private async readWindows(): Promise<unknown[]> {
    if (!this.command) throw new Error('电脑应用仅支持 macOS 和 Windows。')
    const { file, args } = this.command
    // Retry an interrupted response once. Only a complete array (including [])
    // can replace the current window tokens. Never log private window titles.
    for (let attempt = 0; attempt < 2; attempt++) {
      const { stdout } = await promisify(execFile)(file, [...args, 'list', String(process.pid)], {
        timeout: 8_000, maxBuffer: 2_000_000, windowsHide: true,
      }).catch(error => {
        if (error.code === 'ENOENT') throw new Error('未安装窗口采集程序，请检查开发工具并重新构建桌面端。')
        if (error.killed) throw new Error('读取应用窗口超时，请点击「刷新窗口」重试。')
        throw new Error(error.stderr?.trim() || '窗口采集程序异常退出，请点击「刷新窗口」重试。')
      })
      if (!stdout.trim()) continue
      try {
        const rows: unknown = JSON.parse(stdout)
        if (Array.isArray(rows)) return rows
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
    }
    throw new Error('未收到完整的应用窗口列表，请点击「刷新窗口」重试。')
  }

  private async refresh(scope: WindowScope): Promise<LiteAppWindow[]> {
    // Share the OS snapshot across mode switches, but never query Edge for app-only lists.
    const native = this.nativeListing ??= this.refreshNative().finally(() => { this.nativeListing = undefined })
    if (scope === 'app') return (await native).filter(item => !item.kind)
    const [rows, tabs] = await Promise.all([
      native.catch(error => error instanceof Error ? error : new Error(String(error))),
      this.edge?.list() ?? [],
    ])
    if (rows instanceof Error) {
      if (!tabs.length) throw rows
      return tabs
    }
    return [...tabs, ...(scope === 'all' ? rows : rows.filter(item => item.kind))]
  }

  private async refreshNative(): Promise<LiteAppWindow[]> {
    const rows = await this.readWindows()
    const next = new Map<string, LiteAppWindow>()
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      const item = row as Record<string, unknown>
      if (typeof item.id !== 'string' || !/^[1-9]\d*:[1-9]\d*$/.test(item.id) ||
          item.id.startsWith(process.pid + ':') || typeof item.name !== 'string') continue
      const name = item.name.replace(/[\p{Cc}]/gu, ' ').trim().slice(0, 256)
      const kind = item.kind === 'edge-window' || item.kind === 'browser-window' ? item.kind : undefined
      if (name) next.set(item.id, { id: this.windows.get(item.id)?.id ?? randomUUID(), name, ...(kind && { kind }) })
    }
    this.windows = next
    return Array.from(next.values())
  }

  async prepare(token: string, confirm: (name: string, unity: boolean) => Promise<boolean>): Promise<LiteAppWindow | null> {
    const entry = Array.from(this.windows).find(([, item]) => item.id === token)
    if (!entry || !this.command || this.busy) throw new Error('窗口不可用，请刷新窗口列表。')
    this.approved = undefined
    const [nativeId, item] = entry
    const { file, args } = this.command
    const { stdout } = await promisify(execFile)(file, [...args, 'inspect', nativeId], {
      timeout: 8000, windowsHide: true, maxBuffer: 1024,
    }).catch(() => { throw new Error('无法检查窗口，请刷新窗口列表。') })
    const result = stdout.trim()
    const unity = result === 'unity'
    if (!unity && result !== 'true' && result !== 'false') throw new Error('无法判断窗口状态，请重试。')
    if (result !== 'false' && !await confirm(item.name, unity)) return null
    if (this.busy || this.windows.get(nativeId)?.id !== token) throw new Error('窗口选择已过期，请重新选择。')
    if (result === 'false') return item
    // A previously listed or saved task ID must never consume this confirmation.
    const approved = { ...item, id: randomUUID() }
    this.windows.set(nativeId, approved)
    this.approved = { token: approved.id, unity, expires: Date.now() + 60_000 }
    return approved
  }

  async open(token: string, sessionId: string, hostId: string): Promise<BrowserSessionBackend> {
    if (this.busy) throw new Error('已有电脑应用任务正在运行。')
    const tab = this.edge?.claim(token)
    if (tab) {
      this.busy = true
      return new AppWindowBackend(sessionId, hostId, tab.item.name, tab, this.toPng,
        () => { this.busy = false }).ready(token, async () => tab)
    }
    const entry = Array.from(this.windows).find(([, value]) => value.id === token)
    if (!entry || !this.command) throw new Error('窗口选择已过期，请刷新并重新选择。')
    const approval = this.approved
    this.approved = undefined
    const front = approval?.token === token
    if (front && approval.expires < Date.now()) throw new Error('窗口前置确认已过期，请重新开始。')
    this.busy = true
    try {
      const unity = front && approval.unity
      const child = spawn(this.command.file, [...this.command.args, unity ? 'unity' : 'run', entry[0]], { windowsHide: true })
      child.once('close', () => { this.busy = false })
      return new AppWindowBackend(sessionId, hostId, entry[1].name, child, this.toPng).ready(entry[0], this.connect, front, unity)
    } catch (error) {
      this.busy = false
      throw error
    }
  }
}

class AppWindowBackend implements BrowserSessionBackend {
  private frame?: BrowserSessionFrame
  private failure?: Error
  private frames = new Set<(frame: BrowserSessionFrame) => void>()
  private states = new Set<(state: ViewportState) => void>()
  private samples = new Set<(timestamp: number, data: Buffer) => void>()
  private readonly lifetime = new AbortController()
  private available = new AbortController()
  private input?: WindowInput
  private unity = false
  private operating = false
  private exited: Promise<void>
  private nextFrame = Promise.withResolvers<void>()

  constructor(
    readonly sessionId: string, private hostId: string, private title: string,
    private child: ChildProcessWithoutNullStreams | EdgeTab, private toPng: (jpeg: Buffer) => Buffer,
    private release?: () => void,
  ) {
    if (child instanceof EdgeTab) {
      this.exited = Promise.resolve()
      child.start(frame => this.receive(frame), error => this.fail(error))
      return
    }
    let detail = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { detail = (detail + chunk).slice(-2048) })
    this.exited = new Promise(resolve => child.once('close', () => {
      this.fail(new Error(detail.trim() || '应用窗口采集已结束。'))
      resolve()
    }))
    child.on('error', error => this.fail(error))
    child.stdin.on('error', error => this.fail(error))
    const lines = createInterface({ input: child.stdout })
    lines.on('error', error => this.fail(error))
    lines.on('line', line => {
      try { this.receive(JSON.parse(line)) }
      catch (error) { this.fail(error instanceof Error ? error : new Error(String(error))) }
    })
  }

  private receive(message: { type: string; width?: number; height?: number; dataBase64?: string; message?: string; timestampMs?: number }) {
    if (this.failure) return
    try {
      if (message.type === 'frame') {
        const { width, height, dataBase64 } = message
        if (!width || !height || ![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 16384) ||
            typeof dataBase64 !== 'string' || !dataBase64) throw new Error('无效的窗口画面。')
        if (this.frame && (this.frame.width !== width || this.frame.height !== height)) {
          throw new Error('应用窗口尺寸已改变。')
        }
        this.frame = { format: 'jpeg', dataBase64, width, height, seq: (this.frame?.seq ?? 0) + 1,
          pointerLocked: false, timestampMs: Date.now() }
        this.nextFrame.resolve()
        for (const listener of this.frames) listener(this.frame)
        if (this.available.signal.aborted) {
          this.available = new AbortController()
          for (const listener of this.states) listener(this.state())
        }
      } else if (message.type === 'paused' && !this.available.signal.aborted) {
        this.available.abort(new Error(message.message || '等待应用窗口恢复。'))
        for (const listener of this.states) listener(this.state())
      } else if (message.type === 'audio') {
        if (!this.samples.size || !Number.isFinite(message.timestampMs) || !message.dataBase64) return
        const data = Buffer.from(message.dataBase64, 'base64')
        for (const listener of this.samples) listener(message.timestampMs!, data)
      } else if (message.type === 'error') {
        this.fail(new Error(message.message))
      }
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)))
    }
  }

  async ready(nativeId: string, connect: typeof openCuaWindow, front = false, unity = false) {
    const timer = setTimeout(() => this.fail(new Error('等待应用画面超时。')), 15_000)
    try {
      await this.nextFrame.promise
      if (this.failure) throw this.failure
      const { width, height } = this.frame!
      this.unity = unity
      this.input = await connect(nativeId, { width, height }, this.lifetime.signal, error => this.fail(error),
        undefined, unity ? () => this.receive({ type: 'paused', message: '请切回游戏窗口以继续。' }) : undefined)
      if (front) {
        if (!this.input.bringToFront) throw new Error('当前驱动无法前置窗口。')
        await this.input.bringToFront(this.lifetime.signal)
        // The initial Unity frame may be occluded or stale. Wait for a focused frame.
        if (unity && !this.failure) {
          this.nextFrame = Promise.withResolvers<void>()
          await this.nextFrame.promise
        }
      }
      if (this.failure) throw this.failure
      return this
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)))
      await this.close()
      throw error
    } finally { clearTimeout(timer) }
  }

  private fail(error: Error) {
    if (this.failure) return
    this.failure = error
    this.nextFrame.reject(error)
    this.lifetime.abort(error)
    void this.input?.close().catch(() => {})
    const child = this.child
    if (child instanceof EdgeTab) {
      void child.close()
      this.release?.()
    } else if (child.exitCode === null && !child.signalCode) {
      child.stdin.end()
      const timer = setTimeout(() => child.kill(), 1500)
      void this.exited.then(() => clearTimeout(timer))
    }
    for (const listener of this.states) listener(this.state())
  }

  private state(): ViewportState {
    const paused = !this.failure && this.available.signal.aborted
    return {
      stageKind: 'computer', driver: 'app', available: true, connected: !this.failure, paused,
      reason: paused ? this.available.signal.reason.message : this.failure?.message,
      sessionId: this.sessionId, nativeHostId: this.hostId, machineId: null, browserPreset: 'custom',
      width: this.frame?.width ?? 0, height: this.frame?.height ?? 0, pointerLocked: false,
      controlMode: this.failure ? 'offline' : 'auto',
      capabilities: { navigate: false, keyboard: true, mouse: true, pointerLock: false, resize: false, nativeEmbed: true },
    }
  }

  async describe() { return this.state() }

  async capture(options?: { format?: ViewportFrameFormat }): Promise<BrowserHostCaptureResult> {
    if (this.failure) throw this.failure
    const frame = this.frame!
    const png = options?.format === 'png'
    return {
      ...frame, title: this.title, url: 'ludens-app-window://local/' + this.sessionId,
      format: png ? 'png' : 'jpeg', mediaType: png ? 'image/png' : 'image/jpeg',
      dataBase64: png ? this.toPng(Buffer.from(frame.dataBase64, 'base64')).toString('base64') : frame.dataBase64,
    }
  }

  private async operate<T>(run: (input: WindowInput) => Promise<T>) {
    if (this.failure) throw this.failure
    this.available.signal.throwIfAborted()
    if (this.operating) throw new Error('CUA 正在执行上一个动作。')
    this.operating = true
    try { return await run(this.input!) }
    finally { this.operating = false }
  }

  play(steps: BrowserInputStep[], signal: AbortSignal, pointer: (event: BrowserSessionDispatchMouseInput) => void,
    onKeyTap: () => void) {
    const cancel = AbortSignal.any([signal, this.lifetime.signal, this.available.signal])
    return this.operate(input => playCuaGestures(steps, cancel, async (name, args, onDispatch) => {
      const release = args.hold === 'up'
      try {
        await input.send(name, args, release ? this.lifetime.signal : cancel, onDispatch)
      } catch (error) {
        // A failed mouse-up must end the CUA lease so the next action cannot inherit a hold.
        if (release) this.fail(error instanceof Error ? error : new Error(String(error)))
        throw error
      }
    }, pointer, onKeyTap, this.unity))
  }

  async insertText(text: string, onDispatch: () => void) {
    if (text.length > 128 || /[\p{Cc}]/u.test(text)) throw new Error('请输入简短的普通文本。')
    await this.operate(input => input.send('type_text', { text, literal: true },
      AbortSignal.any([this.lifetime.signal, this.available.signal]), onDispatch))
  }
  // Only the bounded game gestures above may reach a desktop app.
  async dispatchKeyEvent(): Promise<never> { throw new Error('请使用完整的 CUA 后台动作。') }
  dispatchMouseEvent = this.dispatchKeyEvent

  async startAudio(listener: (timestamp: number, data: Buffer) => void) {
    this.samples.add(listener)
    return { sampleRate: 48000, stop: () => { this.samples.delete(listener) } }
  }
  onFrame(listener: (frame: BrowserSessionFrame) => void) {
    this.frames.add(listener)
    // ScreenCaptureKit may send only one frame until something changes.
    if (this.frame) listener(this.frame)
    return () => this.frames.delete(listener)
  }
  onState(listener: (state: ViewportState) => void) {
    this.states.add(listener)
    return () => this.states.delete(listener)
  }
  async setStreaming() {}
  async close() {
    this.fail(new Error('窗口会话已关闭。'))
    await Promise.all([this.exited, this.input?.close().catch(() => {})])
  }

  async navigate(): Promise<never> { throw new Error('电脑应用不支持浏览器操作。') }
  loadStartPage = this.navigate
  back = this.navigate
  forward = this.navigate
  reload = this.navigate
  resize = this.navigate
}
