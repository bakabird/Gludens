import { describe, expect, it } from 'vitest'
import type { BrowserInputStep } from '@ludens/protocol/viewport'
import type { BrowserSessionDispatchMouseInput } from './browser-host.js'
import { playCuaGestures } from './cua-gestures.js'

function fixture() {
  const abort = new AbortController()
  const calls: { tool: string; args: Record<string, unknown> }[] = []
  const pointers: BrowserSessionDispatchMouseInput[] = []
  const taps: number[] = []
  const send = async (tool: string, args: Record<string, unknown>, dispatch?: () => void) => {
    calls.push({ tool, args })
    dispatch?.()
  }
  const run = (steps: BrowserInputStep[], execute = send) =>
    playCuaGestures(steps, abort.signal, execute, p => pointers.push(p), () => taps.push(calls.length))
  return { run, abort, calls, pointers, send, taps }
}

const down: BrowserInputStep = { atMs: 0, x: 20, y: 30, mouseButton: 'left', durationMs: 50 }

describe('CUA window gestures', () => {
  it('uses a stationary 150 ms Unity stroke and preserves longer holds', async () => {
    const f = fixture()
    await playCuaGestures([down, { ...down, atMs: 50, durationMs: 300 }], f.abort.signal,
      f.send, () => {}, () => {}, true)
    expect(f.calls).toEqual([150, 300].map(duration_ms => ({
      tool: 'drag', args: { from_x: 20, from_y: 30, to_x: 20, to_y: 30, button: 'left', steps: 10, duration_ms },
    })))
  })

  it('groups a sampled move and preserves explicit waits, clicks, keys and scrolls', async () => {
    const f = fixture()
    const started = performance.now()
    const result = await f.run([
      { x: 10, y: 10, atMs: 0 }, { x: 20, y: 30, atMs: 10 }, { ...down, atMs: 20 },
      { atMs: 90 }, { atMs: 90, keys: ['ArrowUp'], durationMs: 10 }, { atMs: 110, x: 50, y: 60, wheelY: -300 },
    ])
    expect(performance.now() - started).toBeGreaterThan(95)
    expect(result).toEqual({ ok: true, executedSteps: 6, cancelled: false })
    expect(f.calls).toEqual([
      { tool: 'hover', args: { x: 20, y: 30 } },
      { tool: 'click', args: { x: 20, y: 30, button: 'left' } },
      { tool: 'press_key', args: { key: 'up' } },
      { tool: 'scroll', args: { x: 50, y: 60, direction: 'up', amount: 3 } },
    ])
    expect(f.pointers.map(p => p.type)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased', 'mouseWheel'])
    expect(f.taps).toEqual([3])
  })

  it('delivers a complete circular stroke once, from the time of actual dispatch', async () => {
    const f = fixture()
    const path = [[20, 30], [30, 20], [40, 30], [30, 40], [20, 30]]
    const points = path.slice(1).map(([x, y], i) => ({ x, y, atMs: (i + 1) * 10 }))
    const result = await f.run([down, ...points], async (...args) => {
      expect(f.pointers).toEqual([])
      await f.send(...args)
      expect(f.pointers.map(p => p.type)).toEqual(['mousePressed'])
    })
    expect(result.executedSteps).toBe(5)
    expect(f.calls).toEqual([{ tool: 'drag', args: { button: 'left', path, duration_ms: 50 } }])
    expect(f.pointers.slice(0, -1).map(p => [p.x, p.y])).toEqual(path)
    expect(f.pointers.at(-1)).toMatchObject({ type: 'mouseReleased', x: 20, y: 30, buttons: 0 })
  })

  it('never emits an overlay before admission or after delivery fails', async () => {
    const f = fixture()
    await expect(f.run([down], async () => { throw new Error('no window') })).rejects.toThrow('no window')
    expect(f.pointers).toEqual([])
    await expect(f.run([down, { atMs: 10, x: 100, y: 120 }], async (...args) => {
      await f.send(...args)
      throw new Error('refused')
    })).rejects.toThrow('refused')
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(f.pointers.map(p => p.type)).toEqual(['mousePressed', 'mouseReleased'])
  })

  it('releases a held button on cancellation and drops the remaining steps', async () => {
    const f = fixture()
    const result = await f.run([{ ...down, durationMs: 500 }, { ...down, atMs: 600 }], async (...args) => {
      await f.send(...args)
      f.abort.abort()
    })
    expect(result.cancelled).toBe(true)
    expect(f.calls.map(c => c.args.hold)).toEqual(['down', 'up'])
    expect(f.pointers.map(p => p.type)).toEqual(['mousePressed', 'mouseReleased'])
  })

  it('aborts during a scheduled wait without dispatching', async () => {
    const f = fixture()
    const run = f.run([{ ...down, atMs: 1000 }])
    f.abort.abort()
    expect(await run).toEqual({ ok: true, executedSteps: 0, cancelled: true })
    expect(f.calls).toHaveLength(0)
  })

  it('validates the entire batch before sending it', async () => {
    const f = fixture()
    for (const keys of [['cmd+q'], ['w', 'd'], ['Control'], ['F1']]) {
      await expect(f.run([down, { atMs: 200, keys }])).rejects.toThrow()
    }
    await expect(f.run([down, { atMs: 10, keys: ['a'] }])).rejects.toThrow('Overlapping')
    await expect(f.run([{ ...down, durationMs: 11000 }, { x: 30, y: 40, atMs: 100 }])).rejects.toThrow('10 seconds')
    expect(f.calls).toHaveLength(0)
  })
})
