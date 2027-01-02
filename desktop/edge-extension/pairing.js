const t = key => chrome.i18n.getMessage(key)
const tokenPattern = /^[A-Za-z0-9_-]{43}$/
const encoder = new TextEncoder()
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
const retryAlarm = 'reconnect'

async function prove(key, client, { nonce, proof }) {
  if (!tokenPattern.test(nonce) || !tokenPattern.test(proof)) throw new Error('Invalid challenge')
  const hmac = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
  const bytes = Uint8Array.from(atob(proof.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
  const pair = client + '.' + nonce
  if (!await crypto.subtle.verify('HMAC', hmac, bytes, encoder.encode('server.' + pair))) throw new Error('Unknown peer')
  return base64url(new Uint8Array(await crypto.subtle.sign('HMAC', hmac, encoder.encode('client.' + pair))))
}

// A worker restart loses sockets and tab handles. Only the local port and
// pairing key persist. Never offer the key to a process reusing the port.
export function installPairing({ receive, disconnected, running }) {
  let credentials, connection, retry, attempts = 0
  let error = ''
  const ready = (async () => {
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
    credentials = (await chrome.storage.local.get('pairing')).pairing
    if (credentials) {
      await schedule()
      reconnect()
    }
  })()

  async function schedule() {
    if (!await chrome.alarms.get(retryAlarm)) await chrome.alarms.create(retryAlarm, { periodInMinutes: 1 })
  }

  function status() {
    const origin = running()
    const connected = connection?.state === 'ready'
    const connecting = !!connection && !connected
    const message = origin ? t('running') : connected ? t('paired') : connecting ? t('connecting') : credentials ? t('offline') : error
    return { origin, message, connected, connecting, paired: !!credentials }
  }

  function close(peer) {
    if (connection !== peer) return
    connection = undefined
    clearTimeout(peer.timeout)
    clearInterval(peer.ping)
    peer.socket.close()
    disconnected()
    void chrome.action.setBadgeText({ text: '' })
    if (credentials) {
      // Cover quick app restarts; the alarm also wakes a suspended worker.
      if (attempts < 4) retry = setTimeout(reconnect, 1000 * 2 ** attempts++)
    } else if (peer.respond) {
      error = t('failed')
      peer.respond(status())
    }
  }

  async function forget() {
    credentials = undefined
    clearTimeout(retry)
    if (connection) close(connection)
    error = ''
    await Promise.all([chrome.storage.local.remove('pairing'), chrome.alarms.clear(retryAlarm)])
  }

  async function handle(peer, message) {
    if (connection !== peer) return
    if (peer.state === 'challenge' && message.type === 'challenge') {
      const proof = await prove(credentials.key, peer.nonce, message)
      if (connection !== peer) return
      peer.state = 'auth'
      peer.socket.send(JSON.stringify({ type: 'auth', proof }))
    } else if (message.type === 'paired' && (peer.state === 'pair' || peer.state === 'auth')) {
      if (peer.state === 'pair') {
        if (!tokenPattern.test(message.key)) throw new Error('Invalid pairing')
        const record = { key: message.key, port: peer.port }
        await schedule()
        if (connection !== peer) return
        await chrome.storage.local.set({ pairing: record })
        if (connection !== peer) return
        credentials = record
      }
      clearTimeout(peer.timeout)
      peer.state = 'ready'
      attempts = 0
      peer.respond?.(status())
      peer.respond = null
      peer.ping = setInterval(() => peer.socket.send('{"type":"ping"}'), 20_000)
      void chrome.action.setBadgeText({ text: 'ON' })
    } else if (peer.state === 'ready') {
      if (message.type === 'revoked') return forget()
      return receive(peer.socket, message)
    } else close(peer)
  }

  function open(port, secret, respond) {
    clearTimeout(retry)
    const socket = new WebSocket('ws://127.0.0.1:' + port + '/edge')
    const peer = connection = { port, socket, respond, state: secret ? 'pair' : 'challenge' }
    peer.timeout = setTimeout(() => close(peer), 8000)
    socket.onopen = () => {
      peer.nonce = base64url(crypto.getRandomValues(new Uint8Array(32)))
      socket.send(JSON.stringify(secret ? { type: 'pair', secret } : { type: 'hello', nonce: peer.nonce }))
      socket.onopen = null
    }
    // Serialize the handshake, including persistence, before handling a list request.
    let queue = Promise.resolve()
    socket.onmessage = event => {
      queue = queue.then(() => handle(peer, JSON.parse(event.data))).catch(() => close(peer))
    }
    socket.onerror = socket.onclose = () => close(peer)
  }

  function reconnect() {
    if (credentials && !connection) open(credentials.port)
  }

  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === retryAlarm) void ready.then(reconnect)
  })
  chrome.runtime.onStartup.addListener(() => { void ready.then(reconnect) })
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.url !== chrome.runtime.getURL('popup.html')) return
    ready.then(async () => {
      if (message.type === 'connect' && !credentials && !connection) {
        const parts = /^([1-9]\d{0,4})\.([a-zA-Z0-9_-]{43})$/.exec(message.code)
        if (!parts || Number(parts[1]) > 65535) error = t('invalid')
        else return open(Number(parts[1]), parts[2], respond)
      }
      if (message.type === 'disconnect') {
        if (connection?.state === 'ready') connection.socket.send('{"type":"revoke"}')
        await forget()
      }
      if (message.type === 'reconnect') reconnect()
      respond(status())
    }).catch(() => respond({ ...status(), message: t('failed') }))
    return true
  })
}
