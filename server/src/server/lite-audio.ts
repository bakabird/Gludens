const BYTES_PER_FRAME = 4; // s16le, stereo
const MAX_BUFFER_SECONDS = 30;

/** Place source samples on the video clock, independently of IPC packet boundaries. */
export class LiteAudio {
  private queue: Array<{ start: number; end: number; pcm: Buffer }> = [];
  private next = 0;
  private bufferedBytes = 0;
  private written = 0;
  private index = 0;
  private detected = false;

  constructor(readonly sampleRate: number, private originMs: number, private fps: number) {}

  get hasSound() { return this.detected; }

  push(timestampMs: number, pcm: Buffer) {
    if (!Number.isFinite(timestampMs) || !pcm.length || pcm.length % BYTES_PER_FRAME) return;
    let start = Math.round((timestampMs - this.originMs) * this.sampleRate / 1000);
    // Conversion of microsecond timestamps can shift a packet boundary by one sample.
    if (Math.abs(start - this.next) <= 1) start = this.next;
    const end = start + pcm.length / BYTES_PER_FRAME;
    if (end <= this.written || end <= this.next) return;
    // IPC batch sizes vary by capture backend. Bound the actual PCM, with
    // a separate ceiling for pathological one-sample packets.
    if (this.bufferedBytes + pcm.length > this.sampleRate * BYTES_PER_FRAME * MAX_BUFFER_SECONDS ||
        this.queue.length >= 16384) throw new Error("Game audio encoder fell behind");
    this.next = end;
    this.bufferedBytes += pcm.length;
    this.queue.push({start, end, pcm});
  }

  /** One fixed-rate video frame's worth of audio, rounding absolute positions
   * rather than accumulating a fractional error over the course of a long run. */
  render(): Buffer {
    const limit = Math.round(++this.index * this.sampleRate / this.fps);
    const output = Buffer.alloc((limit - this.written) * BYTES_PER_FRAME);
    let cursor = this.written;
    while (this.queue.length && this.queue[0].start < limit) {
      const {start, end, pcm} = this.queue[0];
      const from = Math.max(cursor, start);
      const to = Math.min(limit, end);
      if (to > from) {
        pcm.copy(output, (from-this.written)*BYTES_PER_FRAME, (from-start)*BYTES_PER_FRAME, (to-start)*BYTES_PER_FRAME);
        cursor = to;
      }
      if (end > limit) break;
      this.queue.shift();
      this.bufferedBytes -= pcm.length;
    }
    this.written = limit;
    if (!this.detected) {
      const samples = new Int16Array(output.buffer, output.byteOffset, output.length/2);
      this.detected = samples.some(value => Math.abs(value) > 8);
    }
    return output;
  }
}
