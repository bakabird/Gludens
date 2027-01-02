import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";

const guide = "https://cua.ai/docs/cua-driver/quickstart";
export const DRIVER_VERSION = "0.91.0";
// Pin both the installer and its sibling module. Without the sibling the
// upstream installers fetch executable code from a moving URL.
const source = "https://raw.githubusercontent.com/trycua/cua/76a950fc5e1e630af8f3624bd53353cd9b8cdef3/libs/cua-driver/scripts/";
const installers = {
  darwin: {
    files: {
      "_install-rust.sh": "a6dc2157425e6d67732d07ad836970abef75c8e43690a17956643dc88ad12071",
      "_install-common.sh": "c18784abf4da17e97db6399eb492d8c3d672b1e5a59442cad0160ea90a2e834a",
    },
    args: ["--no-connect", "--no-modify-path", "--no-permissions", "--no-skills", "--no-test"],
  },
  win32: {
    files: {
      "install.ps1": "c98ffecf20aecddce55a65830e8db2f2d169d4538cafcd6cdd86f826bc9102bc",
      "_install-common.psm1": "99f34a84ceab04d4b488b1db4d71536c7a7ac7e645ac2ec295b4fd85244085b6",
    },
    args: ["-NoConnect", "-NoAutoStart", "-NoSkills", "-NoTest", "-NoPathUpdate"],
  },
};

function powershell() {
  return win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

export async function installDriver(platform, download = fetch, run = spawnSync) {
  const dir = mkdtempSync(join(tmpdir(), "gludens-cua-"));
  const { files, args } = installers[platform];
  try {
    for (const [name, sha] of Object.entries(files)) {
      const response = await download(source + name, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error((process.env.GLUDENS_SETUP_LANG === "en" ? `Could not download ${name} (HTTP ${response.status}).` : `下载 ${name} 失败（HTTP ${response.status}）。`));
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (createHash("sha256").update(bytes).digest("hex") !== sha) {
        throw new Error((process.env.GLUDENS_SETUP_LANG === "en" ? `Verification failed for ${name}. Installation cancelled.` : `${name} 校验失败，已取消安装。`));
      }
      // Windows PowerShell 5.1 reads UTF-8 scripts as ANSI without a BOM.
      const body = platform === "win32" && bytes[0] !== 0xef
        ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]) : bytes;
      writeFileSync(join(dir, name), body, { flag: "wx" });
    }
    const windows = platform === "win32";
    const script = windows ? ["-NoProfile", "-File", join(dir, "install.ps1")] : [join(dir, "_install-rust.sh")];
    const result = await run(windows ? powershell() : "/bin/bash", [...script, ...args], {
      cwd: dir, stdio: "inherit",
      env: { ...process.env, CUA_DRIVER_RS_VERSION: DRIVER_VERSION, CUA_DRIVER_RS_TELEMETRY_ENABLED: "false" },
    });
    if (result.status !== 0) throw new Error((process.env.GLUDENS_SETUP_LANG === "en" ? "CUA Driver installation did not finish." : "CUA Driver 安装未完成。"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function probe(program, ...args) {
  const result = spawnSync(program, args, { encoding: "utf8", timeout: 8_000, windowsHide: true });
  return result.status === 0 ? result.stdout.trim() : "";
}

export async function setupCua(ui, {
  platform = process.platform, home = homedir(), exists = existsSync, check = probe, install = installDriver,
} = {}) {
  const english = ui.locale === "en";
  const mac = platform === "darwin";
  if (!mac && platform !== "win32") return false;
  // Follow desktop/src/cua-window.ts, including its precedence for local installs.
  const name = mac ? "cua-driver" : "cua-driver.exe";
  const local = (mac ? posix : win32).join(home, ".local", "bin", name);
  for (;;) {
    const major = mac ? Number(check("sw_vers", "-productVersion").split(".")[0]) : 0;
    const driver = exists(local) ? local : name;
    let problem;
    if (mac && major < 13) {
      problem = (english ? "Recording desktop apps requires macOS 13 or later." : "电脑应用录制需要 macOS 13 或更高版本。");
    } else if (mac && (!check("xcode-select", "-p") || !check("xcrun", "--find", "swiftc"))) {
      problem = (english ? "Swift tools are missing. Run xcode-select --install and check again." : "缺少 Swift 编译工具。请运行 xcode-select --install，完成后重新检测。");
    } else if (!mac && !check(powershell(), "-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()").startsWith("5.1.")) {
      problem = (english ? "Recording desktop apps requires Windows PowerShell 5.1." : "电脑应用录制需要 Windows PowerShell 5.1。");
    } else if (check(driver, "--version")) {
      if (check(driver, "mcp", "--help").includes("--legacy-mcp")) {
        if (mac) {
          const command = driver === local ? "~/.local/bin/cua-driver" : name;
          ui.log(english ? `Run ${command} permissions grant and grant CuaDriver Accessibility and Screen Recording permissions in System Settings.` : `请运行 ${command} permissions grant，在系统设置中为 CuaDriver 开启辅助功能与屏幕录制。`);
          ui.log(english ? "Allow Lite to record the screen too, then restart the desktop app." : "请同时允许 Lite 录制屏幕，授权后重新启动桌面端。");
        } else {
          ui.log(english ? "Desktop recordings on Windows are silent. Script policies may limit recording." : "Windows 电脑应用暂不录音，脚本策略可能限制录制。此平台尚未实机验证。");
        }
        ui.log(english ? "Keep the target window open. Some games ignore background input." : "保持目标窗口打开，部分游戏会忽略后台输入。");
        return true;
      }
      problem = (english ? "Your CUA Driver lacks --legacy-mcp support. Update it manually." : "当前 CUA Driver 不支持 --legacy-mcp，请手动更新。");
    } else if (driver === local) {
      problem = (english ? `Unable to run ${local}. Check the file and its permissions.` : `无法运行 ${local}，请先检查该文件与执行权限。`);
    } else if (mac && major < 14) {
      problem = (english ? "Installing the current CUA Driver requires macOS 14 or later." : "安装当前版 CUA Driver 需要 macOS 14 或更高版本。");
    } else if (await ui.confirm(english ? `Download, verify and run the official CUA installer (${DRIVER_VERSION}) from GitHub?` : `从 GitHub 下载、校验并运行 CUA 官方安装程序（${DRIVER_VERSION}）？`)) {
      try {
        await install(platform);
        if (check(exists(local) ? local : name, "--version")) continue;
        problem = (english ? "CUA Driver was not found after installation. Try again in a new terminal." : "安装后未找到 CUA Driver，请在新终端中重新检测。");
      } catch (error) {
        problem = (english ? `Installation failed. ${error.message}` : `安装失败。 ${error.message}`);
      }
    } else {
      problem = (english ? "Skipped automatic installation." : "已跳过自动安装。");
    }
    ui.log(problem);
    ui.log(english ? `Installation guide  ${guide}\nTroubleshooting  docs/en/setup.md\nCheck  ${name} --version` : `安装指南  ${guide}\n本地排错  docs/zh/setup.md\n检查命令  ${name} --version`);
    if (await ui.select(english ? "Desktop app" : "电脑应用", english
      ? ["Check again", "Skip and continue with browser mode"] : ["重新检测并重试", "跳过，继续浏览器模式"], 1)) return false;
  }
}
