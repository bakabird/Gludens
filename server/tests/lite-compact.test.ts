import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LiteActions, exportCompactRecording } from "../src/server/lite-compact.ts";

test("keep a whole drag and overlapping keys, merge nearby actions, clip to recording bounds", () => {
  const actions = new LiteActions(100);
  actions.pointer({ action: "visibility", buttons: 0 }, 150);
  expect(actions.ranges(600)).toEqual([]);
  actions.pointer({ action: "down", buttons: 1 }, 200);
  actions.pointer({ action: "up", buttons: 0 }, 5100);
  actions.pointer({ action: "wheel", buttons: 0 }, 6100);
  actions.activity("start", 12100);
  actions.activity("start", 13100);
  actions.activity("end", 14100);
  actions.activity("end", 20100);
  actions.activity("pulse", 28100);
  expect(actions.ranges(435)).toEqual([
    { start: 0, end: 113 }, { start: 165, end: 323 }, { start: 405, end: 435 },
  ]);
  actions.activity("start", 32100);
  expect(actions.ranges(600).at(-1)).toEqual({start: 465, end: 600});
});

const mediaTest = test.skipIf(!Bun.which("ffmpeg") || !Bun.which("ffprobe"));
function run(...cmd: string[]) {
  const result = Bun.spawnSync(cmd, { windowsHide: true });
  if (result.exitCode) throw new Error(result.stderr.toString());
  return result.stdout;
}

mediaTest("cuts idle time between inputs six seconds apart and keeps audio cues on their video frames", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lite-compact-"));
  try {
    const full = join(dir, "full.mp4");
    const short = join(dir, "compact.mp4");
    // White flashes and tones start at 2s and 8s, plus a cue in the discarded gap.
    const cue = "between(t,2,2.19)+between(t,5,5.19)+between(t,8,8.19)";
    // Exceed the minimum timeout with a non-integral number of milliseconds.
    const frames = 467;
    const seconds = frames / 15;
    run("ffmpeg", "-v", "error", "-f", "lavfi", "-i",
      `color=black:s=64x64:r=15:d=${seconds},drawbox=c=white:t=fill:enable='${cue}'`,
      "-f", "lavfi", "-i", `aevalsrc='sin(2*PI*440*t)*(${cue})':s=48000:d=${seconds}`,
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2", full);
    const actions = new LiteActions(0);
    actions.pointer({action: "move", buttons: 0}, 2000);
    actions.activity("pulse", 8000);
    expect(await exportCompactRecording("ffmpeg", full, short, frames, actions.ranges(frames))).toBe(true);
    const {streams} = JSON.parse(run("ffprobe", "-v", "error", "-show_streams", "-of", "json", short).toString());
    expect(streams[0]).toMatchObject({ codec_name:"h264", nb_frames:"76" });
    expect(streams[1]).toMatchObject({ codec_name:"aac", sample_rate:"48000", channels:2 });
    expect(Math.abs(Number(streams[0].duration) - Number(streams[1].duration))).toBeLessThan(0.01);
    const gray = run("ffmpeg", "-v", "error", "-i", short, "-vf", "scale=1:1", "-pix_fmt", "gray", "-f", "rawvideo", "-");
    const pcm = run("ffmpeg", "-v", "error", "-i", short, "-ac", "1", "-f", "s16le", "-");
    const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
    const flashes = Array.from(gray, (level, i) => level > 128 ? i : -1).filter(i => i >= 0);
    const tones = Array.from(gray, (_, i) => samples.subarray(i * 3200, (i + 1) * 3200)
      .some(v => Math.abs(v) > 12000) ? i : -1).filter(i => i >= 0);
    expect(flashes).toEqual([15,16,17,53,54,55]);
    expect(tones).toEqual(flashes);
    await expect(exportCompactRecording("ffmpeg", join(dir, "missing.mp4"), short, 180, actions.ranges(180))).rejects.toThrow();
    expect((await readdir(dir)).sort()).toEqual(["compact.mp4", "full.mp4"]);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 10000);
