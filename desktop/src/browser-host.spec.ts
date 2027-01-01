import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createConnection, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BUILTIN_BROWSER_START_URL,
  viewportFormatMimeType,
  type BrowserHostCaptureResult,
  type BrowserHostEvent,
  type BrowserHostPingResult,
  type BrowserHostRequest,
  type BrowserHostWireMessage,
  type DesktopViewportAttachInput,
  type ViewportFrameFormat,
  type ViewportState,
} from '@ludens/protocol/viewport'
import type { BrowserHostRuntimeInfo } from '@ludens/protocol/browser-host-paths'
import {
  BrowserHost,
  isAllowedBrowserNavigationUrl,
  normalizeViewportBounds,
  validateBrowserNavigationUrl,
  type BrowserPlayResult,
  type BrowserReleaseAllResult,
  type BrowserSessionBackend,
  type BrowserSessionCreateParams,
  type BrowserSessionDispatchKeyInput,
  type BrowserSessionDispatchMouseInput,
  type BrowserSessionFrame,
  type BrowserSessionRelativeMouseInput,
} from './browser-host.js'
import { buildBrowserStartPageHtml } from './browser-start-page.js'
import { AppWindowRegistry } from './app-window.js'
import type { DesktopViewportFramePayload } from './rpc-channels.js'

class FakeSessionBackend implements BrowserSessionBackend {
  readonly sessionId: string
  readonly hostId: string
  readonly partition: string
  width: number
  height: number
  history: string[] = []
  historyIndex = -1
  title = 'Gludens WebGL Arena'
  pointerLocked = false
  hideCursor = false
  cursorChecks = 0
  streaming = false
  closed = false

  readonly keyEvents: BrowserSessionDispatchKeyInput[] = []
  readonly mouseEvents: BrowserSessionDispatchMouseInput[] = []
  readonly relativeMouseEvents: BrowserSessionRelativeMouseInput[] = []
  readonly typedTexts: string[] = []
  readonly attachCalls: Array<{ owner: unknown; input: DesktopViewportAttachInput }> = []
  readonly updateBoundsCalls: Array<{ owner: unknown; input: DesktopViewportAttachInput }> = []
  readonly detachCalls: unknown[] = []

  private readonly frameListeners = new Set<(frame: BrowserSessionFrame) => void>()
  private readonly stateListeners = new Set<(state: ViewportState) => void>()
  private seq = 0

  constructor(params: BrowserSessionCreateParams) {
    this.sessionId = params.sessionId
    this.hostId = params.hostId
    this.partition = params.partition
    this.width = params.width
    this.height = params.height
  }

  private buildState(): ViewportState {
    const url = this.history[this.historyIndex] ?? BUILTIN_BROWSER_START_URL
    return {
      stageKind: 'browser',
      available: !this.closed,
      connected: !this.closed,
      machineId: 'builtin-browser',
      driver: 'browser',
      sessionId: this.sessionId,
      nativeHostId: this.hostId,
      width: this.width,
      height: this.height,
      pointerLocked: this.pointerLocked,
      controlMode: 'manual',
      navigation: {
        url,
        title: this.title,
        loading: false,
        canGoBack: this.historyIndex > 0,
        canGoForward: this.historyIndex >= 0 && this.historyIndex < this.history.length - 1,
      },
      capabilities: {
        navigate: true,
        keyboard: true,
        mouse: true,
        pointerLock: true,
        resize: true,
        nativeEmbed: true,
      },
    }
  }

  pushFrame(dataBase64 = 'ZmFrZS1qcGVn', format: ViewportFrameFormat = 'jpeg'): BrowserSessionFrame {
    const frame: BrowserSessionFrame = {
      format,
      dataBase64,
      width: this.width,
      height: this.height,
      timestampMs: Date.now(),
      seq: ++this.seq,
      pointerLocked: this.pointerLocked,
    }
    for (const listener of this.frameListeners) listener(frame)
    return frame
  }

  private emitState(): ViewportState {
    const state = this.buildState()
    for (const listener of this.stateListeners) listener(state)
    return state
  }

  async loadStartPage(_dataUrl: string, logicalUrl: string): Promise<ViewportState> {
    this.history = this.history.slice(0, this.historyIndex + 1)
    this.history.push(logicalUrl)
    this.historyIndex = this.history.length - 1
    this.title = 'Gludens WebGL Arena'
    return this.emitState()
  }

  async navigate(url: string): Promise<ViewportState> {
    this.history = this.history.slice(0, this.historyIndex + 1)
    this.history.push(url)
    this.historyIndex = this.history.length - 1
    this.title = `Page: ${url}`
    return this.emitState()
  }

  async back(): Promise<ViewportState> {
    if (this.historyIndex > 0) this.historyIndex -= 1
    return this.emitState()
  }

  async forward(): Promise<ViewportState> {
    if (this.historyIndex < this.history.length - 1) this.historyIndex += 1
    return this.emitState()
  }

  async reload(): Promise<ViewportState> {
    return this.emitState()
  }

  async resize(width: number, height: number): Promise<ViewportState> {
    this.width = width
    this.height = height
    return this.emitState()
  }

  async describe(): Promise<ViewportState> {
    return this.buildState()
  }

  async capture(options?: { format?: ViewportFrameFormat; quality?: number }): Promise<BrowserHostCaptureResult> {
    const format = options?.format ?? 'jpeg'
    const state = this.buildState()
    return {
      format,
      mediaType: viewportFormatMimeType(format),
      dataBase64: 'Y2FwdHVyZWQtZnJhbWU=',
      width: this.width,
      height: this.height,
      seq: ++this.seq,
      timestampMs: Date.now(),
      pointerLocked: this.pointerLocked,
      url: state.navigation?.url ?? BUILTIN_BROWSER_START_URL,
      title: state.navigation?.title ?? '',
    }
  }

  async dispatchKeyEvent(input: BrowserSessionDispatchKeyInput): Promise<void> {
    this.keyEvents.push(input)
  }

  async dispatchMouseEvent(input: BrowserSessionDispatchMouseInput): Promise<void> {
    this.mouseEvents.push(input)
  }

  async cursorHidden(): Promise<boolean> {
    this.cursorChecks++
    return this.hideCursor
  }

  setPointerLock(locked: boolean) {
    this.pointerLocked = locked
    this.emitState()
  }

  async dispatchRelativeMouseMove(input: BrowserSessionRelativeMouseInput): Promise<void> {
    this.relativeMouseEvents.push(input)
  }

  async insertText(text: string, onDispatch: () => void): Promise<void> {
    onDispatch()
    this.typedTexts.push(text)
  }

  async setStreaming(active: boolean): Promise<void> {
    this.streaming = active
  }

  onFrame(listener: (frame: BrowserSessionFrame) => void): () => void {
    this.frameListeners.add(listener)
    return () => this.frameListeners.delete(listener)
  }

  onState(listener: (state: ViewportState) => void): () => void {
    this.stateListeners.add(listener)
    return () => this.stateListeners.delete(listener)
  }

