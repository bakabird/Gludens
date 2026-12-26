import { setTimeout as sleep } from "node:timers/promises";
import { inflateSync } from "node:zlib";
import type { ImageContent } from "@oh-my-pi/pi-ai";

export type Frame = { image: ImageContent; width: number; height: number; url: string; seq: number };
type Watch = { region: number[]; timeoutMs: number };
type ScreenResult = { frame: Frame; status: "stable" | "changed" | "timeout"; changed: boolean; samples: number };
const W = 96, H = 144;

// Bun.Image exposes encoded bytes only. Read its own unfiltered RGBA output.
// Fail closed on layout changes, rather than guessing whether a click is safe.
async function pixels(frame: Frame, region?: number[]) {
  const width = region ? frame.width : W, height = region ? frame.height : H;
  const image = new Bun.Image(Buffer.from(frame.image.data, "base64"));
  if (!region) image.resize(W, H);
  const png = await image.png({ compressionLevel: 0 }).buffer();
  if (png[25] !== 6 || png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) return;
  const chunks = [];
  for (let i = 8; i + 12 <= png.length; i += png.readUInt32BE(i) + 12) {
    if (png.toString("ascii", i + 4, i + 8) === "IDAT") chunks.push(png.subarray(i + 8, i + 8 + png.readUInt32BE(i)));
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = 4 * width + 1;
  if (raw.length !== height * stride) return;
  // Small indicators can disappear on a 96x144 thumbnail. Keep only the
  // requested rectangle at native resolution for an explicit region watch.
  const [x, y, w, h] = region ?? [0, 0, width, height];
  const data = Buffer.allocUnsafe(w * h * 4);
  for (let row = 0; row < h; row++) {
    const start = (row + y) * stride;
    if (raw[start] !== 0) return;
    raw.copy(data, row * w * 4, start + 1 + x * 4, start + 1 + (x + w) * 4);
  }
  return data;
}

const cache = new WeakMap<Frame, ReturnType<typeof pixels>>();
function thumbnail(frame: Frame) {
  let pending = cache.get(frame);
  if (!pending) cache.set(frame, pending = pixels(frame));
  return pending;
}

function sameView(a: Frame, b: Frame) {
  return a.url === b.url && a.width === b.width && a.height === b.height;
}

function different(a: Buffer, b: Buffer, i: number) {
  return Math.abs(a[i] - b[i]) + Math.abs(a[i+1] - b[i+1]) + Math.abs(a[i+2] - b[i+2]) >= 80;
}

export async function stillMatches(before: Frame, after: Frame, targets: { x?: number; y?: number }[]) {
  if (!sameView(before, after)) return false;
  if (before.image.data === after.image.data) return true;
  const [a, b] = await Promise.all([thumbnail(before), thumbnail(after)]);
  if (!a || !b) return false;
  // Allow small changes along a stroke, but not a changed destination or dialog.
  const points = targets.map(p => [(p.x ?? -1000) * W / after.width, (p.y ?? -1000) * H / after.height]);
  let changed = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!different(a, b, (y * W + x) * 4)) continue;
    if (++changed > W * H * 0.035 || points.some(([u,v]) => Math.abs(x-u) <= 2 && Math.abs(y-v) <= 2)) return false;
  }
  return true;
}

export function validateWatch({ region, timeoutMs }: Watch, width: number, height: number) {
  const [x, y, w, h] = region;
  if (region.length !== 4 || !region.every(Number.isSafeInteger) || x < 0 || y < 0 || w < 1 || h < 1 ||
      x + w > width || y + h > height) throw Error("Watch region must be [x,y,width,height] within viewport");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 3000) throw Error("Watch timeout must be 100-3000 ms");
}

function hasChange(a: Buffer, b: Buffer, threshold: number) {
  let changes = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (different(a, b, i) && ++changes >= threshold) return true;
  }
  return false;
}

// Default: wait briefly for settling. Explicit region: require two settled,
// changed samples so a flash or unrelated animation cannot release the wait.
export async function watchScreen(before: Frame, capture: () => Promise<Frame>, signal: AbortSignal, watch?: Watch): Promise<ScreenResult> {
  signal.throwIfAborted();
  if (watch) validateWatch(watch, before.width, before.height);
  const deadline = performance.now() + (watch?.timeoutMs ?? 400);
  const read = (frame: Frame) => watch ? pixels(frame, watch.region) : thumbnail(frame);
  const baseline = await read(before);
  let previous: Buffer | undefined, previousChanged = false;
  for (let samples = 1; ; samples++) {
    const delay = watch ? (samples === 1 ? 30 : 60) : (samples === 1 ? 60 : 45);
    await sleep(Math.min(delay, Math.max(0, deadline - performance.now())), undefined, { signal });
    const frame = await capture();
    signal.throwIfAborted();
    if (!sameView(before, frame) || !baseline) return { frame, status: "timeout", changed: false, samples };
    const current = frame.image.data === before.image.data ? baseline : await read(frame);
    signal.throwIfAborted();
    if (!current) return { frame, status: "timeout", changed: false, samples };
    const area = current.length / 4;
    // Count small, persistent progress changes while tolerating minor motion
    // elsewhere during default whole-screen settling.
    const threshold = Math.min(16, Math.ceil(area * 0.0005));
    const changed = current !== baseline && hasChange(baseline, current, threshold);
    if (previous && (!watch || (changed && previousChanged)) &&
        !hasChange(previous, current, watch ? threshold : Math.ceil(area * 0.002))) {
      return { frame, status: watch ? "changed" : "stable", changed, samples };
    }
    if (performance.now() >= deadline) return { frame, status: "timeout", changed, samples };
    previous = current;
    previousChanged = changed;
  }
}

// The center of a circular drag handle can inherit the selected thread/paint
// color. Only for a remembered circle, allow a color change if the surrounding
// scene still matches and the same high-contrast edges remain at the exact pin.
export async function sameHandle(a: Frame, b: Frame, x: number, y: number) {
  if (!await stillMatches(a, b, [])) return false;
  const r = 14;
  if (x < r || y < r || x + r >= a.width || y + r >= a.height) return false;
  const size = 2 * r + 1;
  const region = [x - r, y - r, size, size];
  const [left, right] = await Promise.all([pixels(a, region), pixels(b, region)]);
  if (!left || !right) return false;
  const luminance = (data: Buffer, i: number) => (data[i] + 2 * data[i+1] + data[i+2]) / 4;
  let dot = 0, normA = 0, normB = 0;
  for (let row = 1; row < size - 1; row++) {
    for (let col = 1; col < size - 1; col++) {
      const i = 4 * (row * size + col);
      for (const delta of [4, 4 * size]) {
        const u = luminance(left, i + delta) - luminance(left, i - delta);
        const v = luminance(right, i + delta) - luminance(right, i - delta);
        dot += u * v;
        normA += u * u;
        normB += v * v;
      }
    }
  }
  return Math.min(normA, normB) > 100_000 && dot > 0.85 * Math.sqrt(normA * normB);
}
