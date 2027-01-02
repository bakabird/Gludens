import { homedir } from "node:os";
import { resolve } from "node:path";
import { readLocale, writeLocale } from "../locale.mjs";
import { Cancelled, createUI } from "./ui.mjs";
import { checkRecording, ensureTools, guide, installProject, run } from "./dependencies.mjs";

// Load workspace modules only after installing dependencies on a fresh clone.
export async function taskEnvironment(env) {
  const { PRESERVED_ENV_KEYS } = await import("../../server/src/daemon/process-manager.ts");
  const { resolveModelProxyEnv } = await import("../../server/src/daemon/model-proxy.ts");
  const taskEnv = { PATH: env.PATH, ...await resolveModelProxyEnv(env) };
  for (const key of PRESERVED_ENV_KEYS) {
    if (env[key] !== undefined) taskEnv[key] = env[key];
  }
  return taskEnv;
}

async function models(ui) {
  const { setupModels } = await import("../../core/src/core/agent-omp/setup.ts");
  for (;;) {
    try {
      return await setupModels({ ...ui, taskEnv: await taskEnvironment(process.env) });
    } catch (error) {
      if (error instanceof Cancelled) throw error;
      const en = ui.locale === "en";
      ui.log((en ? "Could not read or save the model settings. Check OMP's models.yml, data directory permissions and network connection."
        : "无法读取或保存模型配置。请检查 OMP 的 models.yml、数据目录权限及网络。") + "\n" + guide(ui.locale));
      if (!await ui.confirm(en ? "Retry model setup after fixing the issue?" : "修复后重新进入模型设置？")) {
        return { configured: false, tested: "skipped" };
      }
    }
  }
}

async function applications(ui) {
  const { setupCua } = await import("./cua.mjs");
  return setupCua(ui);
}

function launch() {
  return run([process.execPath, "scripts/dev.mjs", "desktop", "--lite",
    "--home", process.env.LUDENS_HOME, "--port", process.env.PORT || "3016"]);
}

export function initialLocale(override = process.env.GLUDENS_SETUP_LANG, saved = readLocale, system = Intl.DateTimeFormat().resolvedOptions().locale) {
  if (override === "zh" || override === "en") return override;
  return saved() ?? (/^zh\b/i.test(system) ? "zh" : "en");
}

function saveLanguage(locale) {
  process.env.GLUDENS_SETUP_LANG = locale;
  writeLocale(locale);
}

async function chooseMode(ui, save) {
  for (;;) {
    const en = ui.locale === "en";
    ui.log(en
      ? "\n  Gludens  ·  Setup wizard\n  Press Ctrl+C to exit at any time. Setup checks installed tools again on each run."
      : "\n  Gludens  ·  初始化向导\n  随时按 Ctrl+C 退出。下次运行会重新检测已安装的工具。");
    const mode = await ui.select(en ? "Choose how to play" : "选择试玩方式", en
      ? ["Browser games", "Browser games + desktop apps (requires CUA Driver and system permissions)", "Exit"]
      : ["浏览器游戏", "浏览器游戏 + 电脑应用（需要 CUA Driver 和系统权限）", "退出"], 0, { language: true });
    if (mode !== "language") return mode;
    ui.locale = en ? "zh" : "en";
    try {
      save(ui.locale);
    } catch {
      ui.log(ui.locale === "en"
        ? "Could not save the language preference. Check write access to ~/.gludens/locale."
        : "无法保存语言偏好，请检查 ~/.gludens/locale 的写入权限。");
    }
  }
}

