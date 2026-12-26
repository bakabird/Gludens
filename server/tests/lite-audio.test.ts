import { expect, test } from "bun:test";
import { LiteAudio } from "../src/server/lite-audio.ts";

test("audio follows capture timestamps across silence, overlaps and video frame boundaries", () => {
  const audio = new LiteAudio(48000, 1000, 15);
  audio.push(990, Buffer.alloc(480 * 4, 9)); // before recording
  expect(audio.render()).toEqual(Buffer.alloc(3200 * 4));
  expect(audio.hasSound).toBe(false);
  audio.push(1100, Buffer.alloc(1920 * 4, 1));
  audio.push(1135, Buffer.alloc(480 * 4, 2));
  expect(audio.render()).toEqual(Buffer.concat([Buffer.alloc(1600 * 4), Buffer.alloc(1600 * 4, 1)]));
  expect(audio.hasSound).toBe(true);
  expect(audio.render()).toEqual(Buffer.concat([
    Buffer.alloc(320 * 4, 1), Buffer.alloc(240 * 4, 2), Buffer.alloc(2640 * 4),
  ]));
  audio.push(1100, Buffer.alloc(1920 * 4, 1)); // late duplicate
  expect(audio.render()).toEqual(Buffer.alloc(3200 * 4));
});

test("fractional samples per frame do not accumulate drift", () => {
  const audio = new LiteAudio(22050, 0, 24);
  let bytes = 0;
  for (let frame = 0; frame < 24 * 60; frame++) bytes += audio.render().length;
  expect(bytes).toBe(22050 * 60 * 4);
  expect(audio.hasSound).toBe(false);
});
