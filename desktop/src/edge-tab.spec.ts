import { createHmac, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppWindowRegistry } from './app-window.js'
import { EdgePairing, type EdgeStore } from './edge-tab.js'

const origin = 'chrome-extension://' + 'b'.repeat(32)
let saved: ReturnType<EdgeStore['load']>
const store: EdgeStore = {
  load: () => saved,
  save: value => { saved = value },
  clear: () => { saved = undefined },
}
let edge: EdgePairing
beforeEach(() => { saved = undefined; edge = new EdgePairing(store) })
afterEach(() => edge.close())

async function connect(port: string | number, from = origin) {
  const client = new WebSocket('ws://127.0.0.1:' + port + '/edge', { origin: from })
  await once(client, 'open')
  return client
}

function send(client: WebSocket, message: object) {
  client.send(JSON.stringify(message))
}

async function message(client: WebSocket) {
  const [data] = await once(client, 'message')
  return JSON.parse(data.toString())
}

async function pair() {
  const [port, secret] = (await edge.prepare()).split('.')
  const client = await connect(port)
  send(client, { type: 'pair', secret })
  const reply = await message(client)
  expect(reply).toEqual({ type: 'paired', key: saved!.key })
  expect(reply.key).not.toBe(secret)
  return client
}

async function answerList(client: WebSocket, tabs = [{ token: 'one', title: 'Test\npage' }]) {
  const request = await message(client)
  expect(request.type).toBe('list')
  send(client, { type: 'tabs', id: request.id, tabs })
}

it('rejects ordinary web origins, invalid codes and a second pairing', async () => {
  const [port] = (await edge.prepare()).split('.')
  await expect(connect(port, 'https://example.com')).rejects.toThrow('401')
  const invalid = await connect(port)
  send(invalid, { type: 'pair', secret: 'x'.repeat(43) })
  await once(invalid, 'close')
  expect(edge.status()).toBe('unpaired')
  expect(await edge.list()).toEqual([])
  await pair()
  await expect(edge.prepare()).rejects.toThrow('取消')
})

it('selects different tabs over one connection and ignores late frames from the previous task', async () => {
  const client = await pair()
  const cua = vi.fn()
  const native = JSON.stringify([{ id: '90000:99', name: 'Edge', kind: 'edge-window' }])
  const registry = new AppWindowRegistry({ file: process.execPath, args: ['-e', 'console.log(' + JSON.stringify(native) + ')'] },
    jpeg => jpeg, cua, edge)
  const rows = registry.list()
  await answerList(client, [{ token: 'one', title: 'Test\npage' }, { token: 'two', title: 'Test page' }])
  const [first, second, other] = await rows
  expect(first).toMatchObject({ name: 'Test page', kind: 'edge-tab' })
  expect(second.id).not.toBe(first.id)
  expect(other.kind).toBe('edge-window')
  let previous = ''
  for (const [tab, token] of [[first, 'one'], [second, 'two']] as const) {
    const pending = registry.open(tab.id, 'session', 'host')
    const start = await message(client)
    expect(start).toMatchObject({ type: 'start', token })
    const { run } = start
    expect(run).not.toBe(previous)
    const frame = { type: 'frame', width: 800, height: 600, dataBase64: '/9j/AA==' }
    send(client, { ...frame, run: previous, width: 100 })
    send(client, { ...frame, run })
    const backend = await pending
    expect(await backend.capture()).toMatchObject({ width: 800, height: 600 })
    await expect(registry.open(other.id, 'other', 'host')).rejects.toThrow('运行')
    const sent = backend.insertText('hello', () => {})
    const input = await message(client)
    expect(input).toMatchObject({ type: 'input', run, tool: 'type_text', args: { text: 'hello' } })
    send(client, { type: 'result', run, id: input.id })
    await sent
    await backend.close()
    expect(await message(client)).toEqual({ type: 'stop', run })
    expect(edge.status()).toBe('connected')
    previous = run
  }
  expect(cua).not.toHaveBeenCalled()
  const refresh = edge.list()
  await answerList(client)
  expect((await refresh)[0].id).toBe(first.id)
  expect(edge.claim(second.id)).toBeUndefined()
})

it('restores the local pairing, authenticates both peers, and revokes access', async () => {
  const client = await pair()
  const { port, key } = saved!
  const closed = once(client, 'close')
  edge.close()
  await closed
  edge = new EdgePairing(store)
  await edge.restore()
  expect(edge.status()).toBe('offline')
  const bad = await connect(port)
  send(bad, { type: 'hello', nonce: randomBytes(32).toString('base64url') })
  await message(bad)
  send(bad, { type: 'auth', proof: 'x'.repeat(43) })
  await once(bad, 'close')
  expect(edge.status()).toBe('offline')
  const next = await connect(port)
  const nonce = randomBytes(32).toString('base64url')
  send(next, { type: 'hello', nonce })
  const challenge = await message(next)
  const sign = (role: string) => createHmac('sha256', key)
    .update([role, nonce, challenge.nonce].join('.')).digest('base64url')
  expect(challenge.proof).toBe(sign('server'))
  send(next, { type: 'auth', proof: sign('client') })
  expect(await message(next)).toEqual({ type: 'paired' })
  expect(edge.status()).toBe('connected')
  edge.forget()
  expect(await message(next)).toEqual({ type: 'revoked' })
  expect(saved).toBeUndefined()
  expect(edge.status()).toBe('unpaired')
})

it('drops tab handles on disconnect but retains the pairing until revoked', async () => {
  const client = await pair()
  const registry = new AppWindowRegistry(undefined, jpeg => jpeg, undefined, edge)
  const rows = registry.list()
  await answerList(client)
  const [tab] = await rows
  const ready = registry.open(tab.id, 'session', 'host')
  await message(client)
  client.close()
  await expect(ready).rejects.toThrow('断开')
  await expect(registry.open(tab.id, 'again', 'host')).rejects.toThrow('过期')
  expect(edge.status()).toBe('offline')
  edge.forget()
  expect(saved).toBeUndefined()
})

it('cancels an in-flight tab listing when unpaired from the extension', async () => {
  const client = await pair()
  const list = edge.list()
  await message(client)
  send(client, { type: 'revoke' })
  expect(await list).toEqual([])
  expect(saved).toBeUndefined()
  expect(edge.status()).toBe('unpaired')
})
