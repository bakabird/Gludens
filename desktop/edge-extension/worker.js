import { dispatch } from './input.js'

const t = key => chrome.i18n.getMessage(key)
let current
let lastError = ''

function status() {
  return current
    ? { origin: current.origin, message: t(current.started ? 'running' : 'paired') }
    : { message: lastError }
}

function stop(session, reason) {
  if (session !== current) return
  const { socket, target } = session
  current = undefined
  session.pending?.abort()
  lastError = reason ? t(reason) : ''
  clearTimeout(session.timeout)
  clearInterval(session.ping)
  if (socket.readyState === WebSocket.OPEN && reason) socket.send(JSON.stringify({ type: 'error', message: lastError }))
  socket.close()
  if (session.attached) void chrome.debugger.detach(target).catch(() => {})
  void chrome.action.setBadgeText({ text: '' })
  session.respond?.(status())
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
    session.socket.send(JSON.stringify({ type: 'frame', width, height, dataBase64 }))
  } finally {
    bitmap.close()
  }
}

async function start(session) {
  session.started = true
  await check(session)
  await chrome.debugger.attach(session.target, '1.3')
  if (session !== current) {
    await chrome.debugger.detach(session.target)
    return
  }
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
  const reply = { type: 'result', id }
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

function receive(session, data) {
  if (current !== session) return
  const message = JSON.parse(data)
  if (message.type === 'paired' && session.respond) {
    clearTimeout(session.timeout)
    session.respond(status())
    session.respond = null
    session.ping = setInterval(() => session.socket.send('{"type":"ping"}'), 20_000)
    void chrome.action.setBadgeText({ text: 'ON' })
  } else if (message.type === 'start' && !session.started && !session.respond) {
    void start(session).catch(() => stop(session, session.attached ? 'capture' : 'detached'))
  } else if (message.type === 'input' && session.size && !session.pending && Number.isSafeInteger(message.id)) {
    void input(session, message)
  } else if (message.type === 'cancel') {
    if (session.pending && session.pending.id === message.id) session.pending.abort()
  } else if (message.type === 'stop') stop(session)
  else if (message.type !== 'pong') stop(session, 'failed')
}

async function connect({ tabId, origin, code }, respond) {
  const parts = /^([1-9]\d{0,4})\.([a-zA-Z0-9_-]{43})$/.exec(code)
  if (!parts || Number(parts[1]) > 65535) return respond({ message: t('invalid') })
  const tab = await chrome.tabs.get(tabId)
  if (!tab.active || !allowed(tab, origin)) return respond({ message: t('unsupported') })
  if (current) return respond(status())
  const socket = new WebSocket('ws://127.0.0.1:' + parts[1] + '/edge')
  const session = current = { target: { tabId }, origin, socket, respond }
  session.timeout = setTimeout(() => stop(session, 'failed'), 8000)
  socket.onopen = () => {
    socket.send(JSON.stringify({ type: 'pair', secret: parts[2], title: tab.title || origin }))
    socket.onopen = null
  }
  socket.onmessage = event => {
    try { receive(session, event.data) } catch { stop(session, 'failed') }
  }
  socket.onclose = socket.onerror = () => stop(session, 'failed')
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.url !== chrome.runtime.getURL('popup.html')) return
  if (message.type === 'connect') {
    void connect(message, respond).catch(() => respond({ message: t('failed') }))
    return true
  }
  if (message.type === 'disconnect' && current) stop(current)
  respond(status())
})
chrome.tabs.onRemoved.addListener(id => {
  if (current?.target.tabId === id) stop(current, 'changed')
})
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (current?.target.tabId === id && !allowed(tab, current.origin)) stop(current, 'changed')
})
chrome.debugger.onDetach.addListener(target => {
  if (current && current.target.tabId === target.tabId) stop(current, 'detached')
})
chrome.debugger.onEvent.addListener((target, method, params) => {
  if (!current || current.target.tabId !== target.tabId || method !== 'Page.frameNavigated' || params.frame.parentId) return
  if (!allowed(params.frame, current.origin)) stop(current, 'changed')
})
