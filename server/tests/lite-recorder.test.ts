import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveBrowserHostSocketPath } from "@ludens/protocol/browser-host-paths";
import type { BrowserHostEnvelope } from "@ludens/protocol/viewport";
import { startLiteRecording } from "../src/server/lite-recorder.ts";

const mediaTest = test.skipIf(!Bun.which("ffmpeg") || !Bun.which("ffprobe"));

function run(...cmd: string[]) {
  const result = Bun.spawnSync(cmd, { windowsHide: true });
  if (result.exitCode) throw new Error(result.stderr.toString());
  return result.stdout;
}

function picture(color: string, width = 390, height = 844) {
  const frame = run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", `color=c=${color}:s=${width}x${height},format=yuv444p`,
    "-frames:v", "1", "-f", "mjpeg", "pipe:1");
  return { width, height, format: "jpeg", dataBase64: frame.toString("base64") };
}

async function withHost(check: (home: string, output: string, peer: () => Socket) => Promise<void>, first = picture("red")) {
  const home = await mkdtemp(join(tmpdir(), "lite-recorder-"));
  const path = resolveBrowserHostSocketPath(home);
  await mkdir(dirname(path), { recursive: true });
  let peer: Socket;
  const server = createServer(socket => {
    peer = socket;
    let pending = "";
    socket.setEncoding("utf8");
    socket.on("data", chunk => {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop()!;
      for (const line of lines) {
        const { id, request } = JSON.parse(line) as BrowserHostEnvelope;
        const value = request.kind === "session.capture" ? first :
          request.kind === "session.subscribe" && request.includeAudio
            ? { ok: true, audio: true, sampleRate: 44100 } : { ok: true };
        socket.write(JSON.stringify({ id, ok: true, value }) + "\n");
      }
    });
  });
  try {
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(path, resolve));
    await check(home, join(home, "videos", "recording.mp4"), () => peer);
  } finally {
    peer!?.destroy();
    server.close();
    await rm(home, { recursive: true, force: true });
  }
}

mediaTest("a silent application can run past the browser audio timeout and still produce a video", async () => {
  await withHost(async (home, output) => {
    const errors: Error[] = [];
    const rec = await startLiteRecording({ home, sessionId: "one", output, appWindow: true, onError: err => errors.push(err) });
    await Bun.sleep(2800);
    await rec.stop();
    expect(errors).toEqual([]);
    expect(rec.hasSound).toBe(false);
    expect(await rec.exportCompact(output + "-compact.mp4")).toBe(false);
    expect(await readdir(dirname(output))).toEqual(["recording.mp4"]);
    const duration = run("ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", output);
    expect(Number(duration.toString())).toBeGreaterThan(2.5);
  });
}, 10000);

mediaTest("the live recorder joins pointer and keyboard clips without including other sessions or cursor visibility", async () => {
  await withHost(async (home, output, peer) => {
    const rec = await startLiteRecording({ home, sessionId: "one", output, appWindow: true, onError: err => { throw err; } });
    const send = (event: Record<string, unknown>) => peer().write(JSON.stringify({
      event: { sessionId: "one", timestampMs: Date.now(), ...event },
    }) + "\n");
    const pointer = {event: "pointer", x: 50, y: 60, width: 390, height: 844, hidden: true, buttons: 0};
    send({...pointer, action: "wheel"});
    await Bun.sleep(2000);
    send({...pointer, action: "visibility"});
    send({event: "activity", sessionId: "other", phase: "pulse"});
    await Bun.sleep(2000);
    send({event: "activity", phase: "start"});
    await Bun.sleep(400);
    await rec.stop();
    const short = join(dirname(output), "compact.mp4");
    expect(await rec.exportCompact(short)).toBe(true);
    const seconds = (path: string) => Number(run("ffprobe", "-v", "error", "-show_entries", "format=duration",
      "-of", "csv=p=0", path).toString());
    expect(seconds(output)).toBeGreaterThan(4.3);
    expect(seconds(short)).toBeGreaterThan(2.8);
    expect(seconds(short)).toBeLessThan(3.3);
  });
}, 12000);

mediaTest("records a static first frame and subsequent events into one timed H.264 MP4", async () => {
  await withHost(async (home, output, peer) => {
    const errors: Error[] = [];
    const blue = picture("blue");
    const recording = await startLiteRecording({ home, sessionId: "one", output, onError: err => errors.push(err) });
    const started = performance.now();
    await Bun.sleep(440);
    peer().write(JSON.stringify({ event: { event: "frame", sessionId: "one", ...blue } }) + "\n");
    await Bun.sleep(640);
    expect(await Bun.file(output).exists()).toBe(false);
    const elapsed = (performance.now() - started) / 1000;
    await Promise.all([recording.stop(), recording.stop()]);
    expect(errors).toEqual([]);
    expect(await readdir(dirname(output))).toEqual(["recording.mp4"]);
    const probe = JSON.parse(run("ffprobe", "-v", "error", "-show_streams", "-of", "json", output).toString());
    expect(probe.streams).toHaveLength(2);
    expect(probe.streams[1]).toMatchObject({ codec_name: "aac", sample_rate: "48000", channels: 2 });
    expect(Math.abs(Number(probe.streams[0].duration) - Number(probe.streams[1].duration))).toBeLessThan(0.03);
    expect(recording.hasSound).toBe(false);
    expect(probe.streams[0]).toMatchObject({ codec_name: "h264", pix_fmt: "yuv420p", width: 390, height: 844 });
    expect(Math.abs(Number(probe.streams[0].duration) - elapsed)).toBeLessThan(0.1);
    const rgb = run("ffmpeg", "-v", "error", "-i", output, "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1");
    expect(rgb[0]).toBeGreaterThan(200);
    expect(rgb.at(-1)).toBeGreaterThan(200);
  });
});

