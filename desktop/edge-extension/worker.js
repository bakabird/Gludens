import { dispatch } from './input.js'
import { installPairing } from './pairing.js'

const t = key => chrome.i18n.getMessage(key)
let current
let detached = Promise.resolve()
const targets = new Map()

function stop(session, reason) {
  if (session !== current) return
  current = undefined
  session.pending?.abort()
  if (reason && session.socket.readyState === WebSocket.OPEN) {
    session.socket.send(JSON.stringify({ type: 'error', run: session.run, message: t(reason) }))
  }
  if (session.attaching) {
    detached = session.attaching.then(() => chrome.debugger.detach(session.target)).catch(() => {})
  }
  void chrome.action.setBadgeText({ text: 'ON' })
}

function allowed(tab, origin) {
  return tab && !tab.incognito && !tab.discarded && [tab.url, tab.pendingUrl ?? tab.url].every(url =>
    /^https?:\/\//.test(url) && new URL(url).origin === origin)
}

async function check(session) {
  const tab = await chrome.tabs.get(session.target.tabId).catch(() => null)
  if (session !== current || !allowed(tab, session.origin)) {
    stop(session, 'changed')
    throw new Error('Disconnected')
  }
}

function command(session, method, params = {}) {
  if (session !== current || !session.attached) throw new Error('Disconnected')
  return chrome.debugger.sendCommand(session.target, method, params)
}

// CDP input uses CSS viewport coordinates. JPEGs are in physical pixels,
// including the browser zoom and system scaling of the selected display.
async function viewport(session) {
  await check(session)
  const { cssVisualViewport: view } = await command(session, 'Page.getLayoutMetrics')
  const { clientWidth: cssWidth, clientHeight: cssHeight } = view
  if (!(cssWidth > 0 && cssHeight > 0) || (session.size &&
    (cssWidth !== session.size.cssWidth || cssHeight !== session.size.cssHeight))) {
    stop(session, 'resized')
    throw new Error('Viewport changed')
  }
  return { cssWidth, cssHeight }
}

async function screenshot(session) {
  const css = await viewport(session)
  const { data } = await command(session, 'Page.captureScreenshot', {
    format: 'jpeg', quality: 84, fromSurface: true, captureBeyondViewport: false,
  })
  await check(session)
  const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) : Uint8Array.from(atob(data), c => c.charCodeAt(0))
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }))
  try {
    const scale = Math.min(1, 1440 / bitmap.width, 1000 / bitmap.height)
    const width = Math.round(bitmap.width * scale), height = Math.round(bitmap.height * scale)
    if (session.size && (width !== session.size.width || height !== session.size.height)) {
      stop(session, 'resized')
      return
    }
    let dataBase64 = data
    if (scale < 1) {
      const canvas = session.canvas ??= new OffscreenCanvas(width, height)
      canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height)
      const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.84 })
      dataBase64 = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(reader.error)
        reader.onload = () => resolve(reader.result.split(',')[1])
        reader.readAsDataURL(jpeg)
      })
    }
    if (session !== current) return
    session.size = { ...css, width, height }
    session.socket.send(JSON.stringify({ type: 'frame', run: session.run, width, height, dataBase64 }))
  } finally {
    bitmap.close()
  }
}

async function start(session) {
  await detached
  await check(session)
  session.attaching = chrome.debugger.attach(session.target, '1.3')
  await session.attaching
  if (session !== current) return
  session.attached = true
  await command(session, 'Page.enable')
  void chrome.action.setBadgeText({ text: 'REC' })
  // Let the debugger notification bar finish resizing the content viewport
  // before locking the screenshot grid for the lifetime of this task.
  await new Promise(resolve => setTimeout(resolve, 500))
  while (current === session) {
    const start = performance.now()
    if (session.socket.bufferedAmount < 512_000) await screenshot(session)
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 100 - performance.now() + start)))
  }
}

async function input(session, { id, tool, args }) {
  const reply = { type: 'result', run: session.run, id }
  const controller = new AbortController()
  session.pending = { id, abort: () => controller.abort() }
  try {
    await viewport(session)
    await dispatch(tool, args, session.size, (method, params) => command(session, method, params), controller.signal)
  } catch {
    reply.error = t('input')
  } finally {
    session.pending = undefined
  }
  if (session === current) session.socket.send(JSON.stringify(reply))
}

// Only titles, hosts and connection-local handles leave the extension.
// No debugger is attached until a specific handle is selected for a task.
async function list(socket, id) {
  const pages = await chrome.tabs.query({ windowType: 'normal' })
  if (socket.readyState !== WebSocket.OPEN) return
  const tabs = []
  const live = new Set()
  for (const tab of pages) {
    if (!Number.isInteger(tab.id) || !/^https?:\/\//.test(tab.url)) continue
    const { origin, host } = new URL(tab.url)
    if (!allowed(tab, origin)) continue
    live.add(tab.id)
    if (targets.get(tab.id)?.origin !== origin) {
      targets.set(tab.id, { token: crypto.randomUUID(), origin, target: { tabId: tab.id } })
    }
    const { token } = targets.get(tab.id)
    tabs.push({ token, title: (host + ' · ' + (tab.title || host)).slice(0, 240) })
  }
  for (const tabId of targets.keys()) if (!live.has(tabId)) targets.delete(tabId)
  socket.send(JSON.stringify({ type: 'tabs', id, tabs }))
}

function receive(socket, message) {
  const { type, run, id } = message
  if (type === 'list' && Number.isSafeInteger(id)) return list(socket, id)
  if (typeof run !== 'string' || !run) return
  if (type === 'start') {
    const target = Array.from(targets.values()).find(entry => entry.token === message.token)
    if (current || !target) {
      socket.send(JSON.stringify({ type: 'error', run, message: t('changed') }))
      return
    }
    const session = current = { ...target, run, socket }
    void start(session).catch(() => stop(session, session.attached ? 'capture' : 'detached'))
    return
  }
  if (current?.run !== run) return
  if (type === 'input' && current.size && !current.pending && Number.isSafeInteger(id)) {
    void input(current, message)
  } else if (type === 'cancel' && current.pending?.id === id) {
    current.pending?.abort()
  } else if (type === 'stop') stop(current)
}

installPairing({
  receive,
  running: () => current?.origin,
  disconnected() {
    targets.clear()
    if (current) stop(current)
  },
})

chrome.tabs.onRemoved.addListener(id => {
  targets.delete(id)
  if (current?.target.tabId === id) stop(current, 'changed')
})
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (targets.has(id) && !allowed(tab, targets.get(id).origin)) targets.delete(id)
  if (current?.target.tabId === id && !allowed(tab, current.origin)) stop(current, 'changed')
})
chrome.debugger.onDetach.addListener(target => {
  if (current?.attached && current.target.tabId === target.tabId) stop(current, 'detached')
})
chrome.debugger.onEvent.addListener((target, method, params) => {
  if (!current || current.target.tabId !== target.tabId || method !== 'Page.frameNavigated' || params.frame.parentId) return
  if (!allowed(params.frame, current.origin)) stop(current, 'changed')
})
