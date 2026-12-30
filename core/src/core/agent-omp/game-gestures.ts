import * as z from "@oh-my-pi/omptype/zod";
import type { BrowserInputStep } from "@ludens/protocol/viewport";

const MAX_MS = 20_000;
const point = z.array(z.number()).min(2).max(2);
const gesture = z.object({
  action: z.enum(["click", "move", "hold", "drag", "swipe", "scroll", "circle", "path", "key", "wait"]),
  at: point.nullable().optional(),
  wheelY: z.number().int().min(-5000).max(5000).refine(n => n !== 0).optional(),
  count: z.number().int().min(1).max(5).nullable().optional(),
  from: point.nullable().optional(),
  to: point.nullable().optional(),
  center: point.nullable().optional(),
  radius: z.number().min(1).nullable().optional(),
  turns: z.number().int().min(1).max(16).nullable().optional(),
  direction: z.enum(["clockwise", "counterclockwise"]).nullable().optional(),
  start: z.enum(["bottom", "left", "top", "right"]).nullable().optional(),
  msPerTurn: z.number().int().min(300).max(6000).nullable().optional(),
  pullPx: z.number().min(0).nullable().optional(),
  points: z.array(point).min(2).max(96).nullable().optional(),
  smooth: z.boolean().nullable().optional(),
  key: z.string().nullable().optional(),
  durationMs: z.number().int().min(1).max(MAX_MS).nullable().optional(),
});
export const gameGestureSchema = z.object({ steps: z.array(gesture).min(1).max(16) });
export type Gesture = z.infer<typeof gesture>;

type Point = number[];
const mix = (a: Point, b: Point, t: number) => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];

// Corner cutting keeps the interpolated stroke inside the control polygon.
function smoothPath(points: Point[]): Point[] {
  const result = [points[0]];
  for (let i = 1; i < points.length; i++) {
    result.push(mix(points[i - 1], points[i], 0.25), mix(points[i - 1], points[i], 0.75));
  }
  result.push(points.at(-1)!);
  return result;
}

function required<T>(value: T | null | undefined, field: string): T {
  if (value == null) throw new Error("Missing " + field);
  return value;
}

/** Compile the entire batch before dispatch, including bounds checks on every gesture. */
export function compileGestures(input: unknown, width: number, height: number): { steps: BrowserInputStep[]; durationMs: number; pins: Map<BrowserInputStep, string> } {
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error("Invalid viewport");
  const actions = gameGestureSchema.parse(input).steps;
  const steps: BrowserInputStep[] = [];
  const pins = new Map<BrowserInputStep, string>();
  let time = 0;
  let cursor: Point | undefined;

  function check(p: Point) {
    if (p.length !== 2 || !(p[0] >= 0 && p[0] <= width - 1 && p[1] >= 0 && p[1] <= height - 1)) {
      throw new Error("Point outside viewport: " + JSON.stringify(p));
    }
    return p;
  }
  function put(p: Point, offset = 0, hold?: number) {
    cursor = check(p);
    steps.push({ atMs: time + Math.round(offset), x: Math.round(p[0]), y: Math.round(p[1]),
      ...(hold == null ? {} : { mouseButton: "left" as const, durationMs: hold }) });
  }
  // input.play orders equal timestamps by insertion. Leave time for the last move before mouseUp.
  const release = 24;
  function stroke(points: Point[], ms: number, press = true) {
    const lengths = [0];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      lengths.push(lengths[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    const total = lengths.at(-1)!;
    if (!total || ms < 32) throw new Error("Stroke needs distinct points and at least 32 ms");
    put(points[0], 0, press ? ms + release : undefined);
    // Keep each waypoint, even a sharp corner between two scheduled samples.
    for (let i = 1; i < points.length; i++) {
      const start = ms * lengths[i - 1] / total;
      const end = ms * lengths[i] / total;
      const n = Math.ceil((end - start) / 20);
      for (let j = 1; j < n; j++) {
        put(mix(points[i - 1], points[i], j / n), start + (end - start) * j / n);
      }
      if (n > 0) put(points[i], end);
    }
    time += ms + (press ? release : 0);
  }

  for (const [i, g] of actions.entries()) {
    if (i > 0 && actions[i - 1].action !== "wait" && g.action !== "wait") time += 110;
    switch (g.action) {
      case "click":
      case "hold": {
        const ms = g.durationMs ?? (g.action === "hold" ? 600 : 80);
        const count = g.action === "click" ? g.count ?? 1 : 1;
        for (let n = 0; n < count; n++) {
          if (n) time += 90;
          put(required(g.at, "at"), 0, ms);
          time += ms;
        }
        break;
      }
      case "move": {
        const target = check(required(g.at, "at"));
        const origin = g.from ?? cursor;
        if (origin && (origin[0] !== target[0] || origin[1] !== target[1])) {
          stroke([check(origin), target], g.durationMs ?? 220, false);
        } else put(target);
        break;
      }
      case "drag":
      case "swipe":
        stroke([check(required(g.from, "from")), check(required(g.to, "to"))],
          g.durationMs ?? (g.action === "swipe" ? 190 : 550));
        break;
      case "scroll": {
        cursor = check(required(g.at, "at"));
        steps.push({ atMs: time, x: Math.round(cursor[0]), y: Math.round(cursor[1]), wheelY: required(g.wheelY, "wheelY") });
        break;
      }
      case "path": {
        const points = required(g.points, "points").map(check);
        stroke(g.smooth ? smoothPath(points) : points, g.durationMs ?? 700);
        break;
      }
      case "circle": {
        const [x, y] = check(required(g.center, "center"));
        const radius = required(g.radius, "radius");
        if (!(radius <= Math.min(x, y, width - 1 - x, height - 1 - y))) throw new Error("Circle outside viewport");
        const turns = g.turns ?? 1, pace = g.msPerTurn ?? 1200, pull = g.pullPx ?? 0;
        const start = { bottom: 0, left: 1, top: 2, right: 3 }[g.start ?? "bottom"];
        const direction = g.direction === "counterclockwise" ? -1 : 1;
        const position = (turn: number, r = radius) => {
          const angle = (start / 4 + direction * turn) * 2 * Math.PI;
          return [x - r * Math.sin(angle), y + r * Math.cos(angle)];
        };
        const orbit = pace - (pull ? Math.min(160, Math.floor(pace / 4)) : 0);
        const n = Math.max(24, Math.ceil(orbit / 20));
        put(position(0), 0, turns * pace + release);
        pins.set(steps.at(-1)!, [x, y, radius, start].join(","));
        for (let turn = 0; turn < turns; turn++) {
          for (let j = 1; j <= n; j++) put(position(j / n), turn * pace + orbit * j / n);
          if (pull) {
            put(position(0, radius + pull), turn * pace + (orbit + pace) / 2);
            put(position(0), (turn + 1) * pace);
          }
        }
        time += turns * pace + release;
        break;
      }
      case "key": {
        const key = required(g.key, "key");
        if (!/^(?:[a-zA-Z0-9 ]|Arrow(?:Left|Right|Up|Down)|Space|Enter|Escape)$/.test(key)) {
          throw new Error("Unsupported game key");
        }
        const ms = g.durationMs ?? 100;
        steps.push({ atMs: time, keys: [key], durationMs: ms });
        time += ms;
        break;
      }
      case "wait":
        time += required(g.durationMs, "durationMs");
        steps.push({ atMs: time });
        break;
    }
    if (time > MAX_MS) throw new Error("Split batches longer than 20 seconds");
  }
  return { steps, durationMs: time, pins };
}