mediaTest("an audio overflow finalizes the already recorded A/V prefix and allows compact export", async () => {
  await withHost(async (home, output, peer) => {
    const lost = Promise.withResolvers<Error>();
    const recording = await startLiteRecording({ home, sessionId: "two", output, onError: lost.resolve });
    const send = (event: object) => peer().write(JSON.stringify({event: {sessionId: "two", ...event}}) + "\n");
    send({event:"activity", phase:"pulse", timestampMs:Date.now()});
    await Bun.sleep(800);
    const origin = Date.now();
    const pcm = Buffer.alloc(44100 * 4).toString("base64");
    for (let i = 0; i < 32; i++) send({event:"audio", timestampMs:origin+i*1000, dataBase64:pcm});
    expect((await lost.promise).message).toContain("fell behind");
    await recording.stop();
    const {streams} = JSON.parse(run("ffprobe", "-v", "error", "-show_streams", "-of", "json", output).toString());
    expect(streams.map((s: {codec_name: string}) => s.codec_name)).toEqual(["h264","aac"]);
    expect(Number(streams[0].duration)).toBeGreaterThan(0.6);
    expect(Math.abs(Number(streams[0].duration) - Number(streams[1].duration))).toBeLessThan(0.03);
    expect(await recording.exportCompact(join(dirname(output), "compact.mp4"))).toBe(true);
  });
}, 10000);

mediaTest("a paused app omits the gap, resumes, and keeps its recording when closed while paused", async () => {
  await withHost(async (home, output, peer) => {
    const lost = Promise.withResolvers<Error>();
    const changes: boolean[] = [];
    const blue = picture("blue", 1440, 843);
    const recording = await startLiteRecording({
      home, sessionId: "app", output, appWindow: true, onError: lost.resolve,
      onPauseChange: paused => changes.push(paused),
    });
    const send = (event: object) => peer().write(JSON.stringify({event: {sessionId: "app", ...event}}) + "\n");
    const pause = {event: "state", state: {connected: true, paused: true}};
    await Bun.sleep(450);
    send(pause);
    send(pause);
    await Bun.sleep(900);
    send({event: "frame", ...blue});
    send({event: "state", state: {connected: true, paused: false}});
    await Bun.sleep(450);
    send(pause);
    await Bun.sleep(500);
    send({event: "state", state: {connected: false, reason: "window closed"}});
    expect((await lost.promise).message).toBe("window closed");
    await recording.stop();
    expect(changes).toEqual([true, false, true]);
    const duration = Number(run("ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", output));
    expect(duration).toBeGreaterThan(0.75);
    expect(duration).toBeLessThan(1.2);
    const rgb = run("ffmpeg", "-v", "error", "-i", output, "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1");
    expect(rgb[0]).toBeGreaterThan(200);
    expect(rgb.at(-1)).toBeGreaterThan(200);
  }, picture("red", 1440, 843));
}, 10000);

mediaTest("an app disconnect before the first flush preserves the captured frame", async () => {
  await withHost(async (home, output, peer) => {
    const lost = Promise.withResolvers<Error>();
    const recording = await startLiteRecording({ home, sessionId: "app", output, appWindow: true, onError: lost.resolve });
    peer().destroy();
    expect((await lost.promise).message).toMatch(/disconnected/);
    await recording.stop();
    expect(Number(run("ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", output))).toBeGreaterThan(0);
  });
});

mediaTest("a lost browser connection before the first flush removes incomplete files", async () => {
  await withHost(async (home, output, peer) => {
    const lost = Promise.withResolvers<Error>();
    const recording = await startLiteRecording({ home, sessionId: "two", output, onError: lost.resolve });
    peer().destroy();
    expect((await lost.promise).message).toMatch(/disconnected/);
    await expect(recording.stop()).rejects.toThrow("disconnected");
    expect(await readdir(dirname(output))).toEqual([]);
  });
});

mediaTest("burns pointer and short click into a static game recording without leaking other sessions", async () => {
  await withHost(async (home, output, peer) => {
    const recording = await startLiteRecording({ home, sessionId: "one", output, onError: () => {} });
    const send = (sessionId: string, action: string, x: number) => peer().write(JSON.stringify({event:{
      event: "pointer", sessionId, action, x, y: 100, buttons: action === "down" ? 1 : 0,
      width: 390, height: 844, hidden: false, timestampMs: Date.now(),
    }})+"\n");
    send("one", "move", 60);
    send("other", "move", 120);
    await Bun.sleep(400);
    send("one", "down", 200);
    send("one", "up", 200);
    await Bun.sleep(760);
    await recording.stop();
    const compact = join(dirname(output), "compact.mp4");
    expect(await recording.exportCompact(compact)).toBe(true);
    expect(await Bun.file(compact).bytes()).toEqual(await Bun.file(output).bytes());
    const rgb = run("ffmpeg","-v","error","-i",output,"-vf","crop=280:80:20:60","-pix_fmt","rgb24","-f","rawvideo","pipe:1");
    const stride = 280*80*3;
    const channel = (frame:number,x:number,y:number,c:number) => rgb[frame*stride+((y-60)*280+x-20)*3+c];
    // On the red background only the white pointer produces substantial blue.
    expect(channel(2,64,109,2)).toBeGreaterThan(150);
    expect(channel(2,124,109,2)).toBeLessThan(60);
    const last = rgb.length/stride - 1;
    expect(channel(last,204,109,2)).toBeGreaterThan(150);
    const ring = (frame:number) => Math.max(...Array.from({length:35},(_,i)=>channel(frame,161+i,100,1)));
    expect(Math.max(ring(8),ring(9),ring(10))).toBeGreaterThan(100);
    expect(ring(last)).toBeLessThan(50);
  });
});
