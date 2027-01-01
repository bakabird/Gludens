import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { resolveBrowserHostSocketPath } from "@ludens/protocol/browser-host-paths";
import { listRegisteredWorkspaces } from "@ludens/protocol/ludens";
import type { BrowserHostEnvelope } from "@ludens/protocol/viewport";
import type { RuntimeControlCommand } from "../src/query/runtime-control.ts";
import { createWorkspace, removeWorkspace } from "../src/query/workspaces.ts";
import { checkLiteProgress, prepareLiteWorkspace } from "../src/server/lite-workspace.ts";
import type { RpcRouterContext } from "../src/server/rpc-router.ts";

test("Lite detects silent models, repeated connection failures, rejected access and no successful actions", () => {
  const silent = { received: false, actions: 0, networkErrors: 0 };
  checkLiteProgress(silent, 30_000, false);
  expect(() => checkLiteProgress(silent, 45_000, false)).toThrow("未收到模型响应");
  expect(() => checkLiteProgress(silent, 1_000, true)).toThrow("未收到模型响应");
  expect(() => checkLiteProgress({...silent, networkErrors: 2}, 5000, false)).toThrow("代理");
  expect(() => checkLiteProgress({...silent, httpStatus: 401}, 5000, false)).toThrow("授权");
  expect(() => checkLiteProgress({...silent, received: true}, 60_000, true)).toThrow("游戏操作");
  checkLiteProgress({...silent, received: true, actions: 1}, 60_000, true);
});

test("Lite lets a pending model retry recover from connection resets within count, time and task limits", () => {
  const progress = { received: true, actions: 3, networkErrors: 2, resetSinceMs: 1000 };
  checkLiteProgress(progress, 90_000, false, 6000);
  checkLiteProgress({ ...progress, networkErrors: 4 }, 100_000, false, 20999);
  checkLiteProgress({ received: true, actions: 4, networkErrors: 0 }, 110_000, false, 30000);
  expect(() => checkLiteProgress(progress, 110_000, false, 21000)).toThrow("代理");
  expect(() => checkLiteProgress({ ...progress, networkErrors: 5 }, 90_000, false, 8000)).toThrow("代理");
  expect(() => checkLiteProgress({ ...progress, actions: 0 }, 5000, false, 6000)).toThrow("代理");
  expect(() => checkLiteProgress({ ...progress, httpStatus: 403 }, 90_000, false, 6000)).toThrow("授权");
  expect(() => checkLiteProgress(progress, 90_000, true, 6000)).toThrow("代理");
});

// Exercise real workspace creation and BrowserHost IPC without launching an LLM.
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "lite-test-"));
  const socketPath = resolveBrowserHostSocketPath(home);
  await mkdir(dirname(socketPath), { recursive: true });
  const options = { id: randomUUID(), home, url: "http://localhost:5173/", model: "test/vision", portrait: true };
  const abort = new AbortController();
  const requests: BrowserHostEnvelope["request"][] = [];
  const windowState = { driver: "app", connected: true, width: 920, height: 650, reason: "" };
  let app = false;
  const server = createServer(socket => {
    createInterface({ input: socket }).on("line", line => {
      const { id, request }: BrowserHostEnvelope = JSON.parse(line);
      requests.push(request);
      if (request.kind === "session.openApp") app = true;
      const value = app ? windowState : request.kind === "session.action" ? request.action
        : { hostId: "fake", connected: true, navigation: { url: options.url, loading: false } };
      socket.write(JSON.stringify({ id, ok: true, value }) + "\n");
    });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socketPath, resolve));
  const commands: RuntimeControlCommand[] = [];
  const services: string[] = [];
  const status = { mode: "manual", reason: "", connected: true, agent: true, model: options.model, runId: "run" };
  const supervisor = {
    async up(workspace: string) { services.push("up " + workspace); },
    async down(workspace: string) { services.push("down " + workspace); },
  };
  const worker = {
    async call(method: string, args: unknown[]) {
      if (method === "createWorkspace") return createWorkspace(args[0], undefined, home);
      if (method === "removeWorkspace") return removeWorkspace(args[0], home);
      if (method !== "runtimeControl") throw new Error(method);
      const cmd = args[2] as RuntimeControlCommand;
      commands.push(cmd);
      if (cmd.action === "auto_on") status.mode = "auto";
      if (cmd.action === "auto_off") status.mode = "manual";
      return { ...status };
    },
  };
  const ctx = { home, supervisor, worker } as unknown as RpcRouterContext;
  return {
    ctx, options, abort, requests, commands, services, supervisor, status, windowState,
    async close() {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(home, { recursive: true, force: true });
    },
  };
}

