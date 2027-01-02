import { setTimeout as delay } from 'node:timers/promises'
import type { BrowserInputStep } from '@ludens/protocol/viewport'
import type { BrowserPlayResult, BrowserSessionDispatchMouseInput } from './browser-host.js'

type Send = (tool: string, args: Record<string, unknown>, onDispatch?: () => void) => Promise<void>
type Pointer = (input: BrowserSessionDispatchMouseInput) => void
type Sample = BrowserInputStep & { x: number; y: number }

function gameKey(key: string) {
  if (typeof key !== 'string' || !/^(?:[a-zA-Z0-9 ]|Arrow(?:Left|Right|Up|Down)|Space|Enter|Escape)$/.test(key)) {
    throw new Error('CUA only accepts individual game keys')
  }
  if (key === ' ') return 'space'
  if (key === 'Enter') return 'return'
  return key.replace(/^Arrow/, '').toLowerCase()
}

function isMove(s: BrowserInputStep): s is Sample {
  return s.x !== undefined && !s.mouseButton && !s.wheelX && !s.wheelY && !s.keys?.length
}

// Recover complete gestures from game-gestures.ts before issuing any input.
// Holding the button across individual MCP calls would distort the timing of a stroke.
function group(steps: BrowserInputStep[]) {
  const ordered = [...steps].sort((a, b) => a.atMs - b.atMs)
  for (const s of ordered) {
    const numbers = [s.atMs, s.durationMs ?? 0, s.x ?? 0, s.y ?? 0]
    if (!numbers.every(n => Number.isFinite(n) && n >= 0) || s.atMs + (s.durationMs ?? 0) > 20_000 ||
        s.dx !== undefined || s.dy !== undefined || (s.x === undefined) !== (s.y === undefined) ||
        (s.mouseButton && !['left', 'middle', 'right'].includes(s.mouseButton))) throw new Error('Invalid CUA gesture')
    if (s.keys?.length) {
      if (s.keys.length !== 1 || s.x !== undefined || s.mouseButton || s.wheelX || s.wheelY) throw new Error('CUA key chords are unsupported')
      gameKey(s.keys[0])
    }
    if ((s.mouseButton || s.wheelX || s.wheelY) && s.x === undefined) throw new Error('CUA requires absolute window coordinates')
    if ((s.wheelX && s.wheelY) || (s.mouseButton && (s.wheelX || s.wheelY)) ||
        ![s.wheelX ?? 0, s.wheelY ?? 0].every(Number.isFinite)) throw new Error('Unsupported CUA scroll')
  }
  const gestures = []
  for (let i = 0; i < ordered.length; i++) {
    let step = ordered[i]
    const moves: Sample[] = []
    const hold = step.durationMs ?? 40
    const start = i
    if (step.mouseButton) {
      while (ordered[i + 1] && ordered[i + 1].atMs < step.atMs + hold) {
        const move = ordered[++i]
        if (!isMove(move)) throw new Error('Overlapping CUA gestures are unsupported')
        moves.push(move)
      }
      if (moves.length && hold > 10_000) throw new Error('Split CUA drags into strokes of at most 10 seconds')
    } else if (isMove(step)) {
      // A hover accepts one point, not a path. Keep the endpoint of a sampled move.
      while (ordered[i + 1] && isMove(ordered[i + 1]) && ordered[i + 1].atMs - step.atMs <= 20) step = ordered[++i]
    }
    gestures.push({ step, moves, hold, count: i - start + 1 })
  }
  return gestures
}

