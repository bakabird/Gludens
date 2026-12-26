import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type { WebContents } from 'electron'

/**
 * A trusted, empty renderer is the only party allowed to request the game tab.
 * Its in-memory session is never shared with the target or with the console.
 */
export async function startBrowserAudio(
  target: WebContents,
  onSamples: (timestampMs: number, pcm: Buffer) => void,
  onError: (error: Error) => void,
): Promise<{ sampleRate: number; stop: () => void }> {
  const { BrowserWindow } = await import('electron')
  const win = new BrowserWindow({
    show: false, focusable: false, skipTaskbar: true, width: 1, height: 1,
    webPreferences: {
      partition: 'ludens-audio-' + randomUUID(), sandbox: true, contextIsolation: true,
      nodeIntegration: false, backgroundThrottling: false,
      preload: fileURLToPath(new URL('./browser-audio-preload.cjs', import.meta.url)),
    },
  })
  const helper = win.webContents
  const session = helper.session
  let stopped = false
  let granted = false
  const stop = () => {
    if (stopped) return
    stopped = true
    session.setDisplayMediaRequestHandler(null)
    if (!win.isDestroyed()) win.destroy()
  }
  const fail = (message: string) => {
    if (stopped) return
    stop()
    onError(new Error(message))
  }
  helper.setWindowOpenHandler(() => ({ action: 'deny' }))
  helper.on('will-navigate', event => event.preventDefault())
  helper.on('render-process-gone', () => fail('Game audio capture process ended'))
  win.on('closed', () => fail('Game audio capture window closed'))
  session.setDisplayMediaRequestHandler((request, grant) => {
    if (stopped || granted || target.isDestroyed() || request.frame !== helper.mainFrame || !request.audioRequested) {
      grant({})
      return
    }
    granted = true
    const frame = target.mainFrame
    grant({ video: frame, audio: frame, enableLocalEcho: true })
  }, { useSystemPicker: false })
  helper.ipc.on('game-audio:pcm', (event, at: number, samples: Int16Array) => {
    if (stopped || event.senderFrame !== helper.mainFrame || !Number.isFinite(at) ||
      !(samples instanceof Int16Array) || samples.length % 2 || samples.byteLength > 65536) return
    onSamples(at, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength))
  })
  helper.ipc.on('game-audio:error', (_event, reason: string) => fail('Game audio capture failed: ' + reason))
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const start = async () => {
      await helper.loadFile(fileURLToPath(new URL('./browser-audio.html', import.meta.url)))
      return await helper.executeJavaScript('window.captureGameAudio()', true) as number
    }
    const sampleRate = await Promise.race([
      start(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Timed out opening the game audio track')), 8000)
      }),
    ])
    if (!granted || stopped || !Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
      throw new Error('Invalid game audio stream')
    }
    return { sampleRate, stop }
  } catch (error) {
    stop()
    throw error
  } finally {
    clearTimeout(timeout)
  }
}
