import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  compactRecordingId, isLiteRecordingId, LITE_PROMPT_LIMIT, LITE_TASK_ID as taskId,
  type LiteTask, type LiteTaskInput,
} from "@ludens/protocol/app-rpc";
import { isOmpEffort, isOmpServiceTier } from "@ludens/protocol/ludens";
import type { RpcRouterContext } from "./rpc-router.ts";
import { startLiteRecording } from "./lite-recorder.ts";
import { prepareLiteWorkspace } from "./lite-workspace.ts";

const videoPath = (home: string, id: string) => join(home, "lite", "recordings", id + ".mp4");

export async function liteMedia(home: string, id: string) {
  const missing = Object.assign(new Error("Recording not found"), { status: 404 });
  if (!isLiteRecordingId(id)) throw missing;
  const file = videoPath(home, id);
  const stat = await lstat(file).catch(() => null);
  if (!stat?.isFile() || !stat.size) throw missing;
  return { file, mediaType: "video/mp4", size: stat.size };
}

export function parseLiteInput(raw: Record<string, unknown>): LiteTaskInput {
  const { model, seconds, portrait, effort, serviceTier } = raw;
  let target: Pick<LiteTaskInput, "url" | "portrait" | "mode" | "app">;
  if (raw.mode === "app") {
    const app = raw.app as Record<string, unknown> | null;
    if (!app || typeof app.id !== "string" || !taskId.test(app.id) ||
        typeof app.name !== "string" || !app.name.trim() || app.name.length > 256 || /[\x00-\x1f]/.test(app.name)) {
      throw new Error("请选择已打开的应用窗口");
    }
    const kind = app.kind === "edge-tab" || app.kind === "edge-window" || app.kind === "browser-window" ? app.kind : undefined;
    target = { mode: "app", app: {id: app.id, name: app.name, ...(kind && {kind})}, url: "", portrait: false };
  } else {
    if (raw.mode !== undefined && raw.mode !== "browser") throw new Error("无效的运行模式");
    const url = typeof raw.url === "string" && raw.url.length <= 2000 ? URL.parse(raw.url) : null;
    if (!url || url.href.length > 2000 || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("请输入不含账号密码的 HTTP 或 HTTPS 地址");
    }
    if (typeof portrait !== "boolean") throw new Error("请选择浏览器尺寸");
    target = { url: url.href, portrait };
  }
  if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 1 || seconds > 86400) {
    throw new Error("运行时长须为 1 至 86400 秒的整数");
  }
  if (typeof model !== "string" || !model.trim()) {
    throw new Error("请选择模型");
  }
  if (raw.prompt !== undefined && (typeof raw.prompt !== "string" ||
      raw.prompt.length > LITE_PROMPT_LIMIT || raw.prompt.includes("\0"))) {
    throw new Error(`游玩提示须为不超过 ${LITE_PROMPT_LIMIT} 字的文本，不能包含空字符`);
  }
  if (effort !== undefined && !isOmpEffort(effort)) throw new Error("无效的推理强度");
  if (serviceTier !== undefined && !isOmpServiceTier(serviceTier)) throw new Error("无效的服务档位");
  const prompt = raw.prompt?.trim();
  return { ...target, seconds, model, ...(prompt ? { prompt } : {}),
    ...(effort ? { effort } : {}), ...(serviceTier ? { serviceTier } : {}) };
}

const engines = { prepareLiteWorkspace, startLiteRecording };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const isActive = (task: LiteTask) => ["preparing", "running", "finishing"].includes(task.status);

// Owned by the server, independent of which tab started the run.
export class LiteTasks {
  private readonly tasks = new Map<string, LiteTask>();
  private readonly jobs = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private readonly directory: string;
  private loading?: Promise<void>;
  private closing = false;

  constructor(private ctx: RpcRouterContext, private services = engines) {
    this.directory = join(ctx.home, "lite", "tasks");
  }

  private async persist(task: LiteTask) {
    const path = join(this.directory, task.id + ".json");
    await writeFile(path + ".tmp", JSON.stringify(task), { mode: 0o600 });
    await rename(path + ".tmp", path);
  }

  private async load() {
    await mkdir(this.directory, { recursive: true });
    await mkdir(join(this.ctx.home, "lite", "recordings"), { recursive: true });
    for (const name of await readdir(this.directory)) {
      if (!name.endsWith(".json") || !taskId.test(name.slice(0, -5))) continue;
      try {
        const task: LiteTask = JSON.parse(await readFile(join(this.directory, name), "utf8"));
        if (task.id + ".json" !== name) continue;
        if (isActive(task)) {
          task.status = "failed";
          task.error = "运行时服务中断";
        }
        task.recorded = await liteMedia(this.ctx.home, task.id).then(() => true, () => false);
        task.compactRecorded = await liteMedia(this.ctx.home, compactRecordingId(task.id)).then(() => true, () => false);
        this.tasks.set(task.id, task);
      } catch {
        // One unreadable record should not hide other videos.
      }
    }
  }

