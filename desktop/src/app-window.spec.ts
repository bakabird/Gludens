import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppWindowRegistry } from './app-window.js'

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
  const windows = new AppWindowRegistry({ file: process.execPath, args: ['-e', script, queue] }, bytes => bytes)
  return { windows, remaining: async () => JSON.parse(await readFile(queue, 'utf8')) }
}

const game = JSON.stringify([{ id: '908000:42', name: '微信读书' }])

describe('application window refresh', () => {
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
