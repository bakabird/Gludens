import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppWindowRegistry } from './app-window.js'
import { EdgePairing } from './edge-tab.js'

const directories: string[] = []
afterEach(async () => {
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true })
})

// Exercise the actual child process boundary, including a successful exit with no stdout.
async function fixture(...responses: string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'lite-list-'))
  directories.push(dir)
  const queue = join(dir, 'responses.json')
  await writeFile(queue, JSON.stringify(responses))
  const script = `
    const fs = require('node:fs')
    const path = process.argv[1]
    const responses = JSON.parse(fs.readFileSync(path))
    const next = responses.shift()
    fs.writeFileSync(path, JSON.stringify(responses))
    if (next === undefined) process.exit(2)
    process.stdout.write(next)
  `
  const edge = new EdgePairing({ load: () => undefined, save() {}, clear() {} })
  const windows = new AppWindowRegistry({ file: process.execPath, args: ['-e', script, queue] }, bytes => bytes, undefined, edge)
  return { windows, edge, remaining: async () => JSON.parse(await readFile(queue, 'utf8')) }
}

const game = JSON.stringify([{ id: '908000:42', name: '微信读书' }])

it('requires Unity approval and interrupts the batch until a new focused frame arrives', async () => {
  const script = `
    if (process.argv[2] === 'list') console.log('${game}')
    else if (process.argv[2] === 'inspect') console.log('unity')
    else if (process.argv[2] === 'unity') {
      const frame = () => console.log(JSON.stringify({type:'frame',width:320,height:240,dataBase64:'YQ=='}))
      frame()
      console.log(JSON.stringify({type:'paused'}))
      const timer = setInterval(frame, 100)
      process.stdin.on('end', () => clearInterval(timer)).resume()
    }
  `
  const front = vi.fn(async () => {})
  const send = vi.fn()
  const registry = new AppWindowRegistry({ file: process.execPath, args: ['-e', script, 'helper'] },
    bytes => bytes, async (_id, _size, _signal, _fail, _provider, lost) => ({
      bringToFront: front, async close() {},
      async send(tool, args) { send(tool, args); lost!() },
    }))
  const [item] = await registry.list()
  const deny = vi.fn(async () => false)
  expect(await registry.prepare(item.id, deny)).toBeNull()
  expect(deny).toHaveBeenCalledWith(item.name, true)
  expect(front).not.toHaveBeenCalled()
  const approved = await registry.prepare(item.id, async () => true)
  const backend = await registry.open(approved!.id, 'session', 'host')
  try {
    expect(front).toHaveBeenCalledOnce()
    expect((await backend.describe()).paused).toBe(false)
    const resumed = Promise.withResolvers<void>()
    const transitions: boolean[] = []
    backend.onState(state => {
      transitions.push(!!state.paused)
      if (!state.paused) resumed.resolve()
    })
    const step = { atMs: 0, mouseButton: 'left' as const, x: 10, y: 20 }
    const result = await backend.play!([step, { ...step, atMs: 200 }], new AbortController().signal, () => {}, () => {})
    expect(result.cancelled).toBe(true)
    expect(send).toHaveBeenCalledExactlyOnceWith('drag', expect.objectContaining({ duration_ms: 150 }))
    await resumed.promise
    expect(transitions).toEqual([true, false])
    expect(front).toHaveBeenCalledOnce()
  } finally { await backend.close() }
})

it('asks only for risky windows, cancelling without changing the target', async () => {
  const { windows } = await fixture(game, 'false', 'true', 'true')
  const [item] = await windows.list()
  const confirm = vi.fn(async () => false)
  expect(await windows.prepare(item.id, confirm)).toEqual(item)
  expect(confirm).not.toHaveBeenCalled()
  expect(await windows.prepare(item.id, confirm)).toBeNull()
  expect(confirm).toHaveBeenCalledWith(item.name, false)
  const allowed = await windows.prepare(item.id, async () => true)
  expect(allowed?.id).not.toEqual(item.id)
  await expect(windows.open(item.id, 'session', 'host')).rejects.toThrow('过期')
})

it('consumes foreground approval once, after the first frame and before returning control', async () => {
  const script = `
    if (process.argv[2] === 'list') console.log('${game}')
    else if (process.argv[2] === 'inspect') console.log('true')
    else {
      console.log(JSON.stringify({type:'frame', width:320, height:240, dataBase64:'YQ=='}))
      process.stdin.resume()
    }
  `
  const bringToFront = vi.fn(async () => {})
  const registry = new AppWindowRegistry({ file: process.execPath, args: ['-e', script, 'helper'] },
    bytes => bytes, async () => ({ bringToFront, async send() {}, async close() {} }))
  const [item] = await registry.list()
  const allowed = await registry.prepare(item.id, async () => true)
  expect(bringToFront).not.toHaveBeenCalled()
  for (let n = 0; n < 2; n++) {
    const backend = await registry.open(allowed!.id, 'session', 'host')
    await backend.close()
    expect(bringToFront).toHaveBeenCalledOnce()
  }
})

