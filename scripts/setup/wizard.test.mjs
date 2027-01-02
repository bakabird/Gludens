import { expect, test } from "bun:test";
import { PassThrough, Readable } from "node:stream";
import { spawnSync } from "node:child_process";
import { Cancelled, createUI } from "./ui.mjs";
import { initialLocale, wizard, taskEnvironment } from "./index.mjs";
import { inspect, ensureTools, installProject, checkRecording, electronReady } from "./dependencies.mjs";

function script(lines) {
  let transcript = "";
  const output = { write(chunk) { transcript += chunk; } };
  const ui = createUI(Readable.from([lines]), output);
  return { ui, text: () => transcript };
}

test("setup uses the launcher language, saved preference, then system locale", () => {
  expect(initialLocale("en", () => "zh", "zh-CN")).toBe("en");
  expect(initialLocale("", () => "zh", "en-US")).toBe("zh");
  expect(initialLocale("invalid", () => undefined, "zh-TW")).toBe("zh");
  expect(initialLocale("", () => undefined, "fr-FR")).toBe("en");
});

test("piped L updates the wizard and downstream setup steps without losing answers", async () => {
  const { ui, text } = script("L\n2\nn\n");
  const saved = [];
  const seen = [];
  const step = ui => { seen.push(ui.locale); return true; };
  expect(await wizard(ui, {
    save: locale => saved.push(locale),
    tools: step, install: step, app: step, record: () => true,
    configure: ui => { step({ ...ui }); return { configured: false }; },
  })).toBe(0);
  expect(saved).toEqual(["en"]);
  expect(seen).toEqual(["en", "en", "en", "en"]);
  expect(text()).toContain("[L] 切换到英文（Switch to English）");
  expect(text()).toContain("[L] Switch to Chinese (切换到中文)");
  expect(text()).toContain("Setup summary");
  expect(text()).toContain("docs/en/setup.md");
  expect(text()).toContain("Start Gludens Lite now?");
});

test("language changes still apply to this session if saving fails", async () => {
  const { ui, text } = script("l\n3\n");
  ui.locale = "en";
  expect(await wizard(ui, { save: () => { throw Error("read only"); } })).toBe(0);
  expect(ui.locale).toBe("zh");
  expect(text()).toContain("无法保存语言偏好");
  expect(text()).toContain("初始化向导");
});

test("non-interactive input keeps buffered answers, EOF never authorizes a request", async () => {
  const { ui } = script("x\n2\n\n");
  expect(await ui.select("choose", ["a", "b"])).toBe(1);
  expect(await ui.confirm("test")).toBe(false);
  await expect(ui.confirm("launch", true)).rejects.toBeInstanceOf(Cancelled);
});

test("arrow keys and hidden API key entry restore the terminal on submit or cancellation", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  input.isTTY = output.isTTY = true;
  input.setRawMode = raw => { input.isRaw = raw; };
  const ui = createUI(input, output);
  const language = ui.select("choose", ["a", "b"], 0, { language: true });
  input.write("l");
  expect(await language).toBe("language");
  expect(input.isRaw).toBe(false);
  const menu = ui.select("choose", ["a", "b"]);
  input.write("\x1b[B\r");
  expect(await menu).toBe(1);
  const key = ui.secret("Key");
  input.write("offline-fixture\r");
  expect(await key).toBe("offline-fixture");
  expect(output.read().toString()).not.toContain("offline-fixture");
  const interrupted = ui.secret("Key");
  input.write("\x03");
  await expect(interrupted).rejects.toBeInstanceOf(Cancelled);
  expect(input.isRaw).toBe(false);
});

test("default mode avoids CUA, model and app startup are optional", async () => {
  const { ui, text } = script("\nn\n");
  const code = await wizard(ui, {
    tools: () => true, install: () => true, record: () => true,
    configure: () => ({ configured: false, tested: "skipped" }),
    start: () => { throw Error("unexpected launch"); }, app: () => { throw Error("unexpected CUA"); },
  });
  expect(code).toBe(0);
  expect(text()).toContain("模型        未配置");
});

