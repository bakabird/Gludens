import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { LITE_PROMPT_LIMIT, type LiteTask, type LiteTaskInput } from "@ludens/protocol/app-rpc";
import type { RpcRouterContext } from "./rpc-router.ts";
import { startLiteRecording } from "./lite-recorder.ts";
import { prepareLiteWorkspace } from "./lite-workspace.ts";

const taskId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const videoPath = (home: string, id: string) => join(home, "lite", "recordings", id + ".mp4");

export async function liteMedia(home: string, id: string) {
  const missing = Object.assign(new Error("Recording not found"), { status: 404 });
  if (typeof id !== "string" || !taskId.test(id)) throw missing;
  const file = videoPath(home, id);
  const stat = await lstat(file).catch(() => null);
  if (!stat?.isFile() || !stat.size) throw missing;
  return { file, mediaType: "video/mp4", size: stat.size };
}

export function parseLiteInput(raw: Record<string, unknown>): LiteTaskInput {
  const { model, seconds, portrait } = raw;
  const url = typeof raw.url === "string" && raw.url.length <= 2000 ? URL.parse(raw.url) : null;
  if (!url || url.href.length > 2000 || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("请输入不含账号密码的 HTTP 或 HTTPS 地址");
  }
  if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 1 || seconds > 86400) {
    throw new Error("运行时长须为 1 至 86400 秒的整数");
  }
  if (typeof model !== "string" || !model.trim() || typeof portrait !== "boolean") {
    throw new Error("请选择模型和浏览器尺寸");
  }
  if (raw.prompt !== undefined && (typeof raw.prompt !== "string" ||
      raw.prompt.length > LITE_PROMPT_LIMIT || raw.prompt.includes("\0"))) {
    throw new Error(`游玩提示须为不超过 ${LITE_PROMPT_LIMIT} 字的文本，不能包含空字符`);
  }
  const prompt = raw.prompt?.trim();
  return { url: url.href, seconds, model, portrait, ...(prompt ? { prompt } : {}) };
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
      ...input, id: randomUUID(), createdAt: Date.now(), status: "preparing", recorded: false,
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
    try {
      await this.persist(task);
      const catalog = await this.ctx.worker.call("availableModels", [], signal);
      if (!catalog.models.some(model => model.authenticated && model.fullId === task.model)) {
        throw new Error("模型不可用，请先在完整版中配置模型凭据");
      }
      signal.throwIfAborted();
      workspace = await this.services.prepareLiteWorkspace(this.ctx, { ...task, home }, signal);
      task.project = workspace.project;
      signal.throwIfAborted();
      recorder = await this.services.startLiteRecording({
        home, sessionId: workspace.sessionId, output: videoPath(home, task.id),
        onError: err => { fail(err); controller.abort(); },
      });
      signal.throwIfAborted();
      await workspace.start(task.seconds);
      signal.throwIfAborted();
      task.startedAt = Date.now();
      task.status = "running";
      await this.persist(task);
      const deadline = task.startedAt + task.seconds * 1000;
      while (!signal.aborted && Date.now() < deadline) {
        await delay(Math.min(2000, deadline - Date.now()), undefined, { signal });
        if (Date.now() >= deadline || !await workspace.isRunning()) break;
      }
    } catch (error) {
      if (!signal.aborted) fail(error);
    } finally {
      task.status = "finishing";
      task.endedAt = Date.now();
      // Release Core control while the recorder drains the last packets.
      const recording = recorder;
      await Promise.all([
        recording?.stop().then(() => {
          task.recorded = true;
          task.hasSound = recording.hasSound;
        }).catch(fail),
        workspace?.stop().catch(fail),
      ]);
      task.status = task.error ? "failed" : signal.aborted ? "stopped" : "completed";
      await this.persist(task).catch(error => {
        task.status = "failed";
        task.error = "任务记录写入失败 · " + message(error);
      });
    }
  }
}
