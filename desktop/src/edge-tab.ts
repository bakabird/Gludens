import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { WebSocketServer, WebSocket } from 'ws'
import type { LiteAppWindow } from '@ludens/protocol/app-rpc'
import type { WindowInput } from './cua-window.js'

type Frame = { type: 'frame'; width: number; height: number; dataBase64: string }

// One connection represents one user-selected tab. No remote debugging port,
// tab enumeration or general CDP relay is exposed to Lite.
export class EdgeTab implements WindowInput {
  readonly item: LiteAppWindow
  private sequence = 0
  private pending?: { id: number; finish(error?: Error): void }
  private frame?: (frame: Frame) => void
  private disconnect?: (error: Error) => void
  private timer: NodeJS.Timeout
  private closed = false

  constructor(private socket: WebSocket, title: string, private release: () => void) {
    const name = ('Edge · ' + title).replace(/[\p{Cc}]/gu, ' ').trim().slice(0, 256)
    this.item = { id: randomUUID(), name, kind: 'edge-tab' }
    this.timer = setTimeout(() => this.end(new Error('标签页配对已过期。')), 300_000)
    socket.on('close', () => this.end(new Error('Edge 标签页已断开。')))
    socket.on('error', () => this.end(new Error('Edge 扩展连接失败。')))
    socket.on('message', data => {
      if (this.closed) return
      try {
        const m = JSON.parse(data.toString())
        if (m.type === 'ping') return
        if (m.type === 'error') return this.end(new Error(String(m.message).slice(0, 300)))
        if (m.type === 'result' && this.pending && m.id === this.pending.id) {
          this.pending.finish(m.error ? new Error(String(m.error).slice(0, 300)) : undefined)
          return
        }
        if (m.type !== 'frame' || !this.frame || m.width > 1440 || m.height > 1000 ||
            typeof m.dataBase64 !== 'string' || !m.dataBase64.startsWith('/9j/')) throw new Error()
        this.timer.refresh()
        this.frame(m)
      } catch {
        this.end(new Error('Edge 扩展返回了无效数据。'))
      }
    })
    socket.send(JSON.stringify({ type: 'paired' }))
  }

  start(frame: (frame: Frame) => void, disconnect: (error: Error) => void) {
    if (this.closed || this.frame) throw new Error('请重新配对 Edge 标签页。')
    this.frame = frame
    this.disconnect = disconnect
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.end(new Error('等待 Edge 标签页画面超时。')), 15_000)
    this.socket.send(JSON.stringify({ type: 'start' }))
  }

  async send(tool: string, args: Record<string, unknown>, signal: AbortSignal, onDispatch?: () => void) {
    signal.throwIfAborted()
    if (!this.frame || this.closed || this.pending) throw new Error('Edge 标签页暂时无法接收操作。')
    const id = ++this.sequence
    await new Promise<void>((resolve, reject) => {
      const abort = () => this.socket.send(JSON.stringify({ type: 'cancel', id }))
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
      this.socket.send(JSON.stringify({ type: 'input', id, tool, args }))
      onDispatch?.()
    })
  }

  private end(error?: Error) {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    this.pending?.finish(error ?? new Error('Edge 标签页已停止。'))
    this.release()
    if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ type: 'stop' }))
      this.socket.close()
    }
    if (error) this.disconnect?.(error)
  }

  async close() { this.end() }
}

export class EdgePairing {
  private cancel?: () => void
  private paired?: EdgeTab
  private running?: EdgeTab

  list(): LiteAppWindow[] { return this.paired ? [this.paired.item] : [] }

  claim(token: string) {
    if (!this.paired || token !== this.paired.item.id) return
    this.running = this.paired
    this.paired = undefined
    return this.running
  }

  async prepare() {
    if (this.running) throw new Error('请先结束当前标签页任务。')
    this.cancel?.()
    void this.paired?.close()
    const secret = randomBytes(32).toString('base64url')
    const server = new WebSocketServer({
      host: '127.0.0.1', port: 0, path: '/edge', maxPayload: 4 * 1024 * 1024,
      verifyClient: ({ origin }: { origin: string }) => /^chrome-extension:\/\/[a-p]{32}$/.test(origin),
    })
    const expire = setTimeout(() => cancel(), 300_000)
    const cancel = (keep?: WebSocket) => {
      clearTimeout(expire)
      if (this.cancel === cancel) this.cancel = undefined
      for (const socket of server.clients) if (socket !== keep) socket.terminate()
      server.close()
    }
    this.cancel = cancel
    server.on('connection', socket => {
      socket.on('error', () => socket.terminate())
      const timeout = setTimeout(() => socket.terminate(), 5000)
      socket.once('close', () => clearTimeout(timeout))
      socket.once('message', data => {
        clearTimeout(timeout)
        try {
          const m = JSON.parse(data.toString())
          if (this.cancel !== cancel || m.type !== 'pair' || m.secret !== secret || typeof m.title !== 'string') {
            return socket.terminate()
          }
          cancel(socket)
          const tab = new EdgeTab(socket, m.title, () => {
            if (this.paired === tab) this.paired = undefined
            if (this.running === tab) this.running = undefined
          })
          this.paired = tab
        } catch { socket.terminate() }
      })
    })
    server.on('error', () => cancel())
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('无法创建 Edge 配对连接。')
    return address.port + '.' + secret
  }

  close() {
    this.cancel?.()
    void this.paired?.close()
    void this.running?.close()
  }
}