async function stroke(start: Sample, moves: Sample[], hold: number, signal: AbortSignal, send: Send, pointer: Pointer, unity: boolean) {
  const { x, y, mouseButton: button } = start
  const buttons = button === 'left' ? 1 : button === 'right' ? 2 : 4
  let current = start
  let pressed = false
  let dispatchTime: number | undefined
  const timers: ReturnType<typeof setTimeout>[] = []
  function release() {
    for (const timer of timers) clearTimeout(timer)
    if (!pressed) return
    pressed = false
    pointer({ type: 'mouseReleased', x: current.x, y: current.y, button, buttons: 0 })
  }
  function dispatch() {
    signal.throwIfAborted()
    dispatchTime = performance.now()
    pressed = true
    pointer({ type: 'mousePressed', x, y, button, buttons })
    for (const m of moves) {
      timers.push(setTimeout(() => {
        current = m
        pointer({ type: 'mouseMoved', x: m.x, y: m.y, button, buttons })
      }, m.atMs - start.atMs))
    }
    timers.push(setTimeout(release, hold))
  }
  // The compiler encodes both clicks and stationary holds as one press with a duration.
  const longPress = !unity && !moves.length && hold > 200
  if (unity && !moves.length && hold <= 200) hold = 150
  signal.addEventListener('abort', release, { once: true })
  try {
    if (moves.length) {
      const samples = [start, ...moves]
      // CUA accepts up to 400 points. Preserve both endpoints and avoid lifting mid-circle.
      const size = Math.min(400, samples.length)
      const path = Array.from({ length: size }, (_, i) => {
        const m = samples[Math.round(i * (samples.length - 1) / (size - 1))]
        return [m.x, m.y]
      })
      await send('drag', { button, path, duration_ms: Math.round(hold) }, dispatch)
    } else if (unity) {
      // Unity can miss a same-frame click. Keep press and release in one CUA operation.
      await send('drag', { button, from_x: x, from_y: y, to_x: x, to_y: y, duration_ms: hold, steps: 10 }, dispatch)
    } else {
      await send('click', { x, y, button, ...(longPress && { hold: 'down' }) }, dispatch)
    }
    if (dispatchTime !== undefined) {
      const remaining = dispatchTime + hold - performance.now()
      if (remaining > 0) await delay(remaining, undefined, { signal })
    }
  } finally {
    signal.removeEventListener('abort', release)
    release()
    if (longPress && dispatchTime !== undefined) await send('click', { x, y, button, hold: 'up' })
  }
}

export async function playCuaGestures(
  steps: BrowserInputStep[], signal: AbortSignal, send: Send, pointer: Pointer, onKeyTap: () => void, unity = false,
): Promise<BrowserPlayResult> {
  let executedSteps = 0
  let lastEnd = 0
  try {
    signal.throwIfAborted()
    for (const { step, moves, hold, count } of group(steps)) {
      const { atMs, x, y, mouseButton, keys, wheelX, wheelY } = step
      if (atMs > lastEnd) await delay(atMs - lastEnd, undefined, { signal })
      signal.throwIfAborted()
      lastEnd = atMs
      if (keys?.length) {
        // press_key is a tap. Preserve the requested spacing, never synthesize a global hold.
        await send('press_key', { key: gameKey(keys[0]) }, onKeyTap)
        await delay(hold, undefined, { signal })
        lastEnd += hold
      } else if (x !== undefined && y !== undefined) {
        if (mouseButton) {
          await stroke({ ...step, x, y }, moves, hold, signal, send, pointer, unity)
          lastEnd += hold
        } else if (wheelX || wheelY) {
          const delta = wheelX || wheelY!
          const direction = wheelX ? (delta < 0 ? 'left' : 'right') : (delta < 0 ? 'up' : 'down')
          const amount = Math.min(50, Math.max(1, Math.round(Math.abs(delta) / 100)))
          await send('scroll', { x, y, direction, amount }, () => pointer({ type: 'mouseWheel', x, y, deltaX: wheelX, deltaY: wheelY }))
        } else {
          await send('hover', { x, y }, () => pointer({ type: 'mouseMoved', x, y, buttons: 0 }))
        }
      }
      signal.throwIfAborted()
      executedSteps += count
    }
  } catch (error) {
    if (!signal.aborted) throw error
  }
  return { ok: true, executedSteps, cancelled: signal.aborted }
}
