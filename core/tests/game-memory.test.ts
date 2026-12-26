import { expect, test } from "bun:test";
import { encodeRawPng } from "@oh-my-pi/pi-coding-agent/utils/png-encode";
import { GestureMemory } from "../src/core/agent-omp/game-memory.ts";
import { parseCommand } from "../src/core/agent-omp/game-commands.ts";
import type { Frame } from "../src/core/agent-omp/game-screen.ts";

function screen(color?: number[], offset = 0): Frame {
  const raw = new Uint8Array(160 * 160 * 3).fill(240);
  if (color) for (let y = 80; y <= 120; y++) {
    for (let x = 60; x <= 100; x++) {
      const radius = Math.hypot(x - 80 - offset, y - 100);
      if (radius < 12) raw.set(radius < 8 ? color : [20,20,20], 3 * (160*y + x));
    }
  }
  const data = Buffer.from(encodeRawPng(raw, 160, 160, 3)).toString("base64");
  return { width:160, height:160, url:"https://local", seq:1, image:{type:"image", mimeType:"image/png", data} };
}

test("a finished screen can acknowledge a circle, but reuse requires the original handle", async () => {
  const m = new GestureMemory();
  const before = screen([240,70,80]), finished = screen();
  const line = "o 80 60 40 2 cw";
  await m.learn(before, [line], [parseCommand(line)]);
  expect(await m.hints(finished)).toEqual({candidates:{G1:line}});
  const replay = [parseCommand("G1")];
  expect((await m.prepare(replay, finished, ["G1"], [])).rejected).toBe("G1");
  expect((await m.prepare([parseCommand("c 25 70")], finished, ["G1"], [])).gestures).toHaveLength(1);
  m.begin(["G1"], []);
  expect(await m.hints(finished)).toEqual({});
  const pink = screen([250,160,185]);
  expect(await m.hints(pink)).toEqual({ready:{G1:line}});
  expect((await m.prepare(replay, pink, [], [])).used).toEqual(["G1"]);
  for (const frame of [screen([250,160,185], 5), finished, {...pink,width:180}, {...pink,url:"https://other"}]) {
    expect((await m.prepare(replay, frame, [], [])).rejected).toBe("G1");
  }
});

test("unconfirmed candidates expire, path reuse is exact, and LRU eviction never reassigns an id", async () => {
  const m = new GestureMemory(), frame = screen();
  const path = "p 300 smooth 0 0 12 14 10 90";
  await m.learn(frame, [path], [parseCommand(path)]);
  m.begin([], []);
  expect((await m.prepare([parseCommand("G1")], frame, ["G1"], [])).rejected).toBe("G1");
  await m.learn(frame, [path], [parseCommand(path)]);
  m.begin(["G2"], []);
  expect((await m.prepare([parseCommand("G2")], frame, [], [])).gestures).toEqual([{ action:"path", durationMs:300, smooth:true, points:[[0,0],[12,14],[10,90]] }]);
  for (let i = 0; i < 15; i++) {
    const line = "d 10 10 30 " + i;
    const ids = await m.learn(frame, [line], [parseCommand(line)]);
    m.begin(ids, []);
  }
  m.begin([], ["G2"]);
  const line = "d 0 10 50 30";
  const ids = await m.learn(frame, [line], [parseCommand(line)]);
  expect(ids).toEqual(["G18"]);
  m.begin(ids, []);
  expect(Object.keys((await m.hints(frame)).ready!)).toHaveLength(5);
  expect((await m.prepare([parseCommand("G2")], frame, [], [])).used).toEqual(["G2"]);
  expect((await m.prepare([parseCommand("G3")], frame, [], [])).rejected).toBe("G3");
});