test("Lite uses the selected window without navigation or resizing and stops on window disconnect", async () => {
  const f = await fixture();
  try {
    const app = { id: randomUUID(), name: "Test game" };
    const task = await prepareLiteWorkspace(f.ctx, { ...f.options, mode: "app", url: "", app }, f.abort.signal);
    try {
      expect(f.requests).toContainEqual({ kind: "session.openApp", sessionId: task.project, windowToken: app.id });
      expect(f.requests.some(r => r.kind === "session.ensure" || r.kind === "session.action")).toBe(false);
      expect(task.windowSize).toEqual({ width: 920, height: 650 });
      await task.start(5);
      expect(JSON.stringify(f.commands)).toContain("电脑应用窗口");
      expect(await task.isRunning()).toBe(true);
      await task.pause();
      expect(f.commands.at(-1)).toMatchObject({ action: "auto_off", runId: "run" });
      expect(await task.isRunning()).toBe(true);
      await task.resume(2.5);
      expect(f.commands.at(-1)).toMatchObject({ action: "auto_on", seconds: 2.5, runId: "run" });
      Object.assign(f.windowState, { connected: false, reason: "window closed" });
      const disconnected = await task.isRunning().catch(error => error);
      expect(disconnected).toMatchObject({ message: "window closed" });
    } finally {
      await task.stop();
    }
    expect(f.requests.at(-1)).toEqual({ kind: "session.close", sessionId: task.project });
    expect(await listRegisteredWorkspaces(f.options.home)).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test("Edge uses the paired token and page-only instructions", async () => {
  const f = await fixture();
  try {
    const app = { id: randomUUID(), name: "Web game", kind: "edge-tab" as const };
    const task = await prepareLiteWorkspace(f.ctx, { ...f.options, mode: "app", url: "", app }, f.abort.signal);
    try {
      await task.start(5);
      expect(f.requests).toContainEqual({ kind: "session.openApp", sessionId: task.project, windowToken: app.id });
      expect(JSON.stringify(f.commands)).toContain("配对的 Edge 标签页");
      expect(JSON.stringify(f.commands)).not.toContain("CUA");
    } finally { await task.stop(); }
  } finally { await f.close(); }
});

test("Lite fixes the initial browser size, uses the requested model and timer, and stops only its own session", async () => {
  const f = await fixture();
  try {
    const { home, url, model } = f.options;
    const v1 = await createWorkspace({ name: "existing", driver: "browser" }, undefined, home);
    const task = await prepareLiteWorkspace(f.ctx, {...f.options, effort:"low", serviceTier:"priority"}, f.abort.signal);
    try {
      const workspace = (await listRegisteredWorkspaces(home)).find(w => w.id === task.project)!.workspace;
      expect(task.sessionId).toBe(task.project);
      expect(await Bun.file(join(workspace, ".ludens", "lite-browser")).exists()).toBe(true);
      expect(await Bun.file(join(v1.workspace, ".ludens", "lite-browser")).exists()).toBe(false);
      expect(task.project).not.toBe(v1.id);
      expect(JSON.parse(await readFile(join(workspace, "ludens.json"), "utf8"))).toMatchObject({
        driver: "browser", url, model, effort:"low", serviceTier:"priority", pet: false, machines: { allowed: ["builtin-browser"] },
      });
      expect(f.requests[1]).toMatchObject({
        kind: "session.ensure", initialUrl: url, sessionId: task.project, width: 390, height: 844,
      });
      expect(f.requests[2]).toMatchObject({
        kind: "session.action", action: { kind: "resize", browserPreset: "phone", width: 390, height: 844 },
      });
      await task.start(42);
      expect(f.commands.at(-1)).toMatchObject({ action: "auto_on", seconds: 42, runId: "run" });
      const start = f.commands.at(-1);
      if (start?.action !== "auto_on") throw new Error("Missing start command");
      expect(start.message).toContain("亲手尝试核心操作");
      expect(start.message).toContain("game_action");
      expect(start.message).toContain('"steps":["c ');
      expect(start.message).toContain('"confirm":["G1"]');
      expect(start.message).toContain("watch");
      expect(start.message).toContain("提前安排下一步");
      expect(start.message).not.toContain("ludens-core controller");
      expect(start.message).toContain("不要用一键完成");
      expect(start.message).not.toContain("以下是用户");
      expect(await task.isRunning()).toBe(true);
      f.status.mode = "manual";
      f.status.reason = "timer expired";
      expect(await task.isRunning()).toBe(false);
      f.status.reason = "agent ended";
      await expect(task.isRunning()).rejects.toThrow("自主运行意外中断");
      await Promise.all([task.stop(), task.stop()]);
      expect(f.services).toEqual(["up " + workspace, "down " + workspace]);
      expect(f.commands.at(-1)?.action).toBe("auto_off");
      expect(f.requests.at(-1)).toEqual({ kind: "session.close", sessionId: task.project });
      expect((await listRegisteredWorkspaces(home)).map(w => w.id)).toEqual([v1.id]);
    } finally {
      await task.stop();
    }
  } finally {
    await f.close();
  }
});

test("Lite delivers the task prompt to Core with the timer and browser boundaries intact", async () => {
  const f = await fixture();
  const prompt = "慢慢缠花。\n中途换一种线色。";
  try {
    const task = await prepareLiteWorkspace(f.ctx, {...f.options, prompt}, f.abort.signal);
    try {
      await task.start(90);
      const cmd = f.commands.at(-1);
      if (cmd?.action !== "auto_on") throw new Error("Missing start command");
      expect(cmd.seconds).toBe(90);
      expect(cmd.message).toContain(prompt);
      expect(cmd.message!.indexOf("不要离开当前站点")).toBeGreaterThan(cmd.message!.indexOf(prompt));
    } finally {
      await task.stop();
    }
  } finally {
    await f.close();
  }
});

for (const reason of ["cancel", "failed launch", "wrong model"]) {
  test(`Lite cleans up the desktop workspace on ${reason}`, async () => {
    const f = await fixture();
    try {
      f.options.portrait = false;
      f.supervisor.up = async () => {
        if (reason === "cancel") f.abort.abort();
        if (reason === "failed launch") throw new Error("Launch failed");
        if (reason === "wrong model") f.status.model = "another/model";
      };
      await expect(prepareLiteWorkspace(f.ctx, f.options, f.abort.signal)).rejects.toThrow();
      expect(f.requests[2]).toMatchObject({
        kind: "session.action", action: { browserPreset: "desktop", width: 1280, height: 720 },
      });
      expect(f.requests.at(-1)?.kind).toBe("session.close");
      expect(f.services.length).toBe(1);
      expect(await listRegisteredWorkspaces(f.options.home)).toEqual([]);
    } finally {
      await f.close();
    }
  });
}