  async attachToOwner(owner: unknown, input: DesktopViewportAttachInput): Promise<void> {
    this.attachCalls.push({ owner, input })
    if (input.bounds.width > 0 && input.bounds.height > 0) {
      const changed = input.bounds.width !== this.width || input.bounds.height !== this.height
      this.width = input.bounds.width
      this.height = input.bounds.height
      if (changed) this.emitState()
    }
  }

  async updateOwnerBounds(owner: unknown, input: DesktopViewportAttachInput): Promise<void> {
    this.updateBoundsCalls.push({ owner, input })
    if (input.bounds.width > 0 && input.bounds.height > 0) {
      const changed = input.bounds.width !== this.width || input.bounds.height !== this.height
      this.width = input.bounds.width
      this.height = input.bounds.height
      if (changed) this.emitState()
    }
  }

  async detachFromOwner(owner: unknown): Promise<void> {
    this.detachCalls.push(owner)
  }

  async close(): Promise<void> {
    this.closed = true
    this.frameListeners.clear()
    this.stateListeners.clear()
  }
}

class TestUdsClient {
  private readonly socket: Socket
  private readonly pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  readonly events: BrowserHostEvent[] = []
  private readonly eventWaiters: Array<(ev: BrowserHostEvent) => void> = []
  private seq = 0

  private constructor(socket: Socket) {
    this.socket = socket
    const decoder = new StringDecoder('utf8')
    let buffer = ''
    socket.on('data', chunk => {
      buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk)
      let idx = buffer.indexOf('\n')
      while (idx !== -1) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (line) this.handleMessage(JSON.parse(line) as BrowserHostWireMessage)
        idx = buffer.indexOf('\n')
      }
    })
  }

  static async connect(socketPath: string): Promise<TestUdsClient> {
    const socket = createConnection({ path: socketPath })
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve())
      socket.once('error', reject)
    })
    return new TestUdsClient(socket)
  }

  private handleMessage(msg: BrowserHostWireMessage): void {
    if ('event' in msg) {
      this.events.push(msg.event)
      const waiter = this.eventWaiters.shift()
      if (waiter) waiter(msg.event)
      return
    }
    const entry = this.pending.get(msg.id)
    if (!entry) return
    this.pending.delete(msg.id)
    if (msg.ok) entry.resolve(msg.value)
    else entry.reject(new Error(msg.error))
  }

  call<T = unknown>(request: BrowserHostRequest, explicitId?: string): Promise<T> {
    const id = explicitId ?? `req-${++this.seq}`
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: v => resolve(v as T), reject })
      this.socket.write(`${JSON.stringify({ id, request })}\n`)
    })
  }

  waitForEvent(predicate: (ev: BrowserHostEvent) => boolean, timeoutMs = 1_500): Promise<BrowserHostEvent> {
    const existing = this.events.find(predicate)
    if (existing) return Promise.resolve(existing)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for BrowserHostEvent')), timeoutMs)
      const check = (ev: BrowserHostEvent) => {
        if (predicate(ev)) {
          clearTimeout(timer)
          resolve(ev)
        } else {
          this.eventWaiters.push(check)
        }
      }
      this.eventWaiters.push(check)
    })
  }

  close(): Promise<void> {
    return new Promise(resolve => {
      if (this.socket.destroyed) return resolve()
      this.socket.once('close', () => resolve())
      this.socket.destroy()
    })
  }
}

const tempDirs: string[] = []
const hosts: BrowserHost[] = []

async function createTempHost(windows?: AppWindowRegistry) {
  const dir = await mkdtemp(join(tmpdir(), 'ludens-bh-'))
  tempDirs.push(dir)
  const backends = new Map<string, FakeSessionBackend>()
  const host = new BrowserHost({
    home: dir,
    hostId: 'test-host-001',
    appSessionFactory: windows?.open.bind(windows),
    sessionFactory: params => {
      const backend = new FakeSessionBackend(params)
      backends.set(params.sessionId, backend)
      return backend
    },
  })
  hosts.push(host)
  const info = await host.start()
  return { dir, host, info, backends }
}

afterEach(async () => {
  while (hosts.length > 0) {
    await hosts.pop()!.close().catch(() => {})
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {})
  }
})

describe('Lite application sessions', () => {
  const script = `
    const send = data => console.log(JSON.stringify(data))
    if (process.argv[1] === 'list') {
      send([{ id: '43210:44', name: 'Game' }, { id: 'invalid', name: 'Bad' },
        { id: process.argv[2] + ':13', name: 'Self' }])
    } else if (process.argv[2] === '43210:44') {
      send({ type: 'frame', width: 960, height: 640, dataBase64: 'YWJj' })
      setInterval(() => send({ type: 'audio', timestampMs: Date.now(), dataBase64: 'AAAAAA==' }), 50)
      process.stdin.resume().on('end', () => process.exit(0))
    }
  `
  const registry = () => new AppWindowRegistry({ file: process.execPath, args: ['-e', script] }, () => Buffer.from('png'),
    async (nativeId, size, _, disconnect) => {
      expect(nativeId).toBe('43210:44')
      expect(size).toEqual({ width: 960, height: 640 })
      return {
        async send(tool, args, signal, dispatch) {
          signal.throwIfAborted()
          dispatch?.()
          if (tool === 'press_key' && args.key === 'q') disconnect(new Error('window closed'))
        },
        async close() {},
      }
    })

  it('keeps native IDs private, reuses the selected window and routes capture, input and audio', async () => {
    const windows = registry()
    const choices = await windows.list()
    expect(choices).toEqual([{ id: expect.stringMatching(/^[a-f0-9-]{36}$/), name: 'Game' }])
    expect(await windows.list()).toEqual(choices)
    const { info, backends } = await createTempHost(windows)
    const owner = await TestUdsClient.connect(info.socketPath)
    const client = await TestUdsClient.connect(info.socketPath)
    const sessionId = 'app-test'
    const open = { kind: 'session.openApp', sessionId, windowToken: choices[0].id } as const
    await expect(owner.call({ ...open, windowToken: '43210:44' })).rejects.toThrow('过期')
    const state = await owner.call(open)
    expect(state).toMatchObject({ driver: 'app', connected: true, width: 960, height: 640, browserPreset: 'custom' })
    await expect(owner.call(open)).rejects.toThrow('已经启动')
    await expect(owner.call({ ...open, sessionId: 'another' })).rejects.toThrow('正在运行')
    expect(await client.call({ kind: 'session.ensure', sessionId, width: 1280, height: 720 })).toEqual(state)
    expect(backends.size).toBe(0)
    await expect(client.call({ kind: 'session.action', sessionId, action: { kind: 'reload' } })).rejects.toThrow()
    expect(await client.call({ kind: 'session.capture', sessionId, format: 'png' }))
      .toMatchObject({ format: 'png', dataBase64: 'cG5n' })
    expect(await client.call({ kind: 'session.subscribe', sessionId, includeAudio: true, includePointer: true }))
      .toMatchObject({ audio: true, sampleRate: 48000 })
    await client.waitForEvent(event => event.event === 'frame')
    await client.call({ kind: 'session.play', sessionId, steps: [{ atMs: 0, keys: ['w'], durationMs: 10 }] })
    await client.call({ kind: 'session.type', sessionId, text: 'private' })
    await expect(client.call({ kind: 'session.type', sessionId, text: '\n' })).rejects.toThrow('普通文本')
    expect(client.events.filter(e => e.event === 'activity')).toEqual(['pulse', 'start', 'end'].map(phase =>
      ({ event: 'activity', phase, sessionId, timestampMs: expect.any(Number) })))
    await client.waitForEvent(event => event.event === 'audio')
    await expect(client.call({ kind: 'session.input', sessionId, input: { type: 'mouseMove', x: 10, y: 20 } })).rejects.toThrow('CUA')
    await client.call({ kind: 'session.play', sessionId, steps: [{ atMs: 0, x: 10, y: 20, mouseButton: 'left' }] })
    await client.waitForEvent(event => event.event === 'pointer')
    await owner.close()
    await vi.waitFor(async () => {
      await expect(client.call({ kind: 'session.describe', sessionId })).rejects.toThrow('Unknown')
    })
    await client.close()
  })

  it('rejects pending input and further captures when the target disappears', async () => {
    const windows = registry()
    const [{ id }] = await windows.list()
    const backend = await windows.open(id, 's', 'h')
    const result = await backend.play!([{ atMs: 0, keys: ['q'] }], new AbortController().signal, () => {}, () => {})
    expect(result.cancelled).toBe(true)
    expect(await backend.describe()).toMatchObject({ connected: false, reason: 'window closed' })
    await expect(backend.capture()).rejects.toThrow('window closed')
    await backend.close()
    await (await windows.open(id, 'next', 'h')).close()
  })
})

