import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { WebSocketServer, WebSocket } from 'ws'
import type { LiteAppWindow } from '@ludens/protocol/app-rpc'
import type { WindowInput } from './cua-window.js'

type Frame = { type: 'frame'; width: number; height: number; dataBase64: string }
type Target = { item: LiteAppWindow; token: string }
type Credential = { port: number; origin: string; key: string }
export interface EdgeStore {
  load(): Credential | undefined
  save(credential: Credential): void
  clear(): void
}

const extensionOrigin = /^chrome-extension:\/\/[a-p]{32}$/
const isNonce = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{43}$/.test(value)
const nonce = () => randomBytes(32).toString('base64url')
const matches = (expected: string, value: unknown) =>
  isNonce(value) && timingSafeEqual(Buffer.from(expected), Buffer.from(value))

// The authenticated connection outlives tasks. Never reuse a run ID, even
// when the user selects the same page again and input IDs restart at one.
export class EdgeTab implements WindowInput {
  readonly run = randomUUID()
  private sequence = 0
  private pending?: { id: number; finish(error?: Error): void }
  private frame?: (frame: Frame) => void
  private disconnect?: (error: Error) => void
  private timer?: NodeJS.Timeout
  private closed = false

  constructor(private socket: WebSocket, private target: Target, private release: () => void) {}
  get item() { return this.target.item }

  private post(message: object) {
    this.socket.send(JSON.stringify({ ...message, run: this.run }))
  }

  receive(m: Frame | { type: 'error'; message: string } | { type: 'result'; id: number; error?: string }) {
    if (this.closed) return
    if (m.type === 'error') return this.end(new Error(String(m.message).slice(0, 300)))
    if (m.type === 'result' && this.pending && m.id === this.pending.id) {
      this.pending.finish(m.error ? new Error(String(m.error).slice(0, 300)) : undefined)
      return
    }
    if (m.type !== 'frame' || !this.frame || m.width > 1440 || m.height > 1000 ||
        typeof m.dataBase64 !== 'string' || !m.dataBase64.startsWith('/9j/')) {
      return this.end(new Error('Edge 扩展返回了无效数据。'))
    }
    this.timer?.refresh()
    this.frame(m)
  }

  start(frame: (frame: Frame) => void, disconnect: (error: Error) => void) {
    if (this.closed || this.frame) throw new Error('请刷新并重新选择 Edge 标签页。')
    this.frame = frame
    this.disconnect = disconnect
    this.timer = setTimeout(() => this.end(new Error('等待 Edge 标签页画面超时。')), 15_000)
    this.post({ type: 'start', token: this.target.token })
  }

  async send(tool: string, args: Record<string, unknown>, signal: AbortSignal, onDispatch?: () => void) {
    signal.throwIfAborted()
    if (!this.frame || this.closed || this.pending) throw new Error('Edge 标签页暂时无法接收操作。')
    const id = ++this.sequence
    await new Promise<void>((resolve, reject) => {
      const abort = () => this.post({ type: 'cancel', id })
      const timeout = setTimeout(() => this.end(new Error('Edge 操作超时。')), 15_000)
      this.pending = { id, finish: error => {
        clearTimeout(timeout)
        signal.removeEventListener('abort', abort)
        this.pending = undefined
        if (signal.aborted) reject(signal.reason)
        else if (error) reject(error)
        else resolve()
      } }
      signal.addEventListener('abort', abort, { once: true })
      this.post({ type: 'input', id, tool, args })
      onDispatch?.()
    })
  }

  end(error?: Error) {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    this.pending?.finish(error ?? new Error('Edge 标签页已停止。'))
    this.release()
    if (this.socket.readyState === WebSocket.OPEN) this.post({ type: 'stop' })
    if (error) this.disconnect?.(error)
  }

  async close() { this.end() }
}

export class EdgePairing {
  private server?: WebSocketServer
  private credential?: Credential
  private invite?: string
  private expiry?: NodeJS.Timeout
  private peer?: WebSocket
  private running?: EdgeTab
  private targets = new Map<string, Target>()
  private sequence = 0
  private listing?: { id: number; promise: Promise<LiteAppWindow[]>; finish(rows: unknown): void }

  constructor(private store: EdgeStore) {}

  status() {
    if (this.peer?.readyState === WebSocket.OPEN) return 'connected'
    return this.credential ? 'offline' : 'unpaired'
  }

  async restore() {
    this.credential = this.store.load()
    if (this.credential) await this.listen(this.credential.port)
  }

  async prepare() {
    if (this.credential) throw new Error('请先取消已有的 Edge 配对。')
    this.close()
    const port = await this.listen(0)
    this.invite = nonce()
    this.expiry = setTimeout(() => this.close(), 300_000)
    return port + '.' + this.invite
  }