it('suspends background input until a fresh frame from the same helper arrives', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lite-pause-'))
  directories.push(dir)
  const script = `
    const fs = require('node:fs')
    if (process.argv[2] === 'list') console.log('${game}')
    else {
      const emit = n => console.log(JSON.stringify({type:'frame', width:320, height:240, dataBase64:n}))
      emit('YQ==')
      let paused = false
      const timer = setInterval(() => {
        if (!paused && fs.existsSync(process.argv[1]+'/pause')) {
          paused = true
          console.log(JSON.stringify({type:'paused',message:'hidden'}))
        } else if (paused && fs.existsSync(process.argv[1]+'/resume')) {
          emit('Yg==')
          clearInterval(timer)
        }
      }, 20)
      process.stdin.resume().on('end', () => clearInterval(timer))
    }
  `
  const sent: string[] = []
  const dispatched = Promise.withResolvers<void>()
  const registry = new AppWindowRegistry({ file: process.execPath, args: ['-e', script, dir] },
    bytes => bytes, async () => ({
      async send(name, args, signal) {
        sent.push(name)
        if (args.text !== 'pending') return
        dispatched.resolve()
        await new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
      },
      async close() {},
    }))
  const [target] = await registry.list()
  const backend = await registry.open(target.id, 'session', 'host')
  try {
    const hidden = Promise.withResolvers<void>()
    const resumed = Promise.withResolvers<void>()
    backend.onState(state => (state.paused ? hidden : resumed).resolve())
    const interrupted = expect(backend.insertText('pending', () => {})).rejects.toThrow('hidden')
    await dispatched.promise
    await writeFile(join(dir, 'pause'), '')
    await hidden.promise
    await interrupted
    expect(await backend.describe()).toMatchObject({ connected: true, paused: true })
    await expect(backend.insertText('test', () => {})).rejects.toThrow('hidden')
    expect(sent).toEqual(['type_text'])
    await writeFile(join(dir, 'resume'), '')
    await resumed.promise
    expect(await backend.capture()).toMatchObject({ dataBase64: 'Yg==' })
    await backend.insertText('test', () => {})
    expect(sent).toEqual(['type_text', 'type_text'])
  } finally { await backend.close() }
})

describe('application window refresh', () => {
  it('keeps native modes separate and only queries tabs for browser lists', async () => {
    const native = JSON.stringify([
      { id: '908000:41', name: 'Editor — Firefox' },
      { id: '908000:42', name: 'Firefox', kind: 'browser-window' },
      { id: '908000:43', name: 'Edge', kind: 'edge-window' },
    ])
    const { windows, edge, remaining } = await fixture(native, native)
    const tab = { id: 'tab', name: 'Page', kind: 'edge-tab' as const }
    const list = vi.spyOn(edge, 'list').mockResolvedValue([tab])
    const apps = await windows.list('app')
    expect(apps).toEqual([{ name: 'Editor — Firefox', id: expect.any(String) }])
    expect(list).not.toHaveBeenCalled()
    const [browser, again] = await Promise.all([windows.list('browser'), windows.list('app')])
    expect(again).toEqual(apps)
    expect(browser).toEqual([
      tab,
      { id: expect.any(String), name: 'Firefox', kind: 'browser-window' },
      { id: expect.any(String), name: 'Edge', kind: 'edge-window' },
    ])
    expect(list).toHaveBeenCalledOnce()
    expect(await remaining()).toEqual([])
  })

  it('shares concurrent requests and retries an empty result only once', async () => {
    const { windows, remaining } = await fixture('', game)
    const a = windows.list()
    const b = windows.list()
    expect(a).toBe(b)
    expect(await a).toEqual([{ id: expect.any(String), name: '微信读书' }])
    expect(await remaining()).toEqual([])
  })

  it('recovers from truncated JSON and keeps the same selection after a failed refresh', async () => {
    const { windows, remaining } = await fixture(game, '[{"id":', '  ', '[', game)
    const original = await windows.list()
    await expect(windows.list()).rejects.toThrow('刷新窗口')
    expect(await windows.list()).toEqual(original)
    expect(await remaining()).toEqual([])
  })

  it('treats a real empty array as a successful refresh and retires old selections', async () => {
    const { windows } = await fixture(game, '[]', game)
    const [old] = await windows.list()
    expect(await windows.list()).toEqual([])
    await expect(windows.open(old.id, 's', 'h')).rejects.toThrow('过期')
    const [current] = await windows.list()
    expect(current.id).not.toEqual(old.id)
  })
})
