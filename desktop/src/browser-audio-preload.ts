import { contextBridge, ipcRenderer } from 'electron'

// Chromium exposes the track processor in this isolated renderer.
declare const MediaStreamTrackProcessor: new (options: { track: MediaStreamTrack }) => {
  readable: ReadableStream<AudioData>
}

contextBridge.exposeInMainWorld('captureGameAudio', async () => {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: 1 },
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  })
  // getDisplayMedia requires video. CDP already supplies the game frames.
  for (const video of stream.getVideoTracks()) video.stop()
  const [track] = stream.getAudioTracks()
  if (!track) throw new Error('The game tab returned no audio track')
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader()
  const { value: first } = await reader.read()
  if (!first) throw new Error('The game audio track ended during startup')
  const rate = first.sampleRate
  // Anchor the capture clock once, then use source timestamps, not IPC arrival
  // times. Batch roughly 20 ms of interleaved stereo per message.
  const origin = performance.timeOrigin + performance.now() - first.timestamp / 1000 - first.numberOfFrames * 1000 / rate
  const batch = new Int16Array(2 * Math.round(rate / 50))
  let offset = 0
  let at = 0
  let mono = new Int16Array(0)
  const flush = () => {
    if (offset) ipcRenderer.send('game-audio:pcm', at, batch.subarray(0, offset))
    offset = 0
  }
  function accept(data: AudioData) {
    try {
      const { numberOfFrames: frames, numberOfChannels: channels } = data
      if (data.sampleRate !== rate || (channels !== 1 && channels !== 2)) throw new Error('Unsupported game audio format')
      const time = origin + data.timestamp / 1000
      if (offset && (offset + 2*frames > batch.length || Math.abs(time - at - 500*offset/rate) > 1)) flush()
      if (!offset) at = time
      const pcm = frames*2 > batch.length ? new Int16Array(frames*2) : batch.subarray(offset)
      if (channels === 2) {
        data.copyTo(pcm, { planeIndex: 0, format: 's16' })
      } else {
        if (mono.length < frames) mono = new Int16Array(frames)
        data.copyTo(mono, { planeIndex: 0, format: 's16' })
        for (let i = 0; i < frames; i++) pcm[2*i] = pcm[2*i+1] = mono[i]
      }
      if (pcm.buffer !== batch.buffer) ipcRenderer.send('game-audio:pcm', at, pcm)
      else offset += frames*2
    } finally {
      data.close()
    }
  }
  accept(first)
  async function pump() {
    for (;;) {
      const { value } = await reader.read()
      if (!value) {
        flush()
        throw new Error('The game audio track ended')
      }
      accept(value)
    }
  }
  void pump().catch(error => ipcRenderer.send('game-audio:error', String(error)))
  return rate
})
