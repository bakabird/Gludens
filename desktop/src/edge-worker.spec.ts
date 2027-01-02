import { createHmac, randomBytes } from 'node:crypto'
import { afterEach, it, expect, vi } from 'vitest'

const key = randomBytes(32).toString('base64url')
const secret = randomBytes(32).toString('base64url')
const port = 38412
const event = () => ({ addListener: vi.fn() })

async function worker(paired = false) {
  const page = { id: 7, url: 'https://site.test/private/path', title: 'game' }
  const local = {
    setAccessLevel: vi.fn(),
    get: vi.fn(async () => ({ pairing: paired ? { key, port } : undefined })),
    set: vi.fn(), remove: vi.fn(),
  }
  const runtime = { onStartup: event(), onMessage: event(), getURL: (path: string) => path }
  const tabs = {
    onRemoved: event(), onUpdated: event(),
    query: vi.fn(async () => [
      page, { ...page, id: 8, incognito: true }, { ...page, id: 9, discarded: true },
      { ...page, id: 10, url: 'edge://extensions/' },
    ]),
    get: vi.fn(async () => page),
  }
  const debug = { onDetach: event(), onEvent: event(), attach: vi.fn(async () => {}), detach: vi.fn(), sendCommand: vi.fn() }
  vi.stubGlobal('chrome', {
    runtime, tabs, debugger: debug, storage: { local }, i18n: { getMessage: (key: string) => key },
    alarms: { onAlarm: event(), get: vi.fn(), create: vi.fn(), clear: vi.fn() }, action: { setBadgeText: vi.fn() },
  })
  const send = vi.fn(), close = vi.fn()
  let socket: any
  vi.stubGlobal('WebSocket', class {
    static OPEN = 1
    readyState = 1
    send = send
    close = close
    constructor() { socket = this }
  })
  vi.resetModules()
  await import('../edge-extension/worker.js')
  const popup = (type: string) => new Promise<any>(resolve =>
    runtime.onMessage.addListener.mock.calls[0][0]({ type, code: port + '.' + secret }, { url: 'popup.html' }, resolve))
  const tick = () => new Promise<void>(resolve => setImmediate(resolve))
  const deliver = async (data: object) => {
    socket.onmessage({ data: JSON.stringify(data) })
    await tick()
  }
  await tick()
  if (!paired) void popup('connect')
  await tick()
  socket.onopen()
  const last = () => JSON.parse(send.mock.calls.at(-1)![0])
  return { popup, deliver, last, local, close, socket, page, debug, tabs }
}

afterEach(() => vi.unstubAllGlobals())

it('lists eligible tabs only on demand and reuses one pairing for separate tasks', async () => {
  const w = await worker()
  expect(w.last()).toEqual({ type: 'pair', secret })
  await w.deliver({ type: 'paired', key })
  expect(w.local.setAccessLevel).toHaveBeenCalledWith({ accessLevel: 'TRUSTED_CONTEXTS' })
  expect(w.local.set).toHaveBeenCalledWith({ pairing: { port, key } })
  expect(w.tabs.query).not.toHaveBeenCalled()
  await w.deliver({ type: 'list', id: 1 })
  const [tab] = w.last().tabs
  expect(w.last()).toEqual({ type: 'tabs', id: 1, tabs: [{ token: expect.any(String), title: 'site.test · game' }] })
  expect(w.debug.attach).not.toHaveBeenCalled()
  await w.deliver({ type: 'start', run: 'A', token: tab.token })
  await w.deliver({ type: 'stop', run: 'A' })
  await w.deliver({ type: 'list', id: 2 })
  expect(w.last().tabs[0]).toEqual(tab)
  await w.deliver({ type: 'start', run: 'B', token: tab.token })
  await w.deliver({ type: 'stop', run: 'A' })
  expect(w.debug.attach).toHaveBeenCalledTimes(2)
  expect(w.debug.detach).toHaveBeenCalledOnce()
  expect(w.close).not.toHaveBeenCalled()
  await w.deliver({ type: 'stop', run: 'B' })
  w.page.url = 'https://elsewhere.test/'
  await w.deliver({ type: 'start', run: 'C', token: tab.token })
  expect(w.last()).toMatchObject({ type: 'error', run: 'C' })
  expect(w.debug.attach).toHaveBeenCalledTimes(2)
  await w.popup('disconnect')
  expect(w.last()).toEqual({ type: 'revoke' })
  expect(w.local.remove).toHaveBeenCalledWith('pairing')
})

it('authenticates on restart and clears pairing on desktop revocation', async () => {
  const w = await worker(true)
  const hello = w.last()
  expect(hello).toEqual({ type: 'hello', nonce: expect.stringMatching(/^[\w-]{43}$/) })
  const nonce = randomBytes(32).toString('base64url')
  const proof = (role: string) => createHmac('sha256', key).update([role, hello.nonce, nonce].join('.')).digest('base64url')
  await w.deliver({ type: 'challenge', nonce, proof: proof('server') })
  await vi.waitFor(() => expect(w.last()).toEqual({ type: 'auth', proof: proof('client') }))
  await w.deliver({ type: 'paired' })
  expect((await w.popup('status')).connected).toBe(true)
  await w.deliver({ type: 'revoked' })
  expect(w.local.remove).toHaveBeenCalledWith('pairing')
  expect((await w.popup('status')).paired).toBe(false)
})

it('refuses invalid server proofs and can unpair offline', async () => {
  const w = await worker(true)
  await w.deliver({ type: 'challenge', nonce: key, proof: secret })
  await vi.waitFor(() => expect(w.close).toHaveBeenCalled())
  expect(w.last().type).toBe('hello')
  expect((await w.popup('disconnect')).paired).toBe(false)
  expect(w.local.remove).toHaveBeenCalledWith('pairing')
})
