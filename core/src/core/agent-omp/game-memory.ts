import type { parseCommand } from "./game-commands.ts";
import { compileGestures, type Gesture } from "./game-gestures.ts";
import { sameHandle, stillMatches, type Frame } from "./game-screen.ts";

type Command = ReturnType<typeof parseCommand>;
type Entry = {
  id: string;
  line: string;
  gesture: Gesture;
  key: string;
  before: Frame;
  targets: { x: number; y: number }[];
  confirmed: boolean;
};

const limit = 16;
const visibleLimit = 5;

function keyOf(g: Gesture) {
  // A new turn count or winding direction doesn't require learning another circle.
  if (g.action === "circle") return JSON.stringify([g.center, g.radius, g.start ?? "bottom", g.msPerTurn ?? 1200, g.pullPx ?? 0]);
  return JSON.stringify(g);
}

async function compatible(entry: Entry, frame: Frame) {
  try {
    if (await stillMatches(entry.before, frame, entry.targets)) return true;
    const pin = entry.targets[0];
    return entry.gesture.action === "circle" && await sameHandle(entry.before, frame, pin.x, pin.y);
  } catch {
    return false;
  }
}

// A Lite workspace has its own agent. Keep the original reference frames in that
// agent, never in conversation history or a shared/persistent template registry.
export class GestureMemory {
  private entries = new Map<string, Entry>();
  private next = 1;

  private touch(entry: Entry) {
    this.entries.delete(entry.id);
    this.entries.set(entry.id, entry);
  }

  forget(ids: string[]) {
    for (const id of ids) this.entries.delete(id);
  }

  async prepare(commands: Command[], before: Frame, confirm: string[], discard: string[]) {
    this.forget(discard);
    const used = new Set<string>();
    const gestures: Gesture[] = [];
    // A confirmation is valid only for the immediately preceding result.
    // Do not promote a candidate if any reference in this batch is invalid.
    for (const id of confirm) {
      const entry = this.entries.get(id);
      if (!entry || entry.confirmed) return { rejected: id };
    }
    for (const cmd of commands) {
      if (!("use" in cmd)) {
        gestures.push(cmd);
        continue;
      }
      const entry = this.entries.get(cmd.use);
      if (!entry || (!entry.confirmed && !confirm.includes(cmd.use))) return { rejected: cmd.use };
      if (cmd.turns != null && entry.gesture.action !== "circle") return { rejected: cmd.use };
      if (!used.has(entry.id) && !await compatible(entry, before)) return { rejected: cmd.use };
      used.add(entry.id);
      gestures.push(cmd.turns == null ? entry.gesture : { ...entry.gesture, turns: cmd.turns, direction: cmd.direction });
    }
    return { gestures, used: [...used] };
  }

  begin(confirm: string[], used: string[]) {
    for (const entry of this.entries.values()) {
      if (confirm.includes(entry.id)) entry.confirmed = true;
      if (!entry.confirmed) this.entries.delete(entry.id);
    }
    for (const id of used) this.touch(this.entries.get(id)!);
  }

  async learn(before: Frame, lines: string[], commands: Command[]) {
    const proposed: string[] = [];
    for (const [i, gesture] of commands.entries()) {
      if ("use" in gesture || !["circle", "drag", "path"].includes(gesture.action)) continue;
      const key = keyOf(gesture);
      let duplicate = false;
      for (const entry of this.entries.values()) {
        if (entry.key === key && await compatible(entry, before)) {
          duplicate = true;
          break;
        }
      }
      if (duplicate) continue;
      const { steps } = compileGestures({ steps: [gesture] }, before.width, before.height);
      const targets = [steps[0], steps.at(-1)!].map(({ x, y }) => ({ x: x!, y: y! }));
      const id = "G" + this.next++;
      this.entries.set(id, { id, line: lines[i], gesture, key, before, targets, confirmed: false });
      proposed.push(id);
      if (this.entries.size > limit) this.entries.delete(this.entries.keys().next().value!);
      if (proposed.length === visibleLimit) break;
    }
    return proposed;
  }

  async hints(frame: Frame, preview = false) {
    const candidates: Record<string, string> = {}, ready: Record<string, string> = {};
    let remaining = visibleLimit;
    for (const entry of [...this.entries.values()].reverse()) {
      // The completed gesture may have removed its own handle. Show the
      // candidate for confirmation, but never authorize replay on that basis.
      if (entry.confirmed ? !await compatible(entry, frame) : preview) continue;
      (entry.confirmed ? ready : candidates)[entry.id] = entry.line;
      if (!--remaining) break;
    }
    return {
      ...(Object.keys(candidates).length ? { candidates } : {}),
      ...(Object.keys(ready).length ? { ready } : {}),
    };
  }
}
