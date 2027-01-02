import { randomUUID } from "node:crypto";
import { copyFile, rename, rm } from "node:fs/promises";
import type { BrowserHostPointerEvent } from "@ludens/protocol/viewport";

const BEFORE_MS = 1000;
const AFTER_MS = 1500;
export const RECORDING_FPS = 15;
const AUDIO_RATE = 48000;
type Span = { start: number; end: number }; // half-open frame range

/** Input timestamps use the same monotonic clock as the burned-in pointer.
 * Only keep merged spans, never key names, text or an event log. */
export class LiteActions {
  private spans: Span[] = [];
  private heldPointer = false;
  private active = 0;

  constructor(private origin: number) {}

  pointer(event: Pick<BrowserHostPointerEvent, "action" | "buttons">, at: number) {
    if (event.action === "visibility") return;
    this.include(at);
    this.heldPointer = event.buttons !== 0;
  }

  activity(phase: "start" | "end" | "pulse", at: number) {
    this.include(at);
    if (phase === "start") this.active++;
    if (phase === "end" && this.active) this.active--;
  }

  private include(at: number) {
    const ms = at - this.origin;
    const start = Math.max(0, Math.floor((ms - BEFORE_MS) * RECORDING_FPS / 1000));
    const end = Math.ceil((ms + AFTER_MS) * RECORDING_FPS / 1000);
    const last = this.spans.at(-1);
    if (last && (this.heldPointer || this.active || start <= last.end)) last.end = end;
    else this.spans.push({start, end});
  }

  ranges(frames: number): Span[] {
    return this.spans.map(({start, end}, i) => ({
      start, end: i === this.spans.length - 1 && (this.heldPointer || this.active) ? frames : Math.min(end, frames),
    })).filter(span => span.start < span.end);
  }
}

// A balanced expression keeps evaluation logarithmic and avoids FFmpeg's parser
// nesting limit even when a long session contains thousands of isolated clicks.
function selection(spans: Span[], lo = 0, hi = spans.length): string {
  if (hi - lo === 1) return `between(n,${spans[lo].start},${spans[lo].end - 1})`;
  const mid = (lo + hi) >> 1;
  return `if(lt(n,${spans[mid].start}),${selection(spans, lo, mid)},${selection(spans, mid, hi)})`;
}

/** Read the finalized MP4 only. The live recorder never waits for a second encoder. */
export async function exportCompactRecording(
  ffmpeg: string, input: string, output: string, frames: number, spans: Span[],
): Promise<boolean> {
  if (!spans.length) return false;
  const partial = `${output}.${randomUUID()}.part`;
  try {
    if (spans.length === 1 && spans[0].start === 0 && spans[0].end === frames) {
      await copyFile(input, partial);
    } else {
      const keep = selection(spans);
      // Each 15 fps frame corresponds to exactly 3200 samples at 48 kHz.
      // Reblock decoded AAC before selection so cuts never accumulate A/V drift.
      const graph = `[0:v]select='${keep}',setpts=N/FRAME_RATE/TB[v];` +
        `[0:a]asetnsamples=n=${AUDIO_RATE / RECORDING_FPS}:p=0,aselect='${keep}',asetpts=N/SR/TB[a]`;
      const large = graph.length > 24000; // Keep well below Windows command-line limits.
      const job = Bun.spawn([
        ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-xerror", "-i", input,
        ...(large ? ["-/filter_complex", "pipe:0"] : ["-filter_complex", graph]),
        "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
        "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
        "-f", "mp4", partial,
      ], {
        windowsHide: true,
        stdin: large ? Buffer.from(graph) : "ignore", stdout: "ignore", stderr: "pipe",
        timeout: Math.max(30000, Math.ceil(frames * 1000 / RECORDING_FPS)),
      });
      const [code, error] = await Promise.all([job.exited, new Response(job.stderr).text()]);
      if (code !== 0) throw new Error(error.trim().slice(-500) || "FFmpeg failed to export compact MP4");
    }
    await rename(partial, output);
    return true;
  } finally {
    await rm(partial, { force: true });
  }
}