describe('browser-start-page', () => {
  it('generates a self-contained zero-network 3D WebGL Arena HTML document', () => {
    const html = buildBrowserStartPageHtml()
    expect(html).toContain('<!doctype html>')
    expect(html).toContain('<title>Gludens WebGL Arena</title>')
    expect(html).toContain('<canvas id="arena"')
    expect(html).toContain('requestPointerLock')
    expect(html).toContain('hud-fps')
    expect(html).toContain('hud-score')
    expect(html).toContain('keys-hud')
    // Zero external network dependencies
    expect(html).not.toMatch(/https?:\/\//i)
  })
})

describe('URL security & bounds normalization', () => {
  it('allows BUILTIN_BROWSER_START_URL, http(s), and about:blank', () => {
    const start = validateBrowserNavigationUrl(BUILTIN_BROWSER_START_URL)
    expect(start.kind).toBe('start')
    expect(start.logicalUrl).toBe(BUILTIN_BROWSER_START_URL)
    expect(start.targetUrl.startsWith('data:text/html;charset=utf-8,')).toBe(true)

    expect(validateBrowserNavigationUrl('https://threejs.org/examples/').logicalUrl).toBe(
      'https://threejs.org/examples/',
    )
    expect(validateBrowserNavigationUrl('http://localhost:5173/game').logicalUrl).toBe(
      'http://localhost:5173/game',
    )
    expect(validateBrowserNavigationUrl('jab-lao.itch.io/pokemon-overlord').logicalUrl).toBe(
      'https://jab-lao.itch.io/pokemon-overlord',
    )
    expect(validateBrowserNavigationUrl('localhost:5173/arena').logicalUrl).toBe(
      'http://localhost:5173/arena',
    )
    expect(validateBrowserNavigationUrl('about:blank').logicalUrl).toBe('about:blank')
  })

  it('blocks ludens-app:, ludens-media:, file:, javascript:, and arbitrary data: URLs', () => {
    const blocked = [
      'ludens-app://console/',
      'ludens-media://asset/123',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<h1>evil</h1>',
      'chrome://settings',
      '',
      'not a valid url',
    ]
    for (const url of blocked) {
      expect(isAllowedBrowserNavigationUrl(url)).toBe(false)
      expect(() => validateBrowserNavigationUrl(url)).toThrow()
    }
  })

  it('normalizes viewport bounds to non-negative integers', () => {
    expect(normalizeViewportBounds({ x: 10.6, y: -4.2, width: 640.4, height: 360.8 })).toEqual({
      x: 11,
      y: 0,
      width: 640,
      height: 361,
    })
  })
})

describe('BrowserHost UDS protocol, sessions, inputs, and native attachment', () => {
  it('writes atomic runtime JSON, sets 0600 socket perms on POSIX, responds to ping, and cleans up on close', async () => {
    const { host, info } = await createTempHost()
    expect(existsSync(host.runtimeFilePath)).toBe(true)
    const runtimeJson = JSON.parse(await readFile(host.runtimeFilePath, 'utf8')) as BrowserHostRuntimeInfo
    expect(runtimeJson.hostId).toBe('test-host-001')
    expect(runtimeJson.socketPath).toBe(info.socketPath)
    expect(runtimeJson.pid).toBe(process.pid)

    if (process.platform !== 'win32') {
      const sockStat = await stat(host.socketPath)
      expect(sockStat.mode & 0o777).toBe(0o600)
    }

    const client = await TestUdsClient.connect(host.socketPath)
    const ping = await client.call<BrowserHostPingResult>({ kind: 'ping' })
    expect(ping.hostId).toBe('test-host-001')
    expect(ping.pid).toBe(process.pid)
    expect(ping.sessions).toEqual([])
    await client.close()

    await host.close()
    expect(existsSync(host.socketPath)).toBe(false)
    expect(existsSync(host.runtimeFilePath)).toBe(false)
  })

  it('does not delete runtime file owned by another hostId on close', async () => {
    const { host } = await createTempHost()
    await writeFile(
      host.runtimeFilePath,
      JSON.stringify({ hostId: 'newer-host-id', pid: 999999 }),
      'utf8',
    )
    await host.close()
    expect(existsSync(host.runtimeFilePath)).toBe(true)
  })

  it('creates isolated per-session partitions, enforces URL security, preserves open page on re-ensure, and streams frames/state', async () => {
    const { host, backends } = await createTempHost()
    const client = await TestUdsClient.connect(host.socketPath)

    const s1 = await client.call<ViewportState>({
      kind: 'session.ensure',
      sessionId: 'ws-alpha',
      width: 1280,
      height: 720,
    })
    expect(s1.sessionId).toBe('ws-alpha')
    expect(s1.nativeHostId).toBe('test-host-001')
    expect(s1.navigation?.url).toBe(BUILTIN_BROWSER_START_URL)
    expect(backends.get('ws-alpha')?.partition).toBe('persist:ludens-browser-ws-alpha')

    // Reject blocked navigation over UDS
    await expect(
      client.call({
        kind: 'session.action',
        sessionId: 'ws-alpha',
        action: { kind: 'navigate', url: 'ludens-app://console/' },
      }),
    ).rejects.toThrow(/Blocked browser navigation protocol/)
    await expect(
      client.call({
        kind: 'session.action',
        sessionId: 'ws-alpha',
        action: { kind: 'navigate', url: 'file:///etc/passwd' },
      }),
    ).rejects.toThrow(/Blocked browser navigation protocol/)

    // Valid navigation + back/forward/resize
    const navState = await client.call<ViewportState>({
      kind: 'session.action',
      sessionId: 'ws-alpha',
      action: { kind: 'navigate', url: 'https://example.com/game' },
    })
    expect(navState.navigation?.url).toBe('https://example.com/game')
    expect(navState.navigation?.canGoBack).toBe(true)

    // Repeated session.ensure must preserve the open page
    const reEnsured = await client.call<ViewportState>({
      kind: 'session.ensure',
      sessionId: 'ws-alpha',
      initialUrl: BUILTIN_BROWSER_START_URL,
    })
    expect(reEnsured.navigation?.url).toBe('https://example.com/game')

    // Subscribe and receive initial state + pushed frame
    await client.call({ kind: 'session.subscribe', sessionId: 'ws-alpha' })
    const initialStateEv = await client.waitForEvent(e => e.event === 'state')
    expect(initialStateEv.event).toBe('state')

    backends.get('ws-alpha')!.pushFrame('YWJjMTIz')
    const frameEv = await client.waitForEvent(e => e.event === 'frame')
    expect(frameEv.event).toBe('frame')
    if (frameEv.event === 'frame') {
      expect(frameEv.dataBase64).toBe('YWJjMTIz')
      expect(frameEv.sessionId).toBe('ws-alpha')
    }

    // Capture works cleanly
    const capture = await client.call<BrowserHostCaptureResult>({
      kind: 'session.capture',
      sessionId: 'ws-alpha',
      format: 'jpeg',
    })
    expect(capture.mediaType).toBe('image/jpeg')
    expect(capture.dataBase64).toBe('Y2FwdHVyZWQtZnJhbWU=')

    await client.call({ kind: 'session.unsubscribe', sessionId: 'ws-alpha' })
    await client.close()
  })

  it('delivers a final still frame even when it follows another paint immediately', async () => {
    const { host, backends } = await createTempHost()
    const sessionId = 'ws-last-frame'
    const recorder = await TestUdsClient.connect(host.socketPath)
    await recorder.call({ kind: 'session.ensure', sessionId })
    const backend = backends.get(sessionId)!
    const source: BrowserSessionBackend = backend
    source.startAudio = async () => ({ sampleRate: 48000, stop() {} })
    await recorder.call({ kind: 'session.subscribe', sessionId, includeAudio: true, maxFps: 15 })
    backend.pushFrame('YWJj')
    backend.pushFrame('ZGVm')
    await recorder.waitForEvent(e => e.event === 'frame' && e.dataBase64 === 'ZGVm')
    await recorder.close()
  })

  it('shares a single audio source only among opt-in recorders and stops on the last disconnect', async () => {
    const { host, backends } = await createTempHost()
    const sessionId = 'ws-audio'
    const viewer = await TestUdsClient.connect(host.socketPath)
    const recorder = await TestUdsClient.connect(host.socketPath)
    const other = await TestUdsClient.connect(host.socketPath)
    await viewer.call({ kind: 'session.ensure', sessionId })
    const backend: BrowserSessionBackend = backends.get(sessionId)!
    const stop = vi.fn()
    const start = vi.fn<NonNullable<BrowserSessionBackend['startAudio']>>(async () => ({ sampleRate: 44100, stop }))
    backend.startAudio = start
    expect(await viewer.call({ kind: 'session.subscribe', sessionId })).toEqual({ ok: true })
    expect(start).not.toHaveBeenCalled()
    const request = { kind: 'session.subscribe', sessionId, includeAudio: true, maxFps: 1 } as const
    const ack = { ok: true, audio: true, sampleRate: 44100 }
    expect(await Promise.all([recorder.call(request), other.call(request)])).toEqual([ack, ack])
    expect(start).toHaveBeenCalledTimes(1)
    const [samples] = start.mock.calls[0]!
    const pcm = Buffer.from([1, 0, 255, 255])
    samples(1234.5, pcm)
    samples(1234.6, pcm)
    for (const client of [recorder, other]) {
      await client.waitForEvent(e => e.event === 'audio' && e.timestampMs === 1234.6)
      expect(client.events.filter(e => e.event === 'audio')).toEqual([1234.5, 1234.6].map(timestampMs => ({
        event: 'audio', sessionId, timestampMs, dataBase64: pcm.toString('base64'),
      })))
    }
    await recorder.call({ kind: 'session.unsubscribe', sessionId })
    expect(stop).not.toHaveBeenCalled()
    await other.close()
    await expect.poll(() => stop.mock.calls.length).toBe(1)
    expect(viewer.events.some(e => e.event === 'audio')).toBe(false)
    await recorder.close()
    await viewer.close()
  })

  it('reports audio setup failures and runtime errors, allowing a clean retry', async () => {
    const { host, backends } = await createTempHost()
    const sessionId = 'ws-audio-errors'
    const recorder = await TestUdsClient.connect(host.socketPath)
    await recorder.call({ kind: 'session.ensure', sessionId })
    const backend: BrowserSessionBackend = backends.get(sessionId)!
    const request = { kind: 'session.subscribe', sessionId, includeAudio: true } as const
    await expect(recorder.call(request)).rejects.toThrow('Browser audio capture unavailable')
    const stop = vi.fn()
    const start = vi.fn<NonNullable<BrowserSessionBackend['startAudio']>>(async () => ({ sampleRate: 48000, stop }))
    backend.startAudio = start.mockRejectedValueOnce(new Error('Capture failed'))
    await expect(recorder.call(request)).rejects.toThrow('Capture failed')
    await recorder.call(request)
    const [staleSamples, fail] = start.mock.calls[1]!
    fail(new Error('Capture ended'))
    expect(await recorder.waitForEvent(e => e.event === 'audioError')).toEqual({
      event: 'audioError', sessionId, message: 'Capture ended',
    })
    expect(stop).toHaveBeenCalledTimes(1)
    await recorder.call(request)
    staleSamples(45, Buffer.alloc(4))
    await recorder.call({ ...request, includeAudio: false })
    expect(stop).toHaveBeenCalledTimes(2)
    expect(recorder.events.some(e => e.event === 'audio')).toBe(false)
    await recorder.close()
  })

  it('disposes an audio source that finishes starting after unsubscription', async () => {
    const { host, backends } = await createTempHost()
    const sessionId = 'ws-audio-cancel'
    const recorder = await TestUdsClient.connect(host.socketPath)
    await recorder.call({ kind: 'session.ensure', sessionId })
    const backend: BrowserSessionBackend = backends.get(sessionId)!
    const pending = Promise.withResolvers<{ sampleRate: number; stop: () => void }>()
    const stop = vi.fn()
    backend.startAudio = () => pending.promise
    const result = recorder.call({ kind: 'session.subscribe', sessionId, includeAudio: true })
    await recorder.call({ kind: 'session.unsubscribe', sessionId })
    pending.resolve({ sampleRate: 48000, stop })
    await expect(result).rejects.toThrow('Browser subscription cancelled')
    expect(stop).toHaveBeenCalledTimes(1)
    await recorder.close()
  })

  it('sends logical play, drag, release and visibility samples only to opt-in recorders', async () => {
    const { host, backends } = await createTempHost()
    const sessionId = 'ws-recording'
    const viewer = await TestUdsClient.connect(host.socketPath)
    const recorder = await TestUdsClient.connect(host.socketPath)
    await viewer.call({ kind: 'session.ensure', sessionId, width: 390, height: 844 })
    const backend = backends.get(sessionId)!
    await viewer.call({ kind: 'session.subscribe', sessionId })
    await viewer.call({ kind: 'session.input', sessionId, input: { type: 'mouseMove', x: 16, y: 32 } })
    expect(backend.cursorChecks).toBe(0)
    await recorder.call({ kind: 'session.subscribe', sessionId, includePointer: true, maxFps: 1 })
    await viewer.call({ kind: 'session.play', sessionId, steps: [
      { atMs: 0, x: 64, y: 125 },
      { atMs: 0, x: 200, y: 400, mouseButton: 'left', durationMs: 0 },
    ] })
    await recorder.waitForEvent(e => e.event === 'pointer' && e.action === 'up')
    const samples = () => recorder.events.filter(ev => ev.event === 'pointer')
    expect(samples()).toMatchObject([
      { action: 'move', sessionId, x: 64, y: 125, width: 390, height: 844, hidden: false, buttons: 0 },
      { action: 'down', x: 200, y: 400, buttons: 1, hidden: false },
      { action: 'up', x: 200, y: 400, buttons: 0 },
    ])
    backend.setPointerLock(true)
    backend.setPointerLock(false)
    backend.hideCursor = true
    await viewer.call({ kind: 'session.input', sessionId, input: { type: 'mouseDown', button: 'right', x: 120, y: 135 } })
    await viewer.call({ kind: 'session.input', sessionId, input: { type: 'mouseMoveRelative', dx: -200, dy: 80 } })
    await viewer.call({ kind: 'session.releaseAll', sessionId })
    await recorder.waitForEvent(e => e.event === 'pointer' && e.action === 'up' && e.y === 215)
    expect(samples().slice(3)).toMatchObject([
      { action: 'visibility', hidden: true },
      { action: 'visibility', hidden: false },
      { action: 'down', buttons: 2, hidden: true },
      { action: 'move', x: 0, y: 215, buttons: 2, hidden: true },
      { action: 'up', x: 0, y: 215, buttons: 0, hidden: true },
    ])
    expect(viewer.events.some(ev => ev.event === 'pointer')).toBe(false)
    await recorder.call({ kind: 'session.unsubscribe', sessionId })
    const previousChecks = backend.cursorChecks
    await viewer.call({ kind: 'session.input', sessionId, input: { type: 'mouseDown', button: 'left', x: 13, y: 20 } })
    expect(backend.cursorChecks).toBe(previousChecks)
    await viewer.close()
    await recorder.close()
  })

  it('marks actual keyboard and text intervals without sending content, repeats or idle waits', async () => {
    const { host } = await createTempHost()
    const sessionId = 'ws-activity'
    const viewer = await TestUdsClient.connect(host.socketPath)
    const recorder = await TestUdsClient.connect(host.socketPath)
    await viewer.call({ kind: 'session.ensure', sessionId })
    await viewer.call({ kind: 'session.subscribe', sessionId })
    await recorder.call({ kind: 'session.subscribe', sessionId, includePointer: true })
    await recorder.call({ kind: 'session.play', sessionId, steps: [{ atMs: 10 }] })
    await recorder.call({ kind: 'session.type', sessionId, text: '' })
    expect(recorder.events.some(e => e.event === 'activity')).toBe(false)
    for (const autoRepeat of [false, true]) {
      await recorder.call({ kind: 'session.input', sessionId, input: { type: 'keyDown', key: 'w', autoRepeat } })
    }
    await recorder.call({ kind: 'session.releaseAll', sessionId })
    await recorder.call({ kind: 'session.releaseAll', sessionId })
    await recorder.call({ kind: 'session.type', sessionId, text: 'private text' })
    await recorder.call({ kind: 'session.play', sessionId, steps: [{ atMs: 0, keys: ['a', 'b'], durationMs: 50 }] })
    const events = recorder.events.filter(e => e.event === 'activity')
    expect(events).toEqual(['start', 'end', 'start', 'end', 'start', 'start', 'end', 'end'].map(phase =>
      ({ event: 'activity', phase, sessionId, timestampMs: expect.any(Number) })))
    expect(events[6].timestampMs - events[4].timestampMs).toBeGreaterThanOrEqual(30)
    expect(viewer.events.some(e => e.event === 'activity')).toBe(false)
    await viewer.close()
    await recorder.close()
  })

  it('tracks held keys & mouse buttons, clamps mouseMoveRelative, and deterministically releases all on releaseAll', async () => {
    const { host, backends } = await createTempHost()
    const client = await TestUdsClient.connect(host.socketPath)

    await client.call({ kind: 'session.ensure', sessionId: 'ws-input', width: 800, height: 600 })
    const backend = backends.get('ws-input')!

    await client.call({
      kind: 'session.input',
      sessionId: 'ws-input',
      input: { type: 'keyDown', key: 'w', code: 'KeyW' },
    })
    await client.call({
      kind: 'session.input',
      sessionId: 'ws-input',
      input: { type: 'keyDown', key: 'Shift', code: 'ShiftLeft' },
    })
    await client.call({
      kind: 'session.input',
      sessionId: 'ws-input',
      input: { type: 'mouseDown', x: 400, y: 300, button: 'left' },
    })
    await client.call({
      kind: 'session.input',
      sessionId: 'ws-input',
      input: { type: 'mouseMoveRelative', dx: 600, dy: -500 },
    })
    await client.call({
      kind: 'session.type',
      sessionId: 'ws-input',
      text: 'hello',
    })

    // Virtual cursor clamped to [0..800, 0..600] while preserving raw dx/dy
    expect(backend.relativeMouseEvents).toHaveLength(1)
    expect(backend.relativeMouseEvents[0]).toMatchObject({
      x: 800,
      y: 0,
      dx: 600,
      dy: -500,
      button: 'left',
      buttons: 1,
    })
    expect(backend.typedTexts).toEqual(['hello'])

    const released = await client.call<BrowserReleaseAllResult>({
      kind: 'session.releaseAll',
      sessionId: 'ws-input',
    })
    expect(released.ok).toBe(true)
    expect(released.releasedKeys).toEqual(['w', 'Shift'])
    expect(released.releasedButtons).toEqual(['left'])

    const keyUps = backend.keyEvents.filter(e => e.type === 'keyUp').map(e => e.key)
    expect(keyUps).toEqual(['w', 'Shift'])
    const mouseUps = backend.mouseEvents.filter(e => e.type === 'mouseReleased').map(e => e.button)
    expect(mouseUps).toEqual(['left'])

    // Second releaseAll is a clean no-op
    const releasedAgain = await client.call<BrowserReleaseAllResult>({
      kind: 'session.releaseAll',
      sessionId: 'ws-input',
    })
    expect(releasedAgain.releasedKeys).toEqual([])
    expect(releasedAgain.releasedButtons).toEqual([])

    await client.close()
  })

  it('preserves the dragging button for pointer capture and releases at the end of the path', async () => {
    const { host, backends } = await createTempHost()
    const sessionId = 'ws-drag'
    const client = await TestUdsClient.connect(host.socketPath)
    await client.call({ kind: 'session.ensure', sessionId })
    await client.call({ kind: 'session.play', sessionId, steps: [
      { atMs: 0, x: 195, y: 419, mouseButton: 'left', durationMs: 30 },
      { atMs: 10, x: 72, y: 295 },
      { atMs: 20, x: 195, y: 450 },
      { atMs: 40, x: 50, y: 90 },
    ] })
    expect(backends.get(sessionId)!.mouseEvents).toMatchObject([
      { type: 'mousePressed', button: 'left', buttons: 1, x: 195, y: 419 },
      { type: 'mouseMoved', button: 'left', buttons: 1, x: 72, y: 295 },
      { type: 'mouseMoved', button: 'left', buttons: 1, x: 195, y: 450 },
      { type: 'mouseReleased', button: 'left', buttons: 0, x: 195, y: 450 },
      { type: 'mouseMoved', button: undefined, buttons: 0, x: 50, y: 90 },
    ])
    await client.close()
  })

  it('executes session.play timeline sorted by atMs and releases held inputs cleanly when cancelled', async () => {
    const { host, backends } = await createTempHost()
    const client = await TestUdsClient.connect(host.socketPath)

    await client.call({ kind: 'session.ensure', sessionId: 'ws-play', width: 800, height: 600 })
    await client.call({ kind: 'session.subscribe', sessionId: 'ws-play', includePointer: true })
    const backend = backends.get('ws-play')!

    // Out-of-order steps sorted by atMs
    const completed = await client.call<BrowserPlayResult>({
      kind: 'session.play',
      sessionId: 'ws-play',
      steps: [
        { atMs: 25, durationMs: 15, keys: ['d'] },
        { atMs: 0, durationMs: 15, keys: ['w'] },
      ],
    })
    expect(completed).toEqual({ ok: true, executedSteps: 2, cancelled: false })
    const keyDownOrder = backend.keyEvents.filter(e => e.type === 'keyDown').map(e => e.key)
    const keyUpOrder = backend.keyEvents.filter(e => e.type === 'keyUp').map(e => e.key)
    expect(keyDownOrder).toEqual(['w', 'd'])
    expect(keyUpOrder).toEqual(['w', 'd'])

    backend.keyEvents.length = 0
    backend.mouseEvents.length = 0

    // Long-held play operation cancelled mid-flight
    const playPromise = client.call<BrowserPlayResult>(
      {
        kind: 'session.play',
        sessionId: 'ws-play',
        steps: [
          { atMs: 0, durationMs: 5_000, keys: ['w', ' '], mouseButton: 'left', x: 200, y: 200 },
          { atMs: 2_000, durationMs: 500, keys: ['a'] },
        ],
      },
      'op-play-cancel',
    )

    // Wait briefly so step 0 presses keys & mouse
    await new Promise(r => setTimeout(r, 35))
    const cancelRes = await client.call<{ ok: true; cancelled: boolean }>({
      kind: 'cancel',
      operationId: 'op-play-cancel',
    })
    expect(cancelRes).toEqual({ ok: true, cancelled: true })

    const playRes = await playPromise
    expect(playRes.cancelled).toBe(true)
    expect(playRes.executedSteps).toBe(1)
    expect(client.events.filter(e => e.event === 'activity').map(e => e.phase)).toEqual([
      'start', 'end', 'start', 'end', 'start', 'start', 'end', 'end',
    ])

    // All inputs held by step 0 were deterministically released on cancellation
    expect(backend.keyEvents.filter(e => e.type === 'keyUp').map(e => e.key)).toEqual(['w', ' '])
    expect(backend.mouseEvents.filter(e => e.type === 'mouseReleased').map(e => e.button)).toEqual(['left'])

    // Step 1 ('a') never fired
    expect(backend.keyEvents.some(e => e.key === 'a')).toBe(false)

    await client.close()
  })

  it('manages native owner attachment, session switching, modal visibility, bounds updates, and tray suspend/resume', async () => {
    const { host, backends } = await createTempHost()
    const fakeOwner = { id: 'owner-window-1' }

    await host.attachToOwner(fakeOwner, {
      sessionId: 'ws-1',
      bounds: { x: 420.4, y: 44.6, width: 600.2, height: 500.8 },
      visible: true,
      interactive: true,
    })

    const b1 = backends.get('ws-1')!
    expect(b1.attachCalls).toHaveLength(1)
    expect(b1.attachCalls[0].input.bounds).toEqual({ x: 420, y: 45, width: 600, height: 501 })

    // Update bounds without repeating sessionId + toggle Auto non-interactive mode & modal hide
    await host.updateOwnerBounds(fakeOwner, {
      bounds: { x: 400, y: 44, width: 620, height: 500 },
      visible: false,
      interactive: false,
    })
    expect(b1.updateBoundsCalls).toHaveLength(1)
    expect(b1.updateBoundsCalls[0].input).toMatchObject({
      sessionId: 'ws-1',
      visible: false,
      interactive: false,
    })

    // Switching owner to ws-2 detaches ws-1 first
    await host.attachToOwner(fakeOwner, {
      sessionId: 'ws-2',
      initialUrl: 'https://example.org',
      bounds: { x: 400, y: 44, width: 620, height: 500 },
      visible: true,
      interactive: true,
    })
    expect(b1.detachCalls).toHaveLength(1)
    const b2 = backends.get('ws-2')!
    expect(b2.attachCalls).toHaveLength(1)
    expect((await b2.describe()).navigation?.url).toBe('https://example.org/')

    // Suspend on tray hide, resume on show
    await host.suspendOwnerView(fakeOwner)
    expect(b2.detachCalls).toHaveLength(1)
    await host.resumeOwnerView(fakeOwner)
    expect(b2.attachCalls).toHaveLength(2)

    await host.detachFromOwner(fakeOwner)
    expect(b2.detachCalls).toHaveLength(2)
  })

  it('keeps a workspace preset through layout, reload, reconnect and stale adaptive updates', async () => {
    const { host, backends } = await createTempHost()
    const client = await TestUdsClient.connect(host.socketPath)
    const sessionId = 'ws-phone'
    const owner = {}
    const phone = { width: 390, height: 844, browserPreset: 'phone' } as const
    const ensure = { kind: 'session.ensure', sessionId, width: 1280, height: 720 } as const
    const action = (input: import('@ludens/protocol/viewport').ViewportControlAction) =>
      client.call<ViewportState>({ kind: 'session.action', sessionId, action: input })
    try {
      await client.call(ensure)
      await host.attachToOwner(owner, {
        sessionId, bounds: { x: 0, y: 46, width: 529, height: 297 }, visible: true, interactive: true,
      })
      expect(await action({ kind: 'resize', ...phone })).toMatchObject(phone)
      await host.updateOwnerBounds(owner, { sessionId, visible: true, bounds: { x: 0, y: 46, width: 1600, height: 900 } })
      expect(backends.get(sessionId)?.updateBoundsCalls.at(-1)?.input.visible).toBe(false)
      expect(await action({ kind: 'resize', width: 1280, height: 720 })).toMatchObject(phone)
      expect(await action({ kind: 'navigate', url: 'http://localhost:5173/' })).toMatchObject(phone)
      expect(await client.call({ kind: 'session.capture', sessionId })).toMatchObject({ width: 390, height: 844 })
      await client.call({ kind: 'session.input', sessionId, input: { type: 'mouseDown', x: 195, y: 802, button: 'left' } })
      expect(backends.get(sessionId)?.mouseEvents.at(-1)).toMatchObject({ x: 195, y: 802 })
      await client.call({ kind: 'session.close', sessionId })
      expect(await client.call(ensure)).toMatchObject(phone)
      expect(await client.call({ ...ensure, sessionId: 'ws-other' })).toMatchObject({ browserPreset: 'adaptive', width: 1280 })
      expect(await action({ kind: 'resize', browserPreset: 'custom', width: 412, height: 915 }))
        .toMatchObject({ browserPreset: 'custom', width: 412, height: 915 })
      await expect(action({ kind: 'resize', browserPreset: 'custom', width: 0, height: 915 })).rejects.toThrow()
      await action({ kind: 'resize', browserPreset: 'adaptive', width: 1280, height: 720 })
      await host.attachToOwner(owner, {
        sessionId, bounds: { x: 0, y: 46, width: 550, height: 678 }, visible: true, interactive: true,
      })
      expect(await client.call(ensure)).toMatchObject({ browserPreset: 'adaptive', width: 550, height: 678 })
    } finally {
      await client.close()
    }
  })

  it('syncs logical viewport dimensions on owner bounds updates so CDP mouse coordinates are not clamped to 1280x720', async () => {
    const { host, backends } = await createTempHost()
    const client = await TestUdsClient.connect(host.socketPath)
    const fakeOwner = { id: 'owner-immersive-1' }

    // Initial session created at default 1280x720
    const initial = await client.call<ViewportState>({
      kind: 'session.ensure',
      sessionId: 'ws-immersive',
      width: 1280,
      height: 720,
    })
    expect(initial.width).toBe(1280)
    expect(initial.height).toBe(720)

    await host.attachToOwner(fakeOwner, {
      sessionId: 'ws-immersive',
      bounds: { x: 0, y: 38, width: 1280, height: 720 },
      visible: true,
      interactive: true,
    })

    // Expand native viewport bounds to 1600x900 (e.g. Immersive Mode 2.0)
    await host.updateOwnerBounds(fakeOwner, {
      sessionId: 'ws-immersive',
      bounds: { x: 0, y: 38, width: 1600, height: 900 },
      visible: true,
      interactive: true,
    })

    const described = await client.call<ViewportState>({
      kind: 'session.describe',
      sessionId: 'ws-immersive',
    })
    expect(described.width).toBe(1600)
    expect(described.height).toBe(900)

    await client.call({
      kind: 'session.input',
      sessionId: 'ws-immersive',
      input: { type: 'mouseDown', x: 1500, y: 820, button: 'left' },
    })

    const backend = backends.get('ws-immersive')!
    expect(backend.mouseEvents).toHaveLength(1)
    expect(backend.mouseEvents[0]).toMatchObject({
      type: 'mousePressed',
      x: 1500,
      y: 820,
      button: 'left',
    })

    await client.close()
  })

  it('subscribes to in-process session frames with immediate initial frame, live updates, and clean unsubscribe', async () => {
    const { host, backends } = await createTempHost()
    const client = await TestUdsClient.connect(host.socketPath)

    // Unknown session returns clean no-op unsubscribe
    const missingFrames: DesktopViewportFramePayload[] = []
    const noopUnsub = await host.subscribeSessionFrames('does-not-exist', f => missingFrames.push(f))
    noopUnsub()
    expect(missingFrames).toEqual([])

    await client.call({
      kind: 'session.ensure',
      sessionId: 'ws-stream',
      width: 1440,
      height: 900,
    })
    const backend = backends.get('ws-stream')!

    // 1) No cached frame yet -> triggers one-shot capture in background for zero black flash
    const frames: DesktopViewportFramePayload[] = []
    const unsubscribe = await host.subscribeSessionFrames(
      'ws-stream',
      frame => frames.push(frame),
      { maxFps: 60, quality: 82 },
    )
    expect(backend.streaming).toBe(true)

    // Wait briefly for background capture promise to flush
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({
      sessionId: 'ws-stream',
      format: 'jpeg',
      dataBase64: 'Y2FwdHVyZWQtZnJhbWU=',
      width: 1440,
      height: 900,
    })

    // 2) Subsequent live frames are delivered cleanly
    backend.pushFrame('bGl2ZS1mcmFtZS0x')
    expect(frames).toHaveLength(2)
    expect(frames[1]).toMatchObject({
      sessionId: 'ws-stream',
      format: 'jpeg',
      dataBase64: 'bGl2ZS1mcmFtZS0x',
      width: 1440,
      height: 900,
    })

    // 3) After unsubscribe, no further frames arrive
    unsubscribe()
    await new Promise(resolve => setTimeout(resolve, 25))
    backend.pushFrame('bGl2ZS1mcmFtZS0y')
    expect(frames).toHaveLength(2)

    // 4) New subscriber receives latest cached frame immediately synchronously
    const secondFrames: DesktopViewportFramePayload[] = []
    const unsub2 = await host.subscribeSessionFrames('ws-stream', frame => secondFrames.push(frame))
    expect(secondFrames).toHaveLength(1)
    expect(secondFrames[0]).toMatchObject({
      sessionId: 'ws-stream',
      dataBase64: 'bGl2ZS1mcmFtZS0y',
    })
    unsub2()

    await client.close()
  })

  it('persists last external navigation URL into workspace .ludens/settings.json and restores it on session.ensure rebuild', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ludens-browser-url-home-'))
    const workspaceDir = join(home, 'workspaces', 'pokemon-test')
    const sessionId = 'ws-remember-url'
    await mkdir(join(home, 'registry'), { recursive: true })
    await mkdir(join(workspaceDir, '.ludens'), { recursive: true })
    await writeFile(
      join(home, 'registry', `${sessionId}.json`),
      JSON.stringify({
        id: sessionId,
        workspace: workspaceDir,
        name: 'Pokemon test',
        updatedAt: '2026-11-26T00:00:00.000Z',
      }),
    )
    await writeFile(
      join(workspaceDir, '.ludens', 'settings.json'),
      JSON.stringify({ hotSeconds: 180 }, null, 2) + '\n',
    )

    const makeHost = async () => {
      const backends = new Map<string, FakeSessionBackend>()
      const host = new BrowserHost({
        home,
        sessionFactory: ({ sessionId: sid, width, height }) => {
          const backend = new FakeSessionBackend(sid, width, height)
          backends.set(sid, backend)
          return backend
        },
      })
      await host.start()
      return { host, backends }
    }

    try {
      // 1) First host navigates to external URL -> persisted in workspace .ludens/settings.json
      const first = await makeHost()
      const client1 = await TestUdsClient.connect(first.host.socketPath)
      await client1.call({ kind: 'session.ensure', sessionId, width: 1280, height: 720 })
      await client1.call({
        kind: 'session.action',
        sessionId,
        action: { kind: 'navigate', url: 'https://www.pokemonsurvivors.com/play' },
      })
      await new Promise(resolve => setTimeout(resolve, 40))
      await client1.close()
      await first.host.close()

      const savedSettings = JSON.parse(
        await readFile(join(workspaceDir, '.ludens', 'settings.json'), 'utf8'),
      ) as { hotSeconds?: number; browser?: { lastUrl?: string; sessions?: Record<string, { lastUrl: string }> } }
      expect(savedSettings.hotSeconds).toBe(180)
      expect(savedSettings.browser?.lastUrl).toBe('https://www.pokemonsurvivors.com/play')
      expect(savedSettings.browser?.sessions?.[sessionId]?.lastUrl).toBe('https://www.pokemonsurvivors.com/play')

      // 2) Rebuilt host calls session.ensure without explicit external override -> restores saved URL
      const second = await makeHost()
      const client2 = await TestUdsClient.connect(second.host.socketPath)
      const restored = await client2.call<ViewportState>({
        kind: 'session.ensure',
        sessionId,
        initialUrl: BUILTIN_BROWSER_START_URL,
      })
      expect(restored.navigation?.url).toBe('https://www.pokemonsurvivors.com/play')
      await client2.close()
      await second.host.close()

      // 3) Rebuilt host with explicit external initialUrl overrides the saved URL
      const third = await makeHost()
      const client3 = await TestUdsClient.connect(third.host.socketPath)
      const overridden = await client3.call<ViewportState>({
        kind: 'session.ensure',
        sessionId,
        initialUrl: 'https://override.example/arena',
      })
      expect(overridden.navigation?.url).toBe('https://override.example/arena')
      await client3.close()
      await third.host.close()
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('runs two isolated web game sessions concurrently, deduplicates racing session.ensure calls, and keeps session alive on initial load error', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ludens-bh-multi-'))
    tempDirs.push(dir)
    const factoryCalls: string[] = []
    const backends = new Map<string, FakeSessionBackend>()

    const host = new BrowserHost({
      home: dir,
      hostId: 'multi-host-001',
      sessionFactory: params => {
        factoryCalls.push(params.sessionId)
        const backend = new FakeSessionBackend(params)
        if (params.sessionId === 'ws-game-2') {
          const origNavigate = backend.navigate.bind(backend)
          backend.navigate = async url => {
            await new Promise(resolve => setTimeout(resolve, 45))
            return origNavigate(url)
          }
        } else if (params.sessionId === 'ws-redirect-err') {
          backend.navigate = async () => {
            throw new Error('ERR_ABORTED (-3)')
          }
        }
        backends.set(params.sessionId, backend)
        return backend
      },
    })
    hosts.push(host)
    await host.start()

    const client1 = await TestUdsClient.connect(host.socketPath)
    const client2 = await TestUdsClient.connect(host.socketPath)
    const client3 = await TestUdsClient.connect(host.socketPath)

    try {
      // Launch game 1, and concurrently race two session.ensure calls for slow-loading game 2
      const [g1, g2a, g2b] = await Promise.all([
        client1.call<ViewportState>({
          kind: 'session.ensure',
          sessionId: 'ws-game-1',
          initialUrl: 'https://game-one.example/play',
          width: 1280,
          height: 720,
        }),
        client2.call<ViewportState>({
          kind: 'session.ensure',
          sessionId: 'ws-game-2',
          initialUrl: 'https://game-two.example/arena',
          width: 1280,
          height: 720,
        }),
        client3.call<ViewportState>({
          kind: 'session.ensure',
          sessionId: 'ws-game-2',
          initialUrl: 'https://game-two.example/arena',
          width: 1280,
          height: 720,
        }),
      ])

      expect(factoryCalls.filter(id => id === 'ws-game-1')).toHaveLength(1)
      expect(factoryCalls.filter(id => id === 'ws-game-2')).toHaveLength(1)
      expect(g1.navigation?.url).toBe('https://game-one.example/play')
      expect(g2a.navigation?.url).toBe('https://game-two.example/arena')
      expect(g2b.navigation?.url).toBe('https://game-two.example/arena')
      expect(backends.get('ws-game-1')?.partition).toBe('persist:ludens-browser-ws-game-1')
      expect(backends.get('ws-game-2')?.partition).toBe('persist:ludens-browser-ws-game-2')

      // Independent frame streaming & inputs across both sessions simultaneously
      await client1.call({ kind: 'session.subscribe', sessionId: 'ws-game-1' })
      await client2.call({ kind: 'session.subscribe', sessionId: 'ws-game-2' })
      backends.get('ws-game-1')!.pushFrame('Z2FtZTEtZnJhbWU=')
      backends.get('ws-game-2')!.pushFrame('Z2FtZTItZnJhbWU=')

      const f1 = await client1.waitForEvent(e => e.event === 'frame')
      const f2 = await client2.waitForEvent(e => e.event === 'frame')
      expect(f1.event === 'frame' && f1.sessionId === 'ws-game-1' && f1.dataBase64 === 'Z2FtZTEtZnJhbWU=').toBe(true)
      expect(f2.event === 'frame' && f2.sessionId === 'ws-game-2' && f2.dataBase64 === 'Z2FtZTItZnJhbWU=').toBe(true)

      // Initial navigation error (e.g. ERR_ABORTED on redirect) must NOT destroy the session
      const errSession = await client3.call<ViewportState>({
        kind: 'session.ensure',
        sessionId: 'ws-redirect-err',
        initialUrl: 'https://redirect.example/game',
      })
      expect(errSession.available).toBe(true)
      expect(errSession.connected).toBe(true)
      expect(host.listSessions()).toContain('ws-redirect-err')
      expect(backends.get('ws-redirect-err')?.closed).toBe(false)
    } finally {
      await client1.close()
      await client2.close()
      await client3.close()
    }
  })

  it('prevents stale async attachToOwner from overwriting a newer workspace session on owner window', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ludens-bh-attach-race-'))
    tempDirs.push(dir)
    const backends = new Map<string, FakeSessionBackend>()

    const host = new BrowserHost({
      home: dir,
      hostId: 'attach-race-host',
      sessionFactory: async params => {
        if (params.sessionId === 'ws-slow') {
          await new Promise(resolve => setTimeout(resolve, 60))
        }
        const backend = new FakeSessionBackend(params)
        backends.set(params.sessionId, backend)
        return backend
      },
    })
    hosts.push(host)
    await host.start()

    const fakeOwner = { id: 'owner-race-1' }
    const slowAttach = host.attachToOwner(fakeOwner, {
      sessionId: 'ws-slow',
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      visible: true,
      interactive: true,
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    const fastAttach = host.attachToOwner(fakeOwner, {
      sessionId: 'ws-fast',
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      visible: true,
      interactive: true,
    })

    await Promise.all([slowAttach, fastAttach])

    expect(backends.get('ws-fast')?.attachCalls).toHaveLength(1)
    expect(backends.get('ws-slow')?.attachCalls).toHaveLength(0)
  })
})
