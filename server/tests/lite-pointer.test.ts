import { expect, test } from "bun:test";
import type { BrowserHostPointerEvent } from "@ludens/protocol/viewport";
import { LitePointer } from "../src/server/lite-pointer.ts";

const event: BrowserHostPointerEvent = {
  sessionId: "test", event: "pointer", timestampMs: 0, action: "move", buttons: 0, hidden: false,
  x: 60, y: 50, width: 390, height: 844,
};

test("recording follows the actual pointer, scales the hotspot and never guesses the first position", () => {
  const pointer = new LitePointer(780, 1688);
  const alpha = (time: number, x: number, y: number) => pointer.render(time, false)[4*(y*780+x)+3];
  expect(pointer.render(0, false).some(Boolean)).toBe(false);
  pointer.push(event, 10);
  pointer.push({...event, x: 160, action:"down", buttons:1}, 300);
  expect(alpha(100,124,109)).toBe(255);
  expect(alpha(225,224,109)).toBe(255);
  expect(alpha(300,324,109)).toBe(255);
  expect(alpha(300,310,100)).toBeGreaterThan(0);
});

test("a sub-frame click persists, fades at its original position and does not follow the cursor", () => {
  const pointer = new LitePointer(390,844);
  pointer.push({...event, action:"down", buttons:1}, 100);
  pointer.push({...event, action:"up"}, 105);
  pointer.push({...event, x:200}, 175);
  const alpha = (time: number, x: number, y: number) => pointer.render(time,false)[4*(y*390+x)+3];
  expect(alpha(200,43,50)).toBeGreaterThan(120);
  expect(alpha(200,204,56)).toBeGreaterThan(0);
  expect(alpha(700,43,50)).toBe(0);
  expect(alpha(700,204,56)).toBeGreaterThan(0);
});

test("CSS visibility and pointer lock suppress duplicate cursors, held drags track input", () => {
  const pointer = new LitePointer(390,844);
  pointer.push({...event, hidden:true}, 10);
  expect(pointer.render(10,false).some(Boolean)).toBe(false);
  pointer.push({...event, action:"visibility"}, 30);
  expect(pointer.render(30,false).some(Boolean)).toBe(true);
  expect(pointer.render(31,true).some(Boolean)).toBe(false);
  pointer.push({...event, action:"down",buttons:1}, 100);
  pointer.push({...event, x:300,buttons:1}, 900);
  expect(pointer.render(860,false)[4*(50*390+50)+3]).toBeGreaterThan(0);
  expect(pointer.render(900,false)[4*(50*390+290)+3]).toBeGreaterThan(0);
  pointer.push({...event, action:"up",x:300}, 901);
  expect(pointer.render(902,false)[4*(50*390+290)+3]).toBe(0);
});
