import type { Gesture } from "./game-gestures.ts";

export const COMMAND_HELP = [
  "Each step is one space-separated command. [] means optional, omit brackets.",
  "Click c x y [count [ms]], move m x y [ms], hold h x y [ms], drag d x y x2 y2 [ms], swipe s x y x2 y2 [ms].",
  "Scroll v x y pixels over a point (positive down, negative up, 1–5000 in magnitude).",
  "Path p ms [smooth] x y x2 y2 ... (literal smooth rounds corners).",
  "Circle o x y radius turns cw|ccw [msPerTurn [pullPx [bottom|top|left|right]]] (center x y, default 1200 ms, no outward pull, starts at bottom).",
  "Key k key [ms], wait w ms. Replay G1 or override a circle with G1 turns cw|ccw.",
].join(" ");

type Reference = { use: string; turns?: number; direction?: "clockwise" | "counterclockwise" };

// Parse only one instruction. The expanded batch still goes through the same
// gesture schema and viewport/time checks, including every recalled gesture.
export function parseCommand(line: string): Gesture | Reference {
  if (/[\r\n]/.test(line)) throw Error("Use one command per step");
  const [op, ...args] = line.trim().split(/[ \t]+/);
  let i = 0;
  function number(integer = false) {
    const token = args[i++];
    const value = Number(token);
    if (!/^\d+(?:\.\d+)?$/.test(token) || value > Number.MAX_SAFE_INTEGER ||
        (integer && (!Number.isInteger(value) || value < 1))) {
      throw Error(`Invalid ${op} argument ${i}: expected ${integer ? "positive integer" : "nonnegative number"}`);
    }
    return value;
  }
  const point = () => [number(), number()];
  const duration = () => i < args.length ? { durationMs: number(true) } : {};
  function winding() {
    const turns = number(true);
    const dir = args[i++];
    if (turns > 16 || (dir !== "cw" && dir !== "ccw")) throw Error("Expected 1-16 turns and cw or ccw");
    return { turns, direction: dir === "cw" ? "clockwise" as const : "counterclockwise" as const };
  }

  let result: Gesture | Reference;
  switch (op) {
    case "c":
      result = { action: "click", at: point(), ...(i < args.length ? { count: number(true) } : {}), ...duration() };
      break;
    case "m":
    case "h":
      result = { action: op === "m" ? "move" : "hold", at: point(), ...duration() };
      break;
    case "d":
    case "s":
      result = { action: op === "d" ? "drag" : "swipe", from: point(), to: point(), ...duration() };
      break;
    case "v": {
      const at = point();
      const token = args[i++];
      const wheelY = Number(token);
      if (!/^-?\d+$/.test(token) || !wheelY || Math.abs(wheelY) > 5000) {
        throw Error("Expected nonzero integer scroll distance from -5000 to 5000");
      }
      result = { action: "scroll", at, wheelY };
      break;
    }
    case "p": {
      const durationMs = number(true);
      const smooth = args[i] === "smooth";
      if (smooth) i++;
      const points = [point(), point()];
      while (i < args.length) points.push(point());
      result = { action: "path", durationMs, smooth, points };
      break;
    }
    case "o": {
      result = { action: "circle", center: point(), radius: number(), ...winding() };
      if (i < args.length) result.msPerTurn = number(true);
      if (i < args.length) result.pullPx = number();
      if (i < args.length) {
        const start = args[i++];
        if (start !== "bottom" && start !== "top" && start !== "left" && start !== "right") {
          throw Error("Expected bottom, top, left or right");
        }
        result.start = start;
      }
      break;
    }
    case "k":
      if (!args.length) throw Error("Expected key");
      result = { action: "key", key: args[i++], ...duration() };
      break;
    case "w":
      result = { action: "wait", durationMs: number(true) };
      break;
    default:
      if (!/^G[1-9]\d*$/.test(op) || !Number.isSafeInteger(Number(op.slice(1)))) throw Error("Unknown game command");
      result = { use: op, ...(args.length ? winding() : {}) };
  }
  if (i !== args.length) throw Error(`Unexpected extra arguments for ${op}`);
  return result;
}
