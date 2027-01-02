import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readGlobalConfig, updateGlobalConfig } from "@ludens/protocol/ludens";
import { imageProbe, modelWorker, setupModels, type ModelSetupUI } from "../src/core/agent-omp/setup.ts";

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function fixture(choices: string[], confirms: boolean[] = []) {
  const home = await mkdtemp(join(tmpdir(), "ludens-setup-test-"));
  homes.push(home);
  const env = { HOME: home, USERPROFILE: home, TMPDIR: home, PATH: process.env.PATH, LUDENS_HOME: home };
  const messages: string[] = [];
  const ui: ModelSetupUI = {
    taskEnv: env, log: s => messages.push(s),
    async select(label, items) {
      messages.push(label, ...items);
      const choice = choices.shift();
      if (!choice || !items.includes(choice)) throw new Error("Unexpected menu: " + label);
      return items.indexOf(choice);
    },
    async confirm(label, initial) {
      messages.push(label);
      expect(initial).toBe(false);
      return confirms.shift() ?? false;
    },
    async secret() { return "offline-secret"; },
  };
  const calls: string[] = [];
  const worker = {
    async catalog() {
      calls.push("catalog");
      return { models: ["existing/vision", "other/vision"], accounts: ["existing"], keys: ["other"] };
    },
    async login(provider: string) { calls.push("login " + provider); },
    async saveKey(provider: string, secret: string) {
      if (secret !== "offline-secret") throw new Error("wrong key");
      calls.push("key " + provider);
    },
    async test(model: string) { calls.push("test " + model); },
  };
  return { home, env, ui, worker, calls, messages };
}

test("English model setup uses the language selected in the wizard", async () => {
  const { ui, worker, messages } = await fixture(["Set up later"]);
  await setupModels({ ...ui, locale: "en" }, worker);
  expect(messages.join(" ")).toContain("docs/en/setup.md");
  expect(messages.join(" ")).not.toMatch(/\p{Script=Han}/u);
});

test("skipping authorization leaves settings untouched", async () => {
  const { home, ui, worker, calls } = await fixture(["稍后配置"]);
  expect(await setupModels(ui, worker)).toEqual({ configured: false, tested: "skipped" });
  expect(calls).toEqual(["catalog"]);
  expect(await Bun.file(join(home, "config.json")).exists()).toBe(false);
});

test("reuses the existing model and does not test or overwrite preferences by default", async () => {
  const { home, ui, worker, calls } = await fixture(["使用已有的视觉模型", "other/vision"]);
  const before = await updateGlobalConfig(c => ({ ...c, defaults: { model: "existing/vision", effort: "high" } }), home);
  expect(await setupModels(ui, worker)).toEqual({ configured: true, model: "other/vision", tested: "skipped" });
  expect(calls).toEqual(["catalog"]);
  expect(await readGlobalConfig(home)).toEqual(before);
});

test("account login rechecks credentials before testing once and updating only the selected default", async () => {
  const { home, ui, worker, calls } = await fixture(["登录模型服务账号", "existing", "existing/vision"], [true, true]);
  const before = await updateGlobalConfig(c => ({ ...c, defaults: { model: "other/vision", pet: false } }), home);
  expect((await setupModels(ui, worker)).tested).toBe("passed");
  expect(calls).toEqual(["catalog", "login existing", "catalog", "test existing/vision"]);
  expect(await readGlobalConfig(home)).toEqual({ ...before, defaults: { model: "existing/vision", pet: false } });
});

test("API key is sent through secret input only, never to logs or Gludens preferences", async () => {
  const { home, ui, worker, calls, messages } = await fixture(["输入 API Key", "other", "other/vision"]);
  await setupModels(ui, worker);
  expect(calls).toEqual(["catalog", "key other", "catalog"]);
  expect(messages.join("\n")).not.toContain("offline-secret");
  expect((await readGlobalConfig(home)).defaults).toEqual({ model: "other/vision" });
});

test("a failed paid probe is never retried and cannot leak errors or change the default", async () => {
  const { home, ui, worker, calls, messages } = await fixture(["使用已有的视觉模型", "other/vision"], [true]);
  worker.test = async () => { calls.push("test"); throw new Error("offline-secret"); };
  expect((await setupModels(ui, worker)).tested).toBe("failed");
  expect(calls).toEqual(["catalog", "test"]);
  expect(messages.join("\n")).not.toContain("offline-secret");
  expect((await readGlobalConfig(home)).defaults.model).toBeUndefined();
});

test("the built-in image probe denies a second request even if the transport tries again after a reset", async () => {
  let sent = 0;
  const { context, options } = imageProbe(async (_url, init) => {
    expect(init?.redirect).toBe("error");
    sent++;
    throw new Error("ECONNRESET");
  });
  expect(context.messages).toHaveLength(1);
  expect(context.messages[0].content).toMatchObject([{ type: "text" }, { type: "image", mimeType: "image/png" }]);
  expect(options.maxHttpAttempts).toBe(1);
  expect(options.codexSseMaxAttempts).toBe(1);
  expect(options.preferWebsockets).toBe(false);
  expect(options.signal).toBeDefined();
  await expect(options.fetch!("https://example.invalid")).rejects.toThrow("ECONNRESET");
  await expect(options.fetch!("https://example.invalid")).rejects.toThrow("仅允许一次");
  expect(sent).toBe(1);
});

test("offline OMP worker excludes overridden providers and reopens a synthetic key in the same isolated home", async () => {
  const { home, env } = await fixture([]);
  const agent = join(home, ".omp", "agent");
  await mkdir(agent, { recursive: true });
  const path = join(agent, "models.yml");
  const config = "providers:\n  anthropic:\n    baseUrl: https://example.invalid\n";
  await writeFile(path, config);
  const worker = modelWorker(env);
  const first = await worker.catalog();
  expect(first.accounts).toContain("openai-codex");
  expect(first.accounts).not.toContain("anthropic");
  expect(first.keys).toContain("openai");
  expect(first.keys).not.toContain("anthropic");
  await expect(worker.saveKey("openai", "!invalid")).rejects.toThrow();
  await worker.saveKey("openai", "offline-sample-key");
  const next = await modelWorker(env).catalog();
  expect(next.models.some(id => id.startsWith("openai/"))).toBe(true);
  expect(next.keys).not.toContain("openai");
  expect(JSON.stringify(next)).not.toContain("offline-sample-key");
  expect(await readFile(path, "utf8")).toBe(config);
}, 30_000);
