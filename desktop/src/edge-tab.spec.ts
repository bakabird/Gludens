import { once } from 'node:events'
import { WebSocket } from 'ws'
import { afterEach, expect, it, vi } from 'vitest'
import { AppWindowRegistry } from './app-window.js'
import { EdgePairing } from './edge-tab.js'

const edge = new EdgePairing()
const origin = 'chrome-extension://' + 'b'.repeat(32)
afterEach(() => edge.close())

async function connect(code: string, key?: string) {
  const [port, secret] = code.split('.')
  const client = new WebSocket('ws://127.0.0.1:' + port + '/edge', { origin })
  await once(client, 'open')
  client.send(JSON.stringify({ type: 'pair', secret: key ?? secret, title: 'Test\npage' }))
  return client
}

async function message(client: WebSocket) {
  const [data] = await once(client, 'message')
  return JSON.parse(data.toString())
}

it('rejects ordinary web origins and invalid pairing codes', async () => {
  const code = await edge.prepare()
  const web = new WebSocket('ws://127.0.0.1:' + code.split('.')[0] + '/edge', { origin: 'https://example.com' })
  const [error] = await once(web, 'error')
  expect(error.message).toContain('401')
  const invalid = await connect(code, 'wrong')
  await once(invalid, 'close')
  expect(edge.list()).toEqual([])
})

it('routes capture and gestures to a single paired tab without invoking CUA', async () => {
  const client = await connect(await edge.prepare())
  expect(await message(client)).toEqual({ type: 'paired' })
  const cua = vi.fn()
  const native = JSON.stringify([{ id: '90000:99', name: 'Edge', kind: 'edge-window' }])
  const registry = new AppWindowRegistry({ file: process.execPath, args: ['-e', 'console.log(' + JSON.stringify(native) + ')'] },
    jpeg => jpeg, cua, edge)
  const [tab, other] = await registry.list()
  expect(tab).toMatchObject({ name: 'Edge · Test page', kind: 'edge-tab' })
  expect(other.kind).toBe('edge-window')
  expect(tab.id).not.toBe(other.id)
  const start = message(client)
  const pending = registry.open(tab.id, 'session', 'host')
  expect(await start).toEqual({ type: 'start' })
  client.send(JSON.stringify({ type: 'frame', width: 800, height: 600, dataBase64: '/9j/AA==' }))
  const backend = await pending
  expect(edge.list()).toEqual([])
  expect(await backend.capture()).toMatchObject({ width: 800, height: 600, dataBase64: '/9j/AA==' })
  await expect(registry.open(other.id, 'other', 'host')).rejects.toThrow('运行')
  const request = message(client)
  const sent = backend.insertText('hello', () => {})
  const input = await request
  expect(input).toMatchObject({ type: 'input', tool: 'type_text', args: { text: 'hello' } })
  client.send(JSON.stringify({ type: 'result', id: input.id }))
  await sent
  const stop = message(client)
  await backend.close()
  expect(await stop).toEqual({ type: 'stop' })
  await expect(registry.open(tab.id, 'again', 'host')).rejects.toThrow('过期')
  expect(cua).not.toHaveBeenCalled()
})

it('releases the task when the extension disconnects during startup', async () => {
  const client = await connect(await edge.prepare())
  await message(client)
  const registry = new AppWindowRegistry(undefined, jpeg => jpeg, undefined, edge)
  const [tab] = await registry.list()
  const ready = registry.open(tab.id, 'session', 'host')
  await message(client)
  client.close()
  await expect(ready).rejects.toThrow('断开')
  await expect(registry.open(tab.id, 'again', 'host')).rejects.toThrow('过期')
})
