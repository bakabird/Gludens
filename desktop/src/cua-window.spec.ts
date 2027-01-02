import { describe, expect, it, vi } from 'vitest'
import { openCuaWindow } from './cua-window.js'

function fixture() {
  const target = { pid: 800, window_id: 27 }
  const size = { width: 800, height: 500 }
  const frame = { ...target, screenshot_frame_valid: true, screenshot_width: 1600, screenshot_height: 1000 }
  let seq = 0
  const read = vi.fn(async () => ({
    status: 'completed', result: { structuredContent: { ...frame, capture_id: 'frame-' + ++seq } },
  }))
  const click = vi.fn(async () => ({ status: 'completed', stderr: '', result: {} }))
  const front = vi.fn(async () => ({ status: 'completed',
    result: { structuredContent: { pid: 800, activated: true, front_window_id: 27 } } }))
  const release = vi.fn()
  const close = vi.fn()
  const delivery = ['background', 'foreground']
  const connect = vi.fn(async () => ({
    onDisconnect: vi.fn(), close,
    capabilities: { controllers: [
      { tool: { name: 'bring_to_front' }, execute: front },
      { tool: { name: 'get_window_state' }, execute: read, release },
      { tool: { name: 'click', inputSchema: { properties: { delivery_mode: { enum: delivery } } } }, execute: click },
    ] },
  }))
  const abort = new AbortController()
  return { target, size, frame, click, front, read, release, close, delivery, connect, abort,
    open: () => openCuaWindow('800:27', size, abort.signal, vi.fn(), connect as never) }
}

describe('CUA background window', () => {
  it('only activates the exact verified target on explicit request', async () => {
    const f = fixture()
    const input = await f.open()
    expect(f.front).not.toHaveBeenCalled()
    await input.bringToFront!(f.abort.signal)
    expect(f.front).toHaveBeenCalledWith(f.target, expect.anything())
    f.front.mockResolvedValueOnce({ status: 'completed',
      result: { structuredContent: { pid: 800, activated: true, front_window_id: 28 } } })
    await expect(input.bringToFront!(f.abort.signal)).rejects.toThrow('前置')
    await input.close()
  })
  it('binds each pixel command to a new capture and the original recording grid', async () => {
    const f = fixture()
    const input = await f.open()
    const args = { x: 20, y: 320 }
    for (const id of ['frame-2', 'frame-3']) {
      await input.send('click', args, f.abort.signal)
      expect(f.click).toHaveBeenLastCalledWith({
        ...f.target, ...args, capture_id: id, coordinate_space: f.size, delivery_mode: 'background',
      }, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    }
    expect(f.read).toHaveBeenCalledTimes(3)
    await Promise.all([input.close(), input.close()])
    expect(f.close).toHaveBeenCalledOnce()
    expect(f.release).toHaveBeenCalledOnce()
  })

  it('does not retry in the foreground or expose other MCP tools', async () => {
    const f = fixture()
    const input = await f.open()
    f.click.mockResolvedValueOnce({ status: 'failed', stderr: 'background_unavailable', result: {} })
    await expect(input.send('click', { x: 10, y: 90 }, f.abort.signal)).rejects.toThrow('background_unavailable')
    f.delivery.shift()
    await expect(input.send('click', {}, f.abort.signal)).rejects.toThrow('后台')
    await expect(input.send('bring_to_front', {}, f.abort.signal)).rejects.toThrow()
    expect(f.click).toHaveBeenCalledOnce()
    await input.close()
  })

  it.each([{ window_id: 28 }, { pid: 810 }, { screenshot_frame_valid: false }, { screenshot_height: 600 }])(
    'blocks unverified captures %j before input', async change => {
      const f = fixture()
      const input = await f.open()
      Object.assign(f.frame, change)
      const onDispatch = vi.fn()
      await expect(input.send('click', { x: 20, y: 50 }, f.abort.signal, onDispatch)).rejects.toThrow()
      expect(f.click).not.toHaveBeenCalled()
      expect(onDispatch).not.toHaveBeenCalled()
      await input.close()
    },
  )
})
