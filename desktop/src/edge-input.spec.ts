import { describe, expect, it, vi } from 'vitest'
import { dispatch } from '../edge-extension/input.js'

function fixture() {
  const controller = new AbortController()
  const send = vi.fn(async (_name: string, _params: object) => {})
  const size = { width: 1440, height: 700, cssWidth: 1826, cssHeight: 888 }
  const run = (tool: string, args: object) => dispatch(tool, args, size, send, controller.signal)
  return { controller, send, run }
}

describe('Edge tab input', () => {
  it('maps screenshot pixels to CSS coordinates for clicks, holds, hover and wheel', async () => {
    const { send, run } = fixture()
    const at = { x: 720, y: 350 }
    await run('hover', at)
    await run('click', { ...at, button: 'left' })
    await run('click', { ...at, button: 'left', hold: 'down' })
    await run('click', { ...at, button: 'left', hold: 'up' })
    await run('scroll', { ...at, amount: 3, direction: 'up' })
    expect(send.mock.calls.map(([, event]) => event)).toMatchObject([
      { type: 'mouseMoved' },
      { type: 'mousePressed', buttons: 1 }, { type: 'mouseReleased', buttons: 0 },
      { type: 'mousePressed', buttons: 1 }, { type: 'mouseReleased', buttons: 0 },
      { type: 'mouseWheel', deltaY: -300, deltaX: 0 },
    ])
    for (const [name, event] of send.mock.calls) {
      expect(name).toBe('Input.dispatchMouseEvent')
      expect(event).toMatchObject({ x: 913, y: 444 })
    }
  })

  it('restricts keystrokes to page events and passes text literally', async () => {
    const { send, run } = fixture()
    await run('press_key', { key: 'left', modifiers: 4 })
    await run('type_text', { text: '你好' })
    expect(send.mock.calls).toEqual([
      ['Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 }],
      ['Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 }],
      ['Input.insertText', { text: '你好' }],
    ])
  })

  it('releases a drag on cancellation without sending the remaining moves', async () => {
    const { send, run, controller } = fixture()
    const drag = run('drag', { path: [[0, 0], [100, 100]], duration_ms: 10000, button: 'left' })
    await new Promise(resolve => setTimeout(resolve, 10))
    controller.abort()
    await expect(drag).rejects.toThrow()
    expect(send.mock.calls.map(([, event]) => event)).toMatchObject([
      { type: 'mousePressed', x: 0, y: 0 }, { type: 'mouseReleased', x: 0, y: 0 },
    ])
  })

  it.each([
    ['Page.bringToFront', {}],
    ['Runtime.evaluate', { expression: '1' }],
    ['press_key', { key: 'Control' }],
    ['press_key', { key: 'F11' }],
    ['hover', { x: Infinity, y: 0 }],
    ['click', { button: 'left', x: 1440, y: 0 }],
    ['type_text', { text: '\n' }],
    ['type_text', { text: 'X'.repeat(129) }],
    ['scroll', { x: 1, y: 2, direction: 'left', amount: 51 }],
    ['drag', { button: 'left', duration_ms: 100, path: [[0, 0], [-1, 0]] }],
  ] as const)('rejects invalid %s before dispatch', async (tool, args) => {
    const { send, run } = fixture()
    await expect(run(tool, args)).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
  })
})
