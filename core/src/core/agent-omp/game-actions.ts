import { setTimeout as sleep } from "node:timers/promises";
import type { BrowserInputStep } from "@ludens/protocol/viewport";
import type { ExecutionResult } from "@ludens/baseware/contracts";
import type { CustomTool } from "@oh-my-pi/pi-coding-agent";
import * as z from "@oh-my-pi/omptype/zod";
import type { Cycle, ExtensionHost } from "./extension.ts";
import type { EventTrace } from "../storage/events.ts";
import { compileGestures } from "./game-gestures.ts";
import { COMMAND_HELP, parseCommand } from "./game-commands.ts";
import { GestureMemory } from "./game-memory.ts";
import { stillMatches, validateWatch, watchScreen, type Frame } from "./game-screen.ts";

type Observation = Awaited<ReturnType<typeof watchScreen>>;
type Done = (Observation & { capturedAt: number }) | { error: string };
type Pending = { epoch: string; actionId: string; preview: Frame; before: Frame; pins: Set<string>; done: Promise<Done>; at: number };
const textSchema = z.object({ text: z.string().min(1).max(128) });

const ids = z.array(z.string().regex(/^G[1-9][0-9]*$/)).max(16).nullable().optional();
const actionSchema = z.object({
  steps: z.array(z.string().min(1).max(2048)).min(1).max(16),
  confirm: ids,
  discard: ids,
  watch: z.object({
    region: z.array(z.number().int()).min(4).max(4),
    timeoutMs: z.number().int().min(100).max(3000),
  }).nullable().optional(),
});

