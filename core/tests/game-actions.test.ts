import { test, expect } from "bun:test";
import { encodeRawPng } from "@oh-my-pi/pi-coding-agent/utils/png-encode";
import { createGameActions } from "../src/core/agent-omp/game-actions.ts";
import { stillMatches } from "../src/core/agent-omp/game-screen.ts";
import { compileGestures } from "../src/core/agent-omp/game-gestures.ts";

function frame(color: number, x0 = 0, y0 = 0, size = 100) {
  const raw = new Uint8Array(100 * 100 * 3);
  for (let y = y0; y < y0 + size; y++) for (let x = x0; x < x0 + size; x++) raw.fill(color, (100*y+x)*3, (100*y+x)*3+3);
  const data = Buffer.from(encodeRawPng(raw, 100, 100, 3)).toString("base64");
  return { image: { type: "image" as const, mimeType: "image/png", data }, width: 100, height: 100, url: "http://local", seq: 1 };
}
const blank = frame(0), dialog = frame(255);
test("screen guard rejects a changed control, a dialog or navigation but tolerates distant motion", async () => {
  const targets = [{ x: 50, y: 50 }];
  expect(await stillMatches(blank, frame(255, 47, 47, 6), targets)).toBe(false);
  expect(await stillMatches(blank, frame(255, 2, 2, 5), targets)).toBe(true);
  expect(await stillMatches(blank, dialog, targets)).toBe(false);
  expect(await stillMatches(blank, { ...blank, url: "https://elsewhere" }, targets)).toBe(false);
});

function fixture() {
  const control = new AbortController();
  const sent: string[] = [], events: string[] = [];
  let screen = blank, seq = 0;
  const batches: unknown[] = [];
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let afterInput: typeof blank | undefined;
  const api = createGameActions({
    status: () => ({ runId: "run", remainingSeconds: 20 }), diagnostics: "normal",
    record: type => events.push(type), stop: async () => {}, perceptionInjectionEnabled: () => true,
    async callController(id, args, epoch, signal) {
      expect(epoch).toBe("session");
      if (id === "controller/screen.capture") {
        expect(args).toEqual({ format: "png" });
        return { status: "completed", result: { content: [screen.image], structuredContent: { ...screen, seq: ++seq } } };
      }
      sent.push(id);
      batches.push(args);
      started.resolve();
      if (sent.length === 1) await gate.promise;
      if (afterInput) screen = afterInput;
      afterInput = undefined;
      signal.throwIfAborted();
      return { status: "completed" };
    },
  }, () => ({ epoch: "session", signal: control.signal }), () => ({ epoch: "session" }));
  const [action, type] = api.tools;
  const call = (steps: string[], options = {}) => action.execute("test", { steps, ...options } as never, undefined, {} as never);
  const result = async (steps: string[], options = {}) => {
    const res = await call(steps, options);
    return JSON.parse((res.content.find(c => c.type === "text") as {text: string}).text);
  };
  return { sent, events, control, batches, result, finish: api.finishObservation, started: started.promise,
    respond: (next: typeof blank) => { afterInput = next; },
    release: (next = blank) => { screen = next; gate.resolve(); },
    run: (long = false) => call([long ? "h 50 50 3000" : "c 50 50"]),
    call,
    screen: (next: typeof blank) => { screen = next; },
    type: () => type.execute("text", { text: "春色" } as never, undefined, {} as never),
  };
}
test("a speculative turn can start before release, but input waits for completion", async () => {
  const f = fixture();
  const preview = await f.run(true);
  expect(preview.content.at(-1)?.type).toBe("image");
  expect(f.events).toEqual(["game_action_start","game_action_preview"]);
  const next = f.run();
  await Bun.sleep(10);
  expect(f.sent).toHaveLength(1);
  f.release();
  const result = await next;
  expect(result.content.at(-1)?.type).toBe("image");
  expect(f.sent).toHaveLength(2);
  expect(f.events.indexOf("game_action_frame")).toBeLessThan(f.events.lastIndexOf("game_action_start"));
  expect((await f.type()).content.at(-1)?.type).toBe("image");
  expect(f.sent.at(-1)).toBe("controller/keyboard.type");
});
test("changed screen drops a planned click and returns the new frame", async () => {
  const f = fixture();
  await f.run(true);
  f.release(dialog);
  expect((await f.run()).content.at(-1)?.type).toBe("image");
  expect(f.sent).toHaveLength(1);
  expect(f.events.at(-1)).toBe("game_action_rejected");
});
test("a handoff prevents a queued click", async () => {
  const f = fixture();
  await f.run(true);
  const next = f.run();
  f.control.abort();
  f.release();
  await expect(next).rejects.toThrow();
  expect(f.sent).toHaveLength(1);
});

