import { expect, test } from "bun:test";
import { parseCommand } from "../src/core/agent-omp/game-commands.ts";
import { compileGestures, type Gesture } from "../src/core/agent-omp/game-gestures.ts";

test("compact commands preserve exact input coordinates, button timing and direction", () => {
  const lines = [
    "  c   42 650 2 75  ", "m 55 630 300", "h 70 650 450", "d 26 220 35 265 450",
    "s 18 31 20 22 170", "p 700 smooth 1 2 3.5 4 6 8", "o 195 295 124 2 ccw 1500 14 bottom",
    "k Space 300", "w 450",
  ];
  const steps: Gesture[] = [
    { action: "click", at: [42, 650], count: 2, durationMs: 75 },
    { action: "move", at: [55, 630], durationMs: 300 },
    { action: "hold", at: [70, 650], durationMs: 450 },
    { action: "drag", from: [26, 220], to: [35, 265], durationMs: 450 },
    { action: "swipe", from: [18, 31], to: [20, 22], durationMs: 170 },
    { action: "path", durationMs: 700, smooth: true, points: [[1, 2], [3.5, 4], [6, 8]] },
    { action: "circle", center: [195, 295], radius: 124, turns: 2, direction: "counterclockwise",
      msPerTurn: 1500, pullPx: 14, start: "bottom" },
    { action: "key", key: "Space", durationMs: 300 },
    { action: "wait", durationMs: 450 },
  ];
  expect(lines.map(parseCommand)).toEqual(steps);
  expect(compileGestures({ steps: lines.map(parseCommand) }, 390, 844)).toEqual(compileGestures({ steps }, 390, 844));
});

test("vertical scroll preserves direction, checks the viewport and emits one unpressed wheel step", () => {
  const steps = ["v 50 55 300", "v 11.5 14 -500"].map(parseCommand);
  expect(compileGestures({ steps }, 390, 844).steps).toEqual([
    { atMs: 0, x: 50, y: 55, wheelY: 300 },
    { atMs: 110, x: 12, y: 14, wheelY: -500 },
  ]);
  for (const line of ["v 1 2", "v 1 2 3 4", "v 1 2 0", "v 1 2 -0", "v 1 2 0.5", "v 1 2 -5001", "v 1 2 1e2", "v -1 2 3"]) {
    expect(() => parseCommand(line)).toThrow();
  }
  for (const bad of [parseCommand("v 390 1 -300"), { action: "scroll", at: [0, 0] }, { action: "scroll", at: [0, 0], wheelY: 0 }]) {
    expect(() => compileGestures({ steps: [bad] }, 390, 844)).toThrow();
  }
});

test("optional fields preserve compiler defaults and replay can override winding only", () => {
  const lines = ["c 0 0", "m 4 3", "h 1 2", "d 0 1 2 3", "s 1 0 4 5", "p 200 0 1 2 3", "o 50 50 32 3 cw", "k a"];
  expect(lines.map(parseCommand)).toEqual([
    { action: "click", at: [0, 0] },
    { action: "move", at: [4, 3] },
    { action: "hold", at: [1, 2] },
    { action: "drag", from: [0, 1], to: [2, 3] },
    { action: "swipe", from: [1, 0], to: [4, 5] },
    { action: "path", points: [[0, 1], [2, 3]], smooth: false, durationMs: 200 },
    { action: "circle", center: [50, 50], radius: 32, turns: 3, direction: "clockwise" },
    { action: "key", key: "a" },
  ]);
  expect(parseCommand("G12")).toEqual({ use: "G12" });
  expect(parseCommand("G12 1 ccw")).toEqual({ use: "G12", turns: 1, direction: "counterclockwise" });
});

test("malformed or concatenated commands are rejected, including partial replay overrides", () => {
  for (const line of [
    "", " ", "click 1 2", "c", "c 0", "c 1 2 3 4 5", "c -1 0", "c NaN 0", "m 0 Infinity",
    "c 0x10 1", "d 1 2 3", "s 0 1 2 3 1 2", "k", "h 1 2 0", "w 0.5", "w 3\nc 1 2",
    "p 100 smooth 0 0", "p 100 0 1 2 3 4", "o 1 2 3 4", "o 1 2 3 4 left", "o 1 2 3 1 cw 300 0 center",
    "G0", "G01", "Gx", "G1 2", "G1 cw", "G1 0 cw", "G1 17 cw", "G1 2 ccw 500", "G1 1.5 cw",
  ]) expect(() => parseCommand(line)).toThrow();
});
