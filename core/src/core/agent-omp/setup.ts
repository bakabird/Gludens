import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { readGlobalConfig, updateGlobalConfig } from "@ludens/protocol/ludens";
import type { Context, SimpleStreamOptions } from "@oh-my-pi/pi-ai";
import type { FetchImpl } from "@oh-my-pi/pi-catalog";

export interface ModelSetupUI {
  taskEnv: NodeJS.ProcessEnv;
  select(label: string, items: string[], initial?: number): Promise<number>;
  confirm(label: string, defaultYes?: boolean): Promise<boolean>;
  secret(label: string): Promise<string>;
  log(text: string): void;
}

export interface SetupCatalog {
  models: string[];
  accounts: string[];
  keys: string[];
}

export interface SetupResult {
  configured: boolean;
  tested: "skipped" | "passed" | "failed";
  model?: string;
}

export function imageProbe(send: FetchImpl) {
  // The same 32×32 solid-red PNG as the perception tests. No user data or tools.
  const sample = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKElEQVR4nO3NsQ0AAAzCMP5/un0CNkuZ41wybXsHAAAAAAAAAAAAxR4yw/wuPL6QkAAAAABJRU5ErkJggg==";
  const context: Context = {
    messages: [{
      role: "user", timestamp: Date.now(), content: [
        { type: "text", text: "Name the main color in this image in one word." },
        { type: "image", mimeType: "image/png", data: sample, detail: "low" },
      ],
    }],
  };
  let sent = false;
  const options: SimpleStreamOptions = {
    signal: AbortSignal.timeout(20_000), maxTokens: 64, disableReasoning: true, acceptEmptyResponse: true,
    preferWebsockets: false, codexSseMaxAttempts: 1, maxHttpAttempts: 1,
    providerRetryWait: async () => { throw new Error("测试不重试。"); },
    fetch: async (url, init) => {
      if (sent) throw new Error("测试仅允许一次请求。");
      sent = true;
      return send(url, { ...init, redirect: "error" });
    },
  };
  return { context, options };
}

// Bun loads .env at startup and OMP caches its auth source. Reopen both
// with the host's restricted environment, including after each login.
export function modelWorker(env: NodeJS.ProcessEnv) {
  if (!env.LUDENS_HOME) throw new Error("初始化需要指定 Gludens 数据目录。");
  const home = env.LUDENS_HOME;
  async function run(action: string, name = "", secret?: string) {
    await mkdir(home, { recursive: true });
    const login = action === "login";
    const child = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "setup-omp.ts"), action, name], {
      env, cwd: home,
      stdin: login ? "inherit" : secret ? Buffer.from(secret) : "ignore",
      stdout: login ? "inherit" : "pipe", stderr: "ignore",
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), login ? 300_000 : 30_000);
    try {
      const output = login ? "" : await new Response(child.stdout).text();
      if (await child.exited !== 0) throw new Error("OMP 初始化失败。");
      return output;
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    catalog: async (): Promise<SetupCatalog> => JSON.parse(await run("catalog")),
    login: async (provider: string) => { await run("login", provider); },
    saveKey: async (provider: string, key: string) => { await run("key", provider, key); },
    test: async (model: string) => { await run("test", model); },
  };
}

export async function setupModels(ui: ModelSetupUI, worker = modelWorker(ui.taskEnv)): Promise<SetupResult> {
  const skipped: SetupResult = { configured: false, tested: "skipped" };
  const home = ui.taskEnv.LUDENS_HOME;
  const previous = (await readGlobalConfig(home)).defaults.model;
  ui.log("使用 OMP 管理凭据。自定义服务配置请看 docs/zh/setup.md。");
  let catalog = await worker.catalog();
  let selected: string | undefined;
  while (!selected) {
    const options = [
      { id: "existing", label: "使用已有的视觉模型", visible: catalog.models.length },
      { id: "login", label: "登录模型服务账号", visible: catalog.accounts.length },
      { id: "key", label: "输入 API Key", visible: catalog.keys.length },
      { id: "skip", label: "稍后配置", visible: true },
    ].filter(option => option.visible);
    const { id } = options[await ui.select("配置试玩模型", options.map(o => o.label))];
    if (id === "skip") return skipped;
    if (id === "existing") {
      selected = await chooseModel(ui, catalog.models, previous);
      continue;
    }
    const providers = id === "login" ? catalog.accounts : catalog.keys;
    const provider = providers[await ui.select("选择服务商", [...providers, "返回"])];
    if (!provider) continue;
    const secret = id === "key" ? (await ui.secret(`输入 ${provider} 的密钥，保存到 OMP。留空返回`)).trim() : "";
    if (id === "key" && !secret) continue;
    try {
      if (id === "key") await worker.saveKey(provider, secret);
      else await worker.login(provider);
    } catch {
      ui.log("未能完成授权。请检查服务商和网络设置，或选择稍后配置。");
      continue;
    }
    catalog = await worker.catalog();
    const models = catalog.models.filter(id => id.startsWith(provider + "/"));
    if (models.length) selected = await chooseModel(ui, models, previous);
    else ui.log("当前任务环境没有发现该服务商可用的视觉模型。请检查 OMP 配置。");
  }

  let tested: SetupResult["tested"] = "skipped";
  if (await ui.confirm(`向 ${selected} 发送一次内置小图和短提示进行测试？可能产生费用，不发送屏幕内容。`, false)) {
    try {
      await worker.test(selected);
      tested = "passed";
      ui.log("模型已响应测试图片。");
    } catch {
      ui.log("模型测试失败或超时，未重试。请检查网络、模型权限和额度。");
      return { configured: true, tested: "failed", model: selected };
    }
  }
  if (previous !== selected && (!previous || await ui.confirm(`将桌面端默认模型改为 ${selected}？`, false))) {
    await updateGlobalConfig(config => {
      if (config.defaults.model !== previous) throw new Error("默认模型已被其他进程修改，请重新运行向导。");
      return { ...config, defaults: { ...config.defaults, model: selected } };
    }, home);
    ui.log(`桌面端默认模型已设为 ${selected}。Lite 里单独保存的偏好仍然优先。`);
  }
  return { configured: true, tested, model: selected };
}

async function chooseModel(ui: ModelSetupUI, models: string[], previous?: string) {
  const preferred = Math.max(0, models.indexOf(previous ?? "openai-codex/gpt-6.2-sol"));
  const label = previous ? "选择视觉模型" : "选择桌面端默认视觉模型（保留 Lite 已保存的偏好）";
  return models[await ui.select(label, [...models, "返回"], preferred)];
}