export function createGameActions(runtime: ExtensionHost, cycle: () => Cycle, trace: (id: string) => EventTrace) {
  const memory = new GestureMemory();
  let pending: Pending | undefined;
  const current = () => pending?.epoch === cycle().epoch ? pending : undefined;
  async function invoke(name: string, args: unknown, signal: AbortSignal, parent: EventTrace) {
    signal.throwIfAborted();
    if (!runtime.callController || !parent.epoch || parent.epoch !== cycle().epoch || cycle().purpose) throw Error("Inactive game");
    const result = await runtime.callController("controller/" + name, args, parent.epoch, signal, parent) as ExecutionResult;
    signal.throwIfAborted();
    if (result.status !== "completed" || result.exitCode || result.result?.isError || result.result?.structuredContent?.cancelled) {
      throw Error(result.stderr || "Controller interrupted");
    }
    return result;
  }
  async function capture(signal: AbortSignal, parent: EventTrace): Promise<Frame> {
    // Force a new compositor shot. The live screencast caches JPEG frames across input.
    const r = await invoke("screen.capture", { format: "png" }, signal, parent);
    const block = r.result?.content.find(c => c.type === "image");
    const { width, height, seq, url } = r.result?.structuredContent ?? {};
    if (!block || block.type !== "image" || typeof width !== "number" || typeof height !== "number" ||
        typeof seq !== "number" || typeof url !== "string") throw Error("Missing browser frame");
    const path = r.observations?.[0]?.path;
    const data = block.data || (path && (await Bun.file(path).bytes()).toBase64());
    if (!data) throw Error("Empty browser frame");
    // Keep screenshot coordinates intact, but avoid streaming full PNGs through model history.
    const encoded = await new Bun.Image(Buffer.from(data, "base64")).jpeg({ quality: 87 }).bytes();
    return { width, height, seq, url, image: { type: "image", mimeType: "image/jpeg", data: encoded.toBase64() } };
  }
  async function reply(frame: Frame, status: string, previous?: Frame, observation?: Observation) {
    const details = {
      status,
      ...await memory.hints(frame, status.startsWith("In progress")),
      ...(observation ? { screen: observation.status, changed: observation.changed } : {}),
      seq: frame.seq, width: frame.width, height: frame.height,
      remainingSeconds: runtime.status().remainingSeconds, previousFinal: previous?.seq,
    };
    return { content: [
      ...(previous && previous.image.data !== frame.image.data ? [{ type: "text" as const, text: "Previous action finished." }, previous.image] : []),
      { type: "text" as const, text: JSON.stringify(details) }, frame.image,
    ], details };
  }
  async function finish() {
    const p = current();
    if (!p) return;
    const result = await p.done;
    if (pending === p) pending = undefined;
    if ("error" in result) throw Error(result.error);
    return { ...p, final: result.frame, observation: result };
  }

  async function run(id: string, input: unknown, typing: boolean, toolSignal?: AbortSignal) {
    const parent = trace(id);
    const { signal: lease, epoch } = cycle();
    const signal = toolSignal ? AbortSignal.any([lease, toolSignal]) : lease;
    const prior = await finish();
    const before = await capture(signal, parent);
    const reject = (reason: string) => {
      runtime.record("game_action_rejected", { actionId: id, previous: prior?.actionId, reason }, parent);
      return reply(before, "NOT executed. " + reason, prior?.final);
    };
    if (prior && (before.width !== prior.preview.width || before.height !== prior.preview.height || before.url !== prior.preview.url)) {
      return reject("Viewport or page changed.");
    }
    const batch = typing ? undefined : actionSchema.parse(input);
    const text = typing ? textSchema.parse(input) : undefined;
    const watch = batch?.watch ?? undefined;
    if (watch) validateWatch(watch, before.width, before.height);
    const confirm = batch?.confirm ?? [], discard = batch?.discard ?? [];
    if (prior && confirm.length) return reject("Inspect the completed action before confirming gestures.");
    const lines = batch?.steps ?? [];
    const commands = lines.map(line => parseCommand(line));
    const plan = await memory.prepare(commands, before, confirm, discard);
    if (!plan.gestures) return reject(plan.rejected + " unavailable or target changed. Replan from the latest image.");
    const { gestures, used } = plan;
    const actions = typing ? ["type"] : gestures.map(g => g.action);
    const { steps, durationMs, pins } = typing ? { steps: [], durationMs: 0, pins: new Map<BrowserInputStep, string>() } : compileGestures({ steps: gestures }, before.width, before.height);
    const targets = steps.filter(s => s.mouseButton);
    if (prior) {
      // A held cursor can hide a circular drag handle. Compare a repeated
      // handle against its resting appearance instead of the moving pointer.
      const isPin = (target: BrowserInputStep) => prior.pins.has(pins.get(target) ?? "");
      const handles = targets.filter(isPin);
      const valid = !typing && !gestures.some(g => g.action === "key") && performance.now() - prior.at < 9000 &&
        await stillMatches(prior.preview, prior.final, targets.filter(t => !isPin(t))).catch(() => false) &&
        (!handles.length || await stillMatches(prior.before, prior.final, handles).catch(() => false)) &&
        await stillMatches(prior.final, before, targets).catch(() => false);
      if (!valid) return reject("Preview expired or screen changed. Decide again from this image.");
    }
    signal.throwIfAborted();
    const start = performance.now();
    memory.begin(confirm, used);
    const args = text ?? { steps };
    runtime.record("game_action_start", { actionId: id, actions, durationMs, confirm, discard, used, watch, gestures: typing ? undefined : gestures }, parent);
    const done: Promise<Done> = (async () => {
      let outcome = "error";
      try {
        await invoke(typing ? "keyboard.type" : "input.play", args, signal, parent);
        outcome = "success";
      } finally {
        runtime.record("game_action_end", { actionId: id, actions, durationMs: performance.now() - start,
          outcome: signal.aborted ? "cancelled" : outcome }, parent);
      }
      const observed = await watchScreen(before, () => capture(signal, parent), signal, watch);
      const capturedAt = performance.now();
      const { frame, status, samples, changed } = observed;
      signal.throwIfAborted();
      const failed = !changed || (watch != null && status !== "changed");
      if (failed) memory.forget(used);
      const proposed = !failed && before.url === frame.url && before.width === frame.width && before.height === frame.height
        ? await memory.learn(before, lines, commands) : [];
      runtime.record("game_action_frame", { actionId: id, seq: frame.seq, status, samples, changed, proposed,
        invalidated: failed ? used : [], elapsedMs: performance.now() - start }, parent);
      return { ...observed, capturedAt };
    })().catch(error => {
      memory.forget(used);
      return { error: String(error) };
    });

    // Release the model for one speculative turn. The exclusive next tool joins
    // the in-flight operation and validates its proposal before dispatch.
    if (!watch && durationMs >= 2800 && gestures.some(g => ["drag", "circle", "path", "swipe", "hold"].includes(g.action))) {
      const early = await Promise.race([done, sleep(Math.max(600, durationMs - 3000), undefined, { signal })]);
      if (!early) {
        const preview = await capture(signal, parent).catch(() => undefined);
        if (preview && performance.now() - start < durationMs - 200) {
          pending = { epoch, actionId: id, preview, before, pins: new Set(pins.values()), done, at: performance.now() };
          runtime.record("game_action_preview", { actionId: id, seq: preview.seq, remainingMs: durationMs - (performance.now() - start) }, parent);
          return reply(preview, "In progress. Plan a safe next gesture now, or observe to inspect completion. Do not repeat this batch.", prior?.final);
        }
      }
    }
    const result = await done;
    if ("error" in result) throw Error(result.error);
    return reply(result.frame, "Completed", prior?.final, result);
  }
  const action: CustomTool<typeof actionSchema> = {
    name: "game_action", label: "Game Action", parameters: actionSchema, strict: false, loadMode: "essential",
    description: "One batch per turn, 1-16 short strings in steps, screenshot pixels, max 20s. " + COMMAND_HELP +
      " Only after seeing the intended progress, confirm candidate IDs on the next call (confirm:[\"G1\"]). Reuse in steps when the original control is visible. Discard failed IDs via discard. " +
      "Optionally watch:{region:[x,y,width,height],timeoutMs:1000} for the area to change and settle before returning the final screen. Timeout does not retry. Without watch, long motions may preview early. Plan one safe batch ahead or observe to finish. Replan on rejection.",
    execute: (id, params, _update, _ctx, signal) => run(id, params, false, signal),
  };
  const type: CustomTool<typeof textSchema> = {
    name: "game_type", label: "Game Text", parameters: textSchema, loadMode: "essential",
    description: "Enter short game text in a focused text box and return the screen.",
    execute: (id, params, _update, _ctx, signal) => run(id, params, true, signal),
  };
  async function finishObservation(id: string, toolSignal?: AbortSignal) {
    const prior = await finish();
    if (!prior) return;
    const lease = cycle().signal;
    const signal = toolSignal ? AbortSignal.any([lease, toolSignal]) : lease;
    signal.throwIfAborted();
    if (performance.now() - prior.observation.capturedAt > 250) {
      return reply(await capture(signal, trace(id)), "Completed", prior.final, prior.observation);
    }
    return reply(prior.final, "Completed", undefined, prior.observation);
  }
  return { tools: [action, type], finish, finishObservation };
}