  private async listen(port: number) {
    const server = this.server = new WebSocketServer({
      host: '127.0.0.1', port, path: '/edge', maxPayload: 4 * 1024 * 1024,
      verifyClient: ({ origin }: { origin: string }) => extensionOrigin.test(origin),
    })
    server.on('connection', (socket, request) => {
      const address = server.address()
      if (server !== this.server || !address || typeof address === 'string') return socket.terminate()
      this.accept(socket, request.headers.origin!, address.port)
    })
    server.on('error', () => { if (server === this.server) this.close() })
    await once(server, 'listening')
    const address = server.address()
    if (server !== this.server || !address || typeof address === 'string') throw new Error('无法创建 Edge 配对连接。')
    return address.port
  }

  private accept(socket: WebSocket, origin: string, port: number) {
    let proof: string | undefined
    let timeout = setTimeout(() => socket.terminate(), 5000)
    socket.on('error', () => socket.terminate())
    socket.once('close', () => {
      clearTimeout(timeout)
      if (this.peer === socket) this.disconnected()
    })
    socket.on('message', data => {
      try {
        const m = JSON.parse(data.toString())
        if (socket.readyState !== WebSocket.OPEN) return
        if (this.peer === socket) {
          timeout.refresh()
          if (m.type === 'revoke') this.forget()
          else if (m.type === 'tabs' && this.listing && this.listing.id === m.id) this.listing.finish(m.tabs)
          else if (this.running && m.run === this.running.run) this.running.receive(m)
          return
        }

        let key: string | undefined
        if (!this.credential && this.invite && m.type === 'pair' && matches(this.invite, m.secret)) {
          key = nonce()
          const credential = { origin, port, key }
          this.store.save(credential)
          this.credential = credential
          clearTimeout(this.expiry)
          this.invite = undefined
        } else if (this.credential?.origin === origin && !proof && m.type === 'hello' && isNonce(m.nonce)) {
          // Authenticate both ends after restart. Never send the saved key to
          // another application that may have acquired the old loopback port.
          const challenge = nonce()
          const sign = (role: string) => createHmac('sha256', this.credential!.key)
            .update([role, m.nonce, challenge].join('.')).digest('base64url')
          proof = sign('client')
          socket.send(JSON.stringify({ type: 'challenge', nonce: challenge, proof: sign('server') }))
          return
        } else if (m.type !== 'auth' || !proof || !matches(proof, m.proof)) {
          return socket.terminate()
        }
        if (this.peer) {
          this.peer.terminate()
          this.disconnected()
        }
        this.peer = socket
        clearTimeout(timeout)
        timeout = setTimeout(() => socket.terminate(), 65_000)
        socket.send(JSON.stringify({ type: 'paired', key }))
      } catch { socket.terminate() }
    })
  }

  // Request titles only while the local picker needs them. Task records
  // contain a desktop-generated handle, never the extension's token.
  async list(): Promise<LiteAppWindow[]> {
    if (!this.peer || this.peer.readyState !== WebSocket.OPEN) return []
    if (this.listing) return this.listing.promise
    const id = ++this.sequence
    const { promise, resolve } = Promise.withResolvers<LiteAppWindow[]>()
    const timer = setTimeout(() => finish([]), 3000)
    const finish = (rows: unknown) => {
      clearTimeout(timer)
      this.listing = undefined
      const next = new Map<string, Target>()
      if (Array.isArray(rows)) for (const row of rows) {
        if (typeof row?.token !== 'string' || !row.token || typeof row.title !== 'string') continue
        const name = row.title.replace(/[\p{Cc}]/gu, ' ').trim().slice(0, 256)
        const token = row.token
        const item: LiteAppWindow = { id: this.targets.get(token)?.item.id ?? randomUUID(), name, kind: 'edge-tab' }
        if (name) next.set(token, { token, item })
      }
      this.targets = next
      resolve(Array.from(next.values(), target => target.item))
    }
    this.listing = { id, promise, finish }
    this.peer.send(JSON.stringify({ type: 'list', id }))
    return promise
  }

  claim(id: string) {
    if (this.running || !this.peer || this.peer.readyState !== WebSocket.OPEN) return
    const target = Array.from(this.targets.values()).find(t => t.item.id === id)
    if (!target) return
    return this.running = new EdgeTab(this.peer, target, () => { this.running = undefined })
  }

  private disconnected() {
    this.peer = undefined
    this.listing?.finish([])
    this.targets.clear()
    this.running?.end(new Error('Edge 扩展已断开，请重新选择标签页。'))
  }

  forget() {
    this.store.clear()
    this.credential = undefined
    if (this.peer?.readyState === WebSocket.OPEN) this.peer.send(JSON.stringify({ type: 'revoked' }))
    this.close()
  }

  close() {
    clearTimeout(this.expiry)
    this.invite = undefined
    this.disconnected()
    for (const socket of this.server?.clients ?? []) socket.close()
    this.server?.close()
    this.server = undefined
  }
}