test("optional app failure still allows browser startup, retries an encoding error", async () => {
  const { ui, text } = script("2\ny\n\n");
  const calls = [];
  let attempts = 0;
  expect(await wizard(ui, {
    tools: () => true, install: () => true, record: () => ++attempts === 2,
    app: () => { calls.push("app"); return false; },
    configure: () => ({ configured: true, model: "demo", tested: "skipped" }),
    start: () => { calls.push("start"); return true; },
  })).toBe(0);
  expect(calls).toEqual(["app", "start"]);
  expect(text()).toContain("已配置，连接未验证");
});

test("missing required dependency stops before any model setup or launch", async () => {
  const { ui } = script("1\n");
  expect(await wizard(ui, { tools: () => false, install: () => { throw Error(); } })).toBe(1);
});

test("macOS and Windows choose the correct packages and respect a custom ffmpeg path", () => {
  const check = file => file === "node" ? "v22.12.9" : "";
  const mac = inspect("darwin", check, "/missing/ffmpeg");
  expect(mac[0].ready).toBe(false);
  expect(mac[0].install).toEqual(["brew", "install", "node"]);
  expect(mac[3].install).toBeNull();
  const win = inspect("win32", check, "ffmpeg");
  expect(win.map(t => t.install[0] === "winget" ? t.install[4] : t.install.at(-1)))
    .toEqual(["OpenJS.NodeJS.LTS", "astral-sh.uv", "3.12", "Gyan.FFmpeg"]);
  expect(inspect("win32", () => "v22.13.0")[0].ready).toBe(true);
  expect(electronReady("win32", path => path.endsWith("electron.exe") || path.endsWith("path.txt"))).toBe(true);
});

test("batch confirmation, declining and rechecking without reinstalling existing tools", async () => {
  let installed = false;
  const scan = () => inspect("darwin", file => {
    if (file === "node") return "v24.0.0";
    if (file === "ffmpeg") return "ffmpeg version 9";
    return installed ? "available" : "";
  }, "ffmpeg");
  const commands = [];
  const execute = args => { commands.push(args); installed = true; return true; };
  expect(await ensureTools(script("n\nn\n").ui, scan, execute)).toBe(false);
  expect(commands).toEqual([]);
  expect(await ensureTools(script("y\n").ui, scan, execute)).toBe(true);
  expect(await ensureTools(script("").ui, scan, execute)).toBe(true);
  expect(commands).toEqual([["brew", "install", "uv"]]);
});

test("a broken Electron download can be repaired without reinstalling Bun packages", async () => {
  const commands = [];
  const { ui, text } = script("y\n");
  expect(await installProject(ui, args => {
    commands.push(args[0]);
    return commands.length !== 2;
  }, () => commands.length >= 3)).toBe(true);
  expect(commands).toEqual(["bun", "node", "node", "uv"]);
  expect(text()).toContain("docs/zh/setup.md");
});

test("host probe environment keeps the selected home but not transient secrets", async () => {
  const env = await taskEnvironment({ LUDENS_HOME: "test-home", OPENAI_API_KEY: "fake", HTTPS_PROXY: "http://localhost:8888" });
  expect(env.OPENAI_API_KEY).toBeUndefined();
  expect(env.LUDENS_HOME).toBe("test-home");
  expect(env.HTTPS_PROXY).toBe("http://localhost:8888");
});

test("an absent encoder is not reported as ready", () => {
  expect(checkRecording("missing-ffmpeg-test-binary")).toBe(false);
});

test.skipIf(process.platform !== "darwin")("the native Mac bootstrap reaches the menu and exits cleanly", () => {
  const result = spawnSync("./setup", { input: "3\n", encoding: "utf8", timeout: 5000 });
  expect(result.status).toBe(0);
  expect(result.stdout).toMatch(/初始化向导|Setup wizard/);
});
