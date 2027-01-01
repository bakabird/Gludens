import { homedir } from "node:os";
import { resolve } from "node:path";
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
      ui.log("无法读取或保存模型配置。请检查 OMP 的 models.yml、数据目录权限及网络。\n" + guide);
      if (!await ui.confirm("修复后重新进入模型设置？")) {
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

export async function wizard(ui, {
  tools = ensureTools, install = installProject, app = applications,
  configure = models, record = checkRecording, start = launch,
} = {}) {
  ui.log("\n  Gludens  ·  初始化向导\n  随时按 Ctrl+C 退出。下次运行会重新检测已安装的工具。");
  const mode = await ui.select("选择试玩方式", ["浏览器游戏", "浏览器游戏 + 电脑应用（需要 CUA Driver 和系统权限）", "退出"]);
  if (mode === 2) return 0;

  ui.log(`\n[1/5] 检查运行环境\n  ✓ Bun ${Bun.version}`);
  if (!await tools(ui)) {
    ui.log("运行环境尚未就绪。请按上方指引处理后重新运行向导。");
    return 1;
  }
  ui.log("\n[2/5] 安装项目依赖");
  if (!await install(ui)) return 1;

  let cua = "未选择，可重新运行向导补装";
  if (mode === 1) {
    ui.log("\n检查电脑应用支持");
    if (await app(ui)) cua = "工具已安装，请确认系统权限";
    else cua = "尚未就绪，可稍后补装";
  }

  ui.log("\n[3/5] 配置视觉模型与可选连接测试");
  const result = await configure(ui);

  ui.log("\n[4/5] 验证 MP4 录像（使用内置测试素材）");
  while (!record()) {
    ui.log("FFmpeg 编码测试失败。请检查 libx264、AAC 以及 LUDENS_FFMPEG 路径。\n" + guide);
    if (!await ui.confirm("修复后重新测试？")) return 1;
  }
  const status = { skipped: "已配置，连接未验证", passed: "测试通过", failed: "连接测试失败" };
  ui.log("\n[5/5] 初始化结果");
  ui.log("  浏览器环境  已就绪");
  ui.log("  电脑应用    " + cua);
  ui.log("  模型        " + (result.configured ? `${result.model ?? ""}  ${status[result.tested]}` : "未配置"));
  ui.log("  MP4 录像    H.264 和 AAC 编码通过");
  const windows = process.platform === "win32";
  ui.log(`\n日常启动请执行 ${windows ? ".\\run.cmd" : "./run"}。`);
  if (!result.configured || result.tested === "failed") {
    ui.log(`试玩前请重新运行 ${windows ? ".\\setup.cmd" : "./setup"} 完成模型配置。\n${guide}`);
  }
  if (await ui.confirm("现在启动 Gludens Lite？", true)) return start() ? 0 : 1;
  return 0;
}

if (import.meta.main) {
  process.env.LUDENS_HOME = resolve(process.env.LUDENS_HOME?.trim() || resolve(homedir(), ".gludens-dev"));
  delete process.env.ELECTRON_RUN_AS_NODE;
  try {
    process.exitCode = await wizard(createUI());
  } catch (error) {
    if (error instanceof Cancelled) {
      console.log("\n已退出初始化向导。");
      process.exitCode = 130;
    } else {
      console.error("初始化未完成。请检查网络、配置目录权限及依赖后重试。\n" + guide);
      process.exitCode = 1;
    }
  }
}