  async list() {
    await (this.loading ??= this.load());
    return [...this.tasks.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  async start(raw: Record<string, unknown>): Promise<LiteTask> {
    const input = parseLiteInput(raw);
    await (this.loading ??= this.load());
    if (this.closing) throw new Error("服务正在关闭");
    const task: LiteTask = {
      ...input, id: randomUUID(), createdAt: Date.now(), status: "preparing", recorded: false, compactRecorded: false,
    };
    const controller = new AbortController();
    this.tasks.set(task.id, task);
    const done = this.run(task, controller).finally(() => this.jobs.delete(task.id));
    this.jobs.set(task.id, { controller, done });
    return task;
  }

  async stop(id: string) {
    const task = this.tasks.get(id);
    if (!task) throw new Error("未找到任务");
    const job = this.jobs.get(id);
    if (job && task.status !== "finishing") {
      task.status = "finishing";
      job.controller.abort();
    }
    return task;
  }

  async shutdown() {
    this.closing = true;
    for (const job of this.jobs.values()) job.controller.abort();
    await Promise.allSettled([...this.jobs.values()].map(job => job.done));
  }

  private async run(task: LiteTask, controller: AbortController) {
    const { signal } = controller;
    const { home } = this.ctx;
    let workspace: Awaited<ReturnType<typeof prepareLiteWorkspace>> | undefined;
    let recorder: Awaited<ReturnType<typeof startLiteRecording>> | undefined;
    const fail = (error: unknown) => { task.error ??= message(error); };
    let changed = new AbortController();
    const endPause = (now: number) => {
      if (task.pausedAt === undefined) return;
      if (task.startedAt) task.pausedMs = (task.pausedMs ?? 0) + now - task.pausedAt;
      delete task.pausedAt;
    };
    const onPauseChange = (paused: boolean) => {
      if (task.status === "finishing" || paused === (task.pausedAt !== undefined)) return;
      if (paused) task.pausedAt = Date.now();
      else endPause(Date.now());
      // Wake the loop immediately. Only the loop mutates the Core lease, so
      // restore and shutdown cannot race a pending handback.
      changed.abort();
    };
    try {
      await this.persist(task);
      const catalog = await this.ctx.worker.call("availableModels", [], signal);
      const model = catalog.models.find(m => m.authenticated && m.fullId === task.model);
      if (!model) {
        throw new Error("模型不可用，请先在完整版中配置模型凭据");
      }
      if (task.effort && !model.supportedEfforts.includes(task.effort)) throw new Error("所选模型不支持该推理强度");
      if (task.serviceTier && !model.supportedServiceTiers.includes(task.serviceTier)) throw new Error("所选模型不支持该服务档位");
      signal.throwIfAborted();
      workspace = await this.services.prepareLiteWorkspace(this.ctx, { ...task, home }, signal);
      task.project = workspace.project;
      if (workspace.windowSize) Object.assign(task, workspace.windowSize);
      signal.throwIfAborted();
      recorder = await this.services.startLiteRecording({
        home, sessionId: workspace.sessionId, output: videoPath(home, task.id), appWindow: task.mode === "app",
        onError: err => { fail(err); controller.abort(); },
        onPauseChange,
      });
      signal.throwIfAborted();
      let active = task.pausedAt === undefined;
      let started = active;
      if (active) await workspace.start(task.seconds);
      signal.throwIfAborted();
      const startedAt = task.startedAt = Date.now();
      if (task.pausedAt !== undefined) task.pausedAt = task.startedAt;
      task.status = "running";
      await this.persist(task);
      const remaining = () => startedAt + task.seconds * 1000 + (task.pausedMs ?? 0)
        - (task.pausedAt ?? Date.now());
      while (!signal.aborted) {
        if (changed.signal.aborted) {
          changed = new AbortController();
          const left = remaining();
          if (left <= 0) {
            if (started) await workspace.isRunning(true);
            break;
          }
          if (active && task.pausedAt !== undefined) {
            await workspace.pause();
            active = false;
          } else if (!active && task.pausedAt === undefined) {
            if (started) await workspace.resume(left / 1000);
            else await workspace.start(left / 1000);
            started = true;
            active = true;
          }
          continue;
        }
        const wait = active ? Math.max(0, Math.min(2000, remaining())) : 2000;
        await delay(wait, undefined, { signal: AbortSignal.any([signal, changed.signal]) })
          .catch(error => { if (!changed.signal.aborted) throw error; });
        if (changed.signal.aborted || !started) continue;
        const expired = remaining() <= 0;
        if (!await workspace.isRunning(expired) || expired) break;
      }
    } catch (error) {
      if (!signal.aborted) fail(error);
    } finally {
      task.status = "finishing";
      task.endedAt = Date.now();
      endPause(task.endedAt);
      // Release Core control while the recorder drains the last packets.
      const recording = recorder;
      await Promise.all([
        recording?.stop().then(() => {
          task.recorded = true;
          task.hasSound = recording.hasSound;
        }).catch(fail),
        workspace?.stop().catch(fail),
      ]);
      const status = task.error ? "failed" : signal.aborted ? "stopped" : "completed";
      if (recording && task.recorded) {
        try {
          task.compactRecorded = await recording.exportCompact(videoPath(home, compactRecordingId(task.id)));
        } catch (error) {
          task.compactError = message(error);
        }
      }
      task.status = status;
      await this.persist(task).catch(error => {
        task.status = "failed";
        task.error = "任务记录写入失败 · " + message(error);
      });
    }
  }
}
