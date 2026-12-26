import { expect, test } from "bun:test";
import { compileGestures } from "../src/core/agent-omp/game-gestures.ts";

function compile(...steps: unknown[]) {
  return compileGestures({ steps }, 390, 844);
}

test("a circle actually holds the button, returns to the pin and pulls once per turn", () => {
  const { steps, durationMs } = compile({
    action: "circle", center: [195, 295], radius: 124, turns: 6, msPerTurn: 1200, pullPx: 14,
  });
  expect(steps[0]).toEqual({ x: 195, y: 419, mouseButton: "left", atMs: 0, durationMs });
  expect(steps.filter(s => s.mouseButton)).toHaveLength(1);
  expect(steps[1].x!).toBeLessThan(195);
  expect(steps.filter(s => s.y === 433)).toHaveLength(6);
  expect(steps.every((s, i) => !i || steps[i - 1].atMs < s.atMs)).toBe(true);
  expect(steps.at(-1)).toEqual({ x: 195, y: 419, atMs: 7200 });
  expect(durationMs).toBeGreaterThan(7200);
});

test("origin and direction use screen coordinates and no pull by default", () => {
  const { steps } = compile({
    action: "circle", center: [64, 64], radius: 64, direction: "counterclockwise", start: "right",
  });
  expect(steps[0]).toMatchObject({ x: 128, y: 64 });
  expect(steps[1].y!).toBeLessThan(64);
  expect(steps.at(-1)).toEqual({ x: 128, y: 64, atMs: 1200 });
});

test("click count, holds, keys and explicit waits are serialized exactly", () => {
  const { steps, durationMs } = compile(
    { action: "click", at: [100, 0], count: 2, durationMs: null },
    { action: "wait", durationMs: 250 },
    { action: "hold", at: [389, 843], durationMs: 650 },
    { action: "key", key: "ArrowLeft", durationMs: 45 },
    { action: "wait", durationMs: 100 },
  );
  expect(steps[0]).toMatchObject({ atMs: 0, mouseButton: "left", durationMs: 80 });
  expect(steps[1].atMs).toBeGreaterThan(80);
  expect(steps[3]).toMatchObject({ atMs: steps[1].atMs + 80 + 250, durationMs: 650 });
  expect(steps[4]).toMatchObject({ keys: ["ArrowLeft"], durationMs: 45 });
  expect(steps[4].atMs).toBeGreaterThan(steps[3].atMs + 650);
  expect(steps[5]).toEqual({ atMs: steps[4].atMs + 45 + 100 });
  expect(steps.at(-1)!.atMs).toBe(durationMs);
});

test("moves use the last position without pressing, swipes are faster than drags", () => {
  const { steps } = compile({ action: "move", at: [20, 22] }, { action: "move", at: [50, 90] });
  expect(steps.some(s => s.mouseButton)).toBe(false);
  expect(steps.length).toBeGreaterThan(3);
  expect(steps.at(-1)).toMatchObject({ x: 50, y: 90 });
  const endpoints = { from: [1, 2], to: [280, 611] };
  const drag = compile({ action: "drag", ...endpoints });
  const swipe = compile({ action: "swipe", ...endpoints });
  expect(swipe.durationMs).toBeLessThan(drag.durationMs);
  for (const batch of [drag, swipe]) {
    expect(batch.steps[0]).toMatchObject({ x: 1, y: 2, mouseButton: "left", durationMs: batch.durationMs });
    expect(batch.steps.at(-1)).toMatchObject({ x: 280, y: 611 });
    expect(batch.steps.at(-1)!.atMs).toBeLessThan(batch.durationMs);
  }
});

test("smooth path rounds the inside of a corner but retains the precise endpoints", () => {
  const action = { action: "path", points: [[0, 0], [100, 0], [100, 100]], durationMs: 400 };
  const raw = compile(action).steps;
  const curve = compile({ ...action, smooth: true }).steps;
  expect(raw[10]).toEqual({ x: 100, y: 0, atMs: 200 });
  const uneven = compile({ ...action, points: [[0, 0], [23, 0], [23, 177]] }).steps;
  expect(uneven).toContainEqual({ x: 23, y: 0, atMs: 46 });
  expect(curve[0]).toEqual(raw[0]);
  expect(curve.at(-1)).toEqual(raw.at(-1));
  expect(curve.some(s => s.x! < 100 && s.y! > 0)).toBe(true);
});

test("invalid, unsafe or oversized sequences are rejected before playback", () => {
  const click = { action: "click", at: [10, 10] };
  for (const invalid of [
    { action: "click", at: [390, 0] },
    { action: "click", at: [0, 844] },
    { action: "click", at: [NaN, 0] },
    { action: "drag", from: [0, 0] },
    { action: "key", key: "Meta" },
    { action: "key", key: "Alt+F4" },
    { action: "circle", center: [32, 32], radius: 33 },
    { action: "circle", center: [32, 32], radius: 32, start: "top", pullPx: 1 },
    { action: "circle", center: [32, 32], radius: 32, turns: 10, msPerTurn: 2500 },
    { action: "circle", center: [32, 32], radius: 32, turns: 0.5 },
    { action: "path", points: [[0, 0], [0, 0]] },
    { action: "path", points: [[0, 0], [10, -1], [50, 0]], smooth: true },
    { action: "wait", durationMs: Infinity },
    { action: "wait", durationMs: 20000 },
    { action: "unknown" },
  ]) expect(() => compile(click, invalid)).toThrow();
  expect(() => compile()).toThrow();
  expect(() => compile(...Array(17).fill(click))).toThrow();
  expect(() => compileGestures({ steps: [click] }, 0, 844)).toThrow();
});