export async function wizard(ui, {
  tools = ensureTools, install = installProject, app = applications,
  configure = models, record = checkRecording, start = launch, save = saveLanguage,
} = {}) {
  const mode = await chooseMode(ui, save);
  if (mode === 2) return 0;
  const en = ui.locale === "en";
  const help = guide(ui.locale);

  ui.log(`\n[1/5] ${en ? "Check the environment" : "检查运行环境"}\n  ✓ Bun ${Bun.version}`);
  if (!await tools(ui)) {
    ui.log(en ? "The environment is not ready. Follow the steps above and run setup again." : "运行环境尚未就绪。请按上方指引处理后重新运行向导。");
    return 1;
  }
  ui.log(en ? "\n[2/5] Install project dependencies" : "\n[2/5] 安装项目依赖");
  if (!await install(ui)) return 1;

  let cua = en ? "Skipped. Run setup again to install." : "未选择，可重新运行向导补装";
  if (mode === 1) {
    ui.log(en ? "\nCheck desktop app support" : "\n检查电脑应用支持");
    if (await app(ui)) cua = en ? "Tools installed. Check system permissions." : "工具已安装，请确认系统权限";
    else cua = en ? "Unavailable. You can install it later." : "尚未就绪，可稍后补装";
  }

  ui.log(en ? "\n[3/5] Configure the vision model and optionally test the connection" : "\n[3/5] 配置视觉模型与可选连接测试");
  const result = await configure(ui);

  ui.log(en ? "\n[4/5] Verify MP4 recording with a built-in sample" : "\n[4/5] 验证 MP4 录像（使用内置测试素材）");
  while (!record()) {
    ui.log((en ? "FFmpeg encoding failed. Check libx264, AAC and the LUDENS_FFMPEG path." : "FFmpeg 编码测试失败。请检查 libx264、AAC 以及 LUDENS_FFMPEG 路径。") + "\n" + help);
    if (!await ui.confirm(en ? "Retry after fixing the issue?" : "修复后重新测试？")) return 1;
  }
  const status = en
    ? { skipped: "Configured, connection unverified", passed: "Test passed", failed: "Connection test failed" }
    : { skipped: "已配置，连接未验证", passed: "测试通过", failed: "连接测试失败" };
  const model = result.configured ? `${result.model ?? ""}  ${status[result.tested]}` : (en ? "Not configured" : "未配置");
  ui.log(en ? "\n[5/5] Setup summary" : "\n[5/5] 初始化结果");
  ui.log(en ? "  Browser       Ready" : "  浏览器环境  已就绪");
  ui.log((en ? "  Desktop apps  " : "  电脑应用    ") + cua);
  ui.log((en ? "  Model         " : "  模型        ") + model);
  ui.log(en ? "  MP4 recording H.264 and AAC encoding passed" : "  MP4 录像    H.264 和 AAC 编码通过");
  const windows = process.platform === "win32";
  const command = windows ? ".\\run.cmd" : "./run";
  ui.log(en ? `\nRun ${command} to start Gludens next time.` : `\n日常启动请执行 ${command}。`);
  if (!result.configured || result.tested === "failed") {
    const setup = windows ? ".\\setup.cmd" : "./setup";
    ui.log(en ? `Run ${setup} again to complete model setup before playing.\n${help}` : `试玩前请重新运行 ${setup} 完成模型配置。\n${help}`);
  }
  if (await ui.confirm(en ? "Start Gludens Lite now?" : "现在启动 Gludens Lite？", true)) return start() ? 0 : 1;
  return 0;
}

if (import.meta.main) {
  process.env.LUDENS_HOME = resolve(process.env.LUDENS_HOME?.trim() || resolve(homedir(), ".gludens-dev"));
  delete process.env.ELECTRON_RUN_AS_NODE;
  const ui = createUI(process.stdin, process.stdout, initialLocale());
  process.env.GLUDENS_SETUP_LANG = ui.locale;
  try {
    process.exitCode = await wizard(ui);
  } catch (error) {
    const en = ui.locale === "en";
    if (error instanceof Cancelled) {
      console.log(en ? "\nSetup cancelled." : "\n已退出初始化向导。");
      process.exitCode = 130;
    } else {
      console.error((en ? "Setup failed. Check your network, configuration directory permissions and dependencies before retrying."
        : "初始化未完成。请检查网络、配置目录权限及依赖后重试。") + "\n" + guide(ui.locale));
      process.exitCode = 1;
    }
  }
}
