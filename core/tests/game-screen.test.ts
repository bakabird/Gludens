import { expect, test } from "bun:test";
import { encodeRawPng } from "@oh-my-pi/pi-coding-agent/utils/png-encode";
import { stillMatches, validateWatch, watchScreen, type Frame } from "../src/core/agent-omp/game-screen.ts";

const width = 390, height = 844;
function screen(color = 0, indicator = color): Frame {
  const data = new Uint8Array(width * height * 3).fill(color);
  const i = (width * 843 + 389) * 3;
  data.fill(indicator, i, i + 3);
  const encoded = Buffer.from(encodeRawPng(data, width, height, 3)).toString("base64");
  return { image: { data: encoded, mimeType: "image/png", type: "image" }, width, height, seq: 0, url: "https://game" };
}
const before = screen(), dialog = screen(255), indicator = screen(0, 255);
const signal = new AbortController().signal;
const watch = { region: [389, 843, 1, 1], timeoutMs: 800 };
function sequence(...frames: Frame[]) {
  let seq = 0;
  return async () => ({ ...frames[Math.min(seq, frames.length - 1)], seq: ++seq });
}

test("watch accepts the last pixel but refuses malformed or unbounded requests", () => {
  validateWatch(watch, width, height);
  for (const region of [[-1,0,1,1], [0,0,0,1], [0,0,1], [1,0,width,8], [0,0,1,1.5], [0,1,1,height]]) {
    expect(() => validateWatch({ ...watch, region }, width, height)).toThrow();
  }
  for (const timeoutMs of [99, 100.5, 3001, Infinity, NaN]) {
    expect(() => validateWatch({ ...watch, timeoutMs }, width, height)).toThrow();
  }
});

test("default waits for a pair of stable frames, even if the first looks unchanged", async () => {
  const result = await watchScreen(before, sequence(before, dialog, dialog), signal);
  expect(result.status).toBe("stable");
  expect(result.samples).toBe(3);
  expect(result.changed).toBe(true);
  expect(result.frame.seq).toBe(3);
  const unchanged = await watchScreen(before, sequence(before), signal);
  expect(unchanged.samples).toBe(2);
  expect(unchanged.changed).toBe(false);
});

test("a one-pixel region ignores distant animation and transient flashes", async () => {
  const next = sequence(indicator, before, indicator, dialog);
  const result = await watchScreen(before, next, signal, watch);
  expect(result.status).toBe("changed");
  expect(result.samples).toBe(4);
  expect(result.changed).toBe(true);
  expect(result.frame.seq).toBe(4);
});

test("unchanged region times out and returns the latest frame", async () => {
  const result = await watchScreen(before, sequence(screen(255, 0)), signal, { ...watch, timeoutMs: 160 });
  expect(result.status).toBe("timeout");
  expect(result.changed).toBe(false);
  expect(result.frame.seq).toBe(result.samples);
  expect(result.samples).toBeLessThanOrEqual(5);
});

test("continuous animation does not indefinitely block the default result", async () => {
  let count = 0;
  const start = performance.now();
  const result = await watchScreen(before, async () => ++count % 2 ? dialog : before, signal);
  expect(result.status).toBe("timeout");
  expect(result.samples).toBe(count);
  expect(performance.now() - start).toBeLessThan(1200);
});

test("navigation or resizing ends a watch immediately without confirming success", async () => {
  for (const next of [{ ...dialog, url: "https://new" }, { ...dialog, width: 780 }]) {
    const result = await watchScreen(before, sequence(next), signal, watch);
    expect(result.status).toBe("timeout");
    expect(result.samples).toBe(1);
    expect(result.changed).toBe(false);
    expect(await stillMatches(before, next, [])).toBe(false);
  }
});

test("a cancelled watch makes no further captures", async () => {
  const cancel = new AbortController();
  let calls = 0;
  const next = async () => { calls++; cancel.abort(); return before; };
  await expect(watchScreen(before, next, cancel.signal, watch)).rejects.toThrow();
  await expect(watchScreen(before, next, cancel.signal, watch)).rejects.toThrow();
  expect(calls).toBe(1);
});
