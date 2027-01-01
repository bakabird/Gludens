import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const guide = "docs/zh/setup.md · https://github.com/bakabird/Gludens/blob/dev/docs/zh/setup.md";

export function probe(command, args = ["--version"]) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 12000, windowsHide: true });
  if (result.status !== 0) return "";
  return result.stdout.trim().split(/\r?\n/)[0];
}

export function run([command, ...args]) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) console.error(`无法执行 ${command}（${result.error.code}）。`);
  return result.status === 0;
}

export function ffmpegCommand() {
  return process.env.LUDENS_FFMPEG?.trim() || "ffmpeg";
}

export function inspect(platform = process.platform, check = probe, ffmpeg = ffmpegCommand()) {
  const node = check("node");
  const [major, minor] = node.replace(/^v/, "").split(".").map(Number);
  const uv = check("uv");
  const python = uv && check("uv", ["python", "find", "--project", "core/python", "--offline", ">=3.12"]);
  const video = check(ffmpeg, ["-version"]);
  const windows = platform === "win32";
  function packageCommand(brew, id) {
    return windows ? ["winget", "install", "--exact", "--id", id, "--source", "winget"] : ["brew", "install", brew];
  }
  return [
    { label: "Node.js 22.13+", version: node, ready: major > 22 || major === 22 && minor >= 13,
      install: packageCommand("node", "OpenJS.NodeJS.LTS") },
    { label: "uv", version: uv, ready: !!uv, install: packageCommand("uv", "astral-sh.uv") },
    { label: "Python 3.12+", version: python ? check(python) : "", ready: !!python,
      install: ["uv", "python", "install", "3.12"] },
    { label: "FFmpeg", version: video.split(" ").slice(0, 3).join(" "), ready: !!video,
      install: ffmpeg === "ffmpeg" ? packageCommand("ffmpeg", "Gyan.FFmpeg") : null },
  ];
}

export async function ensureTools(ui, scan = inspect, execute = run) {
  for (;;) {
    const tools = scan();
    for (const tool of tools) ui.log(`  ${tool.ready ? "✓" : "○"} ${tool.label}  ${tool.version || "待检查或安装"}`);
    const missing = tools.filter(tool => !tool.ready);
    if (!missing.length) return true;
    ui.log("\n计划执行以下命令，已满足要求的工具会跳过。");
    for (const tool of missing) {
      ui.log("  " + (tool.install?.join(" ") ?? "请修正或取消 LUDENS_FFMPEG，然后重新检测。"));
    }
    ui.log(`安装指引  ${guide}`);
    if (missing.some(t => t.install) && await ui.confirm("确认安装上述缺失的工具？")) {
      for (const tool of missing) {
        // Installing uv may reveal a Python runtime that was already present.
        if (!tool.install || scan().find(t => t.label === tool.label)?.ready) continue;
        ui.log("› " + tool.install.join(" "));
        if (!execute(tool.install)) break;
      }
      if (scan().every(t => t.ready)) return true;
      ui.log("仍有工具未就绪。请检查版本和 PATH，必要时重新打开终端。");
    }
    if (!await ui.confirm("手动处理后重新检测？")) return false;
  }
}

export function electronReady(platform = process.platform, exists = existsSync) {
  const binary = platform === "win32" ? "electron.exe" : "Electron.app/Contents/MacOS/Electron";
  return ["desktop/node_modules", "node_modules"].some(dir =>
    exists(join(dir, "electron", "dist", binary)) && exists(join(dir, "electron", "path.txt")));
}

export async function installProject(ui, execute = run, hasElectron = electronReady) {
  const steps = [
    ["bun", "install", "--frozen-lockfile"],
    ["node", "desktop/node_modules/electron/install.js"],
    ["uv", "sync", "--project", "core/python", "--frozen", "--inexact"],
  ];
  ui.log("首次下载 Electron 可能较慢。手动处理后可重新运行向导。\n" + guide);
  for (const args of steps) {
    const repair = args[0] === "node";
    if (repair && hasElectron()) continue;
    if (repair && !existsSync(args[1])) args[1] = "node_modules/electron/install.js";
    for (;;) {
      ui.log("› " + args.join(" "));
      if (execute(args) && (!repair || hasElectron())) break;
      ui.log(`未完成。请检查网络和磁盘空间，也可以手动执行上面的命令。\n${guide}`);
      if (!await ui.confirm("重试当前步骤？")) return false;
    }
  }
  return true;
}

// Exercise both encoders and the MP4 muxer without recording the desktop.
export function checkRecording(command = ffmpegCommand()) {
  const dir = mkdtempSync(join(tmpdir(), "gludens-setup-"));
  try {
    const file = join(dir, "check.mp4");
    const result = spawnSync(command, [
      "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "color=size=64x64:rate=15",
      "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "0.4",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", file,
    ], { timeout: 20000, windowsHide: true });
    if (result.status !== 0 || !existsSync(file)) return false;
    return spawnSync(command, [
      "-nostdin", "-loglevel", "error", "-xerror", "-i", file,
      "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-",
    ], { timeout: 10000, windowsHide: true }).status === 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
