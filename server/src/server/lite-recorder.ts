import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { Writable } from "node:stream";
import type { BrowserHostCaptureResult } from "@ludens/protocol/viewport";
import { BrowserHostClient, resolveActiveBrowserHostSocketPath } from "../daemon/browser-host-client.ts";
import { LitePointer, MOVE_MS } from "./lite-pointer.ts";
import { LiteAudio } from "./lite-audio.ts";
import { exportCompactRecording, LiteActions, RECORDING_FPS as FPS } from "./lite-compact.ts";

const QUALITY = 85;
const LOOKAHEAD = Math.ceil(MOVE_MS * FPS / 1000);

interface RecordingOptions {
  appWindow?: boolean;
  home: string;
  sessionId: string;
  output: string;
  onError: (error: Error) => void;
  onPauseChange?: (paused: boolean) => void;
}

function writeFrame(stream: Writable, frame: Buffer) {
  return new Promise<void>((resolve, reject) => {
    stream.write(frame, error => error ? reject(error) : resolve());
  });
}

/** Record the selected game surface independently of the Lite preview. */
export async function startLiteRecording({
  home, sessionId, output, onError, onPauseChange, appWindow = false,
}: RecordingOptions): Promise<{
  stop(): Promise<void>;
  exportCompact(destination: string): Promise<boolean>;
  readonly hasSound: boolean;
}> {
  const ffmpeg = Bun.which(process.env.LUDENS_FFMPEG?.trim() || "ffmpeg");
  if (!ffmpeg) throw new Error("MP4 recording requires FFmpeg with libx264 and AAC. Install FFmpeg or set LUDENS_FFMPEG.");
  await mkdir(dirname(output), { recursive: true });
  const partial = `${output}.${randomUUID()}.part`;
  let latest: Buffer;
  let locked = false;
  let pointer: LitePointer | undefined;
  let actions: LiteActions | undefined;
  let frames = 0;
  let audio: LiteAudio | undefined;
  let stopped: number | undefined;
  let pausedAt: number | undefined;
  let pausedMs = 0;
  const mediaTime = () => (pausedAt ?? performance.now()) - pausedMs;
  let lastAudio = performance.now();
  let failure: Error | undefined;
  let captureError: Error | undefined;
  const client = await BrowserHostClient.connect(await resolveActiveBrowserHostSocketPath(home), {
    onEvent(event) {
      if (event.sessionId !== sessionId || captureError) return;
      if (event.event === "audio") {
        lastAudio = performance.now();
        try {
          audio?.push(event.timestampMs, Buffer.from(event.dataBase64, "base64"));
        } catch (error) {
          captureError = error as Error;
        }
      } else if (stopped !== undefined) return;
      else if (event.event === "audioError") {
        captureError = new Error(event.message);
      } else if (event.event === "pointer") {
        const at = mediaTime();
        pointer?.push(event, at);
        actions?.pointer(event, at);
      } else if (event.event === "activity") {
        actions?.activity(event.phase, mediaTime());
      } else if (event.event === "frame" && event.format === "jpeg") {
        latest = Buffer.from(event.dataBase64, "base64");
        locked = event.pointerLocked;
      } else if (event.event === "state") {
        locked = event.state.pointerLocked;
        if (!appWindow) return;
        if (!event.state.connected) {
          captureError = new Error(event.state.reason || "应用窗口已断开。");
        } else if (event.state.paused && pausedAt === undefined) {
          pausedAt = performance.now();
          onPauseChange?.(true);
        } else if (!event.state.paused && pausedAt !== undefined) {
          pausedMs += performance.now() - pausedAt;
          pausedAt = undefined;
          onPauseChange?.(false);
        }
      }
    },
    onDisconnect(error) { if (stopped === undefined) captureError ??= error; },
  });

  const openEncoder = async () => {
    const subscription = await client.subscribeFrames(sessionId, {
      maxFps: FPS, quality: QUALITY, includePointer: true, includeAudio: true,
    });
    if (!subscription.audio) throw new Error("请更新并重启 Gludens 桌面端以启用游戏录音");
    const { sampleRate } = subscription;
    if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) throw new Error("Invalid audio sample rate");
    // A page with no animation may have no cached frame and emit no paint events.
    const first = await client.request<BrowserHostCaptureResult>({
      kind: "session.capture", sessionId, format: "jpeg", quality: QUALITY,
    });
    if (first.format !== "jpeg" || !first.dataBase64) throw new Error("BrowserHost returned no JPEG frame");
    latest = Buffer.from(first.dataBase64, "base64");
    locked = first.pointerLocked;
    const w = 2 * Math.ceil(first.width / 2);
    const h = 2 * Math.ceil(first.height / 2);
    pointer = new LitePointer(w, h);
    // Probe the fixed-size RGBA input first. Probing MJPEG first may wait for
    // the next JPEG while the overlay pipe is still waiting to be drained.
    const encoder = spawn(ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-nostdin",
      "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${w}x${h}`,
      "-framerate", String(FPS), "-probesize", "32", "-i", "pipe:3",
      "-analyzeduration", "1", "-f", "s16le", "-ar", String(sampleRate), "-ac", "2", "-probesize", "32", "-i", "pipe:0",
      "-f", "mjpeg", "-framerate", String(FPS), "-probesize", "32", "-i", "pipe:4",
      "-filter_complex",
      `[2:v]scale=${w}:${h}:force_original_aspect_ratio=decrease:out_range=tv,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[base];[base][0:v]overlay=shortest=1[game]`,
      "-map", "[game]", "-map", "1:a:0", "-c:a", "aac", "-ar", "48000", "-b:a", "160k",
      // Avoid encoder lookahead deadlocking the synchronized video and PCM
      // writes when the Windows pipe buffers fill before the first H.264 packet.
      "-c:v", "libx264", ...(process.platform === "win32" ? ["-tune", "zerolatency"] : []),
      "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
      "-color_range", "tv", "-movflags", "+faststart", "-f", "mp4", partial,
    ], {
      // CUA may already have activated the selected window when recording starts.
      windowsHide: true,
      stdio: ["pipe", "ignore", "pipe", "pipe", "pipe"],
    });
    return {encoder, sampleRate};
  };
  const {encoder, sampleRate} = await openEncoder().catch(error => {
    client.close();
    throw error;
  });
  const sound = encoder.stdin!;
  const overlay = encoder.stdio[3] as Writable;
  const image = encoder.stdio[4] as Writable;
  let diagnostics = "";
  encoder.stderr!.on("data", chunk => { diagnostics = (diagnostics + chunk).slice(-500); });
  const exited = new Promise<number | null>(resolve => {
    encoder.once("close", resolve);
    encoder.once("error", err => { failure = err; resolve(null); });
  });
  for (const pipe of [image, overlay, sound]) {
    pipe.on("error", err => { failure ??= err; });
  }
  const started = mediaTime();
  actions = new LiteActions(started);
  lastAudio = started;
  audio = new LiteAudio(sampleRate, Date.now(), FPS);
  let finishTimeout: ReturnType<typeof setTimeout> | undefined;

  const encode = async () => {
    const pending: { jpeg: Buffer; at: number; locked: boolean }[] = [];
    let primed = false;
    const flush = async () => {
      const frame = pending.shift()!;
      // MJPEG waits for the next JPEG header (or EOF) to delimit a frame.
      // Feed one image ahead so probing cannot block the full PCM pipe.
      const jpeg = pending[0]?.jpeg;
      const writeImages = async () => {
        if (!primed) {
          await writeFrame(image, frame.jpeg);
          primed = true;
        }
        if (jpeg) await writeFrame(image, jpeg);
        else image.end();
      };
      await Promise.all([
        writeFrame(overlay, pointer!.render(frame.at, frame.locked)),
        writeImages(),
        writeFrame(sound, audio!.render()),
      ]);
    };
    try {
      // Sample at a fixed cadence even on still pages. A few buffered frames
      // allow point-to-point motion without delaying clicks or extending the video.
      while (stopped === undefined || frames < Math.round((stopped - started) * FPS / 1000)) {
        if (failure) throw failure;
        // Window capture may emit PCM only while sound is playing. LiteAudio pads gaps.
        if (!appWindow && performance.now() - lastAudio > 2500) {
          captureError ??= new Error("Game audio capture timed out");
        }
        if (captureError) {
          // Capture has stopped but the encoder is healthy. Close at the last
          // sampled frame instead of fabricating a frozen tail or deleting the run.
          if (!frames || (!appWindow && frames <= LOOKAHEAD)) throw captureError;
          stopped = started + frames * 1000 / FPS;
          onError(captureError);
          break;
        }
        if (encoder.exitCode !== null) throw new Error("FFmpeg exited during recording");
        // Always enqueue the first validated JPEG so even an immediate stop
        // while paused can drain the encoder with a complete frame.
        if (frames && pausedAt !== undefined && stopped === undefined) {
          await Bun.sleep(60);
          continue;
        }
        pending.push({jpeg: latest, at: started + frames * 1000 / FPS, locked});
        if (pending.length > LOOKAHEAD) await flush();
        const wait = started + (++frames * 1000 / FPS) - mediaTime();
        if (wait > 0 && stopped === undefined) await Bun.sleep(wait);
      }
      if (failure) throw failure;
      // Let the final in-flight PCM batch arrive before draining the video lookahead.
      const drain = stopped + 60 - mediaTime();
      if (drain > 0) await Bun.sleep(drain);
      client.close();
      if (pending.length && !captureError) pending[pending.length - 1].at = stopped;
      while (pending.length) await flush();
      overlay.end();
      sound.end();
      if (await exited !== 0) throw new Error("FFmpeg failed to finalize MP4");
      await rename(partial, output);
    } catch (error) {
      encoder.kill("SIGKILL");
      await exited;
      await rm(partial, { force: true });
      throw diagnostics.trim() ? new Error(`FFmpeg: ${diagnostics.trim()}`) : error;
    } finally {
      clearTimeout(finishTimeout);
      client.close();
    }
  };
  const done = encode();
  done.catch(error => {
    if (stopped === undefined) onError(error instanceof Error ? error : new Error(String(error)));
  });
  return {
    get hasSound() { return audio!.hasSound; },
    async exportCompact(destination) {
      await done;
      return exportCompactRecording(ffmpeg, output, destination, frames, actions.ranges(frames));
    },
    stop() {
      if (stopped === undefined) {
        stopped = mediaTime();
      }
      if (encoder.exitCode === null && !finishTimeout) finishTimeout = setTimeout(() => encoder.kill("SIGKILL"), 30_000);
      return done;
    },
  };
}