test("a moving handle can return to its original position between repeated circles", async () => {
  const f = fixture();
  const turn = "o 50 50 20 1 cw ";
  const preview = f.call([turn + "3000"]);
  await Bun.sleep(100);
  f.screen(frame(240, 48, 68, 5));
  await preview;
  f.release();
  const result = await f.call([turn + "700"]);
  expect(result.content.at(-1)?.type).toBe("image");
  expect(f.sent).toEqual(["controller/input.play","controller/input.play"]);
});

test("previews never authorize typing, and a rejected proposal is never retried", async () => {
  const f = fixture();
  await f.run(true);
  f.release();
  await f.type();
  expect(f.sent).toHaveLength(1);
  expect(f.events.at(-1)).toBe("game_action_rejected");
  await f.run();
  expect(f.sent).toEqual(["controller/input.play","controller/input.play"]);
});

test("validation errors have no input side effects", async () => {
  const f = fixture();
  await expect(f.call(["c 1 1", "c 100 1"])).rejects.toThrow();
  expect(f.sent).toHaveLength(0);
});

const circle = "o 50 50 20 1 ccw 600 4";
const progress = frame(255, 4, 4, 12);
const watch = { region: [0,0,20,20], timeoutMs: 600 };

test("a candidate needs confirmation and replays the same full pointer trajectory with overridden turns", async () => {
  const f = fixture();
  const pending = f.result([circle, circle], { watch });
  await f.started;
  f.release(progress);
  expect(await pending).toMatchObject({ candidates: { G1: circle }, screen: "changed" });
  expect((await f.result(["c 1 2", "G1"])).status).toContain("NOT executed");
  expect(f.sent).toHaveLength(1);
  await expect(f.call(["G1 16 cw", "w 12000"], { confirm: ["G1"] })).rejects.toThrow();
  expect((await f.result(["G1"])).status).toContain("NOT executed");
  expect(f.sent).toHaveLength(1);
  f.respond(blank);
  const reuse = f.result(["G1 2 cw"], { confirm: ["G1"], watch });
  expect(await reuse).toMatchObject({ ready: { G1: circle }, screen: "changed" });
  const { steps } = compileGestures({ steps: [{action:"circle", center:[50,50], radius:20,
    turns:2, direction:"clockwise", msPerTurn:600, pullPx:4}] }, 100, 100);
  expect(f.batches[1]).toEqual({ steps });
  for (const altered of [dialog, frame(255, 48, 68, 5), { ...blank, url: "http://other" }]) {
    f.screen(altered);
    expect((await f.result(["G1"])).status).toContain("NOT executed");
  }
  f.screen(blank);
  expect(f.sent).toHaveLength(2);
  const other = fixture();
  expect((await other.result(["G1"])).status).toContain("NOT executed");
  expect(other.sent).toHaveLength(0);
  const timeout = await f.result(["G1"], { watch: { ...watch, timeoutMs: 150 } });
  expect(timeout.screen).toBe("timeout");
  expect(timeout.ready).toBeUndefined();
  expect((await f.result(["G1"])).status).toContain("NOT executed");
  expect(f.sent).toHaveLength(3);
});

test("observe after a preview delivers candidates only after motion ends", async () => {
  const f = fixture();
  const line = "d 10 50 80 50 3100";
  const preview = await f.result([line]);
  expect(preview.candidates).toBeUndefined();
  f.release(progress);
  const result = await f.finish("observe");
  expect(result?.details.candidates).toEqual({G1: line});
  expect((await f.result(["G1 2 cw"], { confirm: ["G1"] })).status).toContain("NOT executed");
  await f.result(["w 50"], {confirm:["G1"]});
  await f.result(["w 50"], {discard:["G1"]});
  expect((await f.result(["G1"])).status).toContain("NOT executed");
  expect(f.sent).toHaveLength(3);
});

test("watch validates bounds before dispatch and never learns from unchanged inputs", async () => {
  const f = fixture();
  await expect(f.call([circle], { watch: { ...watch, region:[90,90,20,30] } })).rejects.toThrow();
  expect(f.sent).toHaveLength(0);
  f.release();
  const result = await f.result([circle]);
  expect(result.candidates).toBeUndefined();
  expect(result.changed).toBe(false);
  expect((await f.result(["G1"], {confirm:["G1"]})).status).toContain("NOT executed");
  expect(f.sent).toHaveLength(1);
});
