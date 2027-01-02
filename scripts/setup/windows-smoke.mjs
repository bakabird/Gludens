// Exercise the actual Windows launcher and wizard on a disposable runner.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

assert.equal(process.platform, "win32");
const mode = process.argv[2];
const choice = { lite: 1, desktop: 2, web: 3 }[mode];
const home = join(process.env.RUNNER_TEMP, "Gludens smoke " + mode);
const env = { ...process.env, LUDENS_HOME: home, PORT: String(33167 + (choice || 0)) };
const cmd = process.env.ComSpec || "cmd.exe";

function invoke(file, input, timeout) {
  const result = spawnSync(cmd, ["/d", "/c", file], { input, env, timeout, encoding: "utf8" });
  process.stdout.write(result.stdout || "");
  process.stderr.write(result.stderr || "");
  if (result.error) throw result.error;
  assert.equal(result.status, 0, file + " failed");
  return result.stdout;
}

function setup() {
  // Browser only, configure the model later, do not auto-launch.
  const output = invoke("setup.cmd --lang zh", "1\r\n3\r\nn\r\n", 360_000);
  assert.match(output, /\[5\/5\]/);
  assert.match(output, /H\.264 .*AAC/);
  assert.match(output, /配置试玩模型/);
  assert.match(output, /稍后配置/);
  assert.ok(existsSync("core/python/.venv/Scripts/python.exe"));
  assert.ok(["desktop/node_modules", "node_modules"].some(dir => existsSync(join(dir, "electron/dist/electron.exe"))));
  invoke("run.cmd", "q\r\n", 15_000);
}

async function launch() {
  const child = spawn(cmd, ["/d", "/c", "run.cmd"], { env });
  let log = "";
  for (const pipe of [child.stdout, child.stderr]) {
    pipe.setEncoding("utf8");
    pipe.on("data", text => { log += text; process.stdout.write(text); });
  }
  child.stdin.write(choice + "\r\n");
  try {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      await delay(1000);
      assert.equal(child.exitCode, null, "run.cmd exited before " + mode + " was ready");
      const address = "http://127.0.0.1:" + env.PORT;
      const response = await fetch(address, { signal: AbortSignal.timeout(5000) }).catch(() => null);
      if (!response?.ok) continue;
      assert.match(await response.text(), /@vite\/client/);
      if (mode === "web") {
        const server = log.match(/mode=web .*server=(http:\/\/127\.0\.0\.1:\d+)/);
        assert.ok(server, "missing managed server URL");
        const health = await fetch(server[1] + "/health", { signal: AbortSignal.timeout(5000) });
        assert.equal(health.status, 200);
        assert.equal((await health.json()).ok, true);
        console.log("Managed server health check passed");
      } else {
        const file = join(home, "run", "browser-host.json");
        if (!existsSync(file)) continue;
        const { pid } = JSON.parse(readFileSync(file, "utf8"));
        assert.ok(Number.isInteger(pid) && pid > 0);
        const status = spawnSync("bun", ["server/src/cli/main.ts", "status"], { env, encoding: "utf8", timeout: 10000 });
        if (status.status !== 0 || !JSON.parse(status.stdout).running) continue;
        const ping = spawnSync("bun", ["-e", 'import {probeBrowserHost} from "./server/src/daemon/browser-host-client.ts"; process.exit((await probeBrowserHost(process.env.LUDENS_HOME)).available ? 0 : 1)'], {env, timeout: 10000});
        if (ping.status !== 0) continue;
        // Electron owns several windows. Windows can return the companion's
        // title for both clients, so check the dev URL on that same process.
        const info = spawnSync("powershell.exe", ["-NoProfile", "-Command",
          `$p = Get-Process -Id ${pid}; $c = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}';`,
          "@{ title=$p.MainWindowTitle; visible=($p.MainWindowHandle -ne 0); command=$c.CommandLine } | ConvertTo-Json -Compress",
        ], { encoding: "utf8", timeout: 10000 });
        assert.equal(info.status, 0, info.stderr);
        const { title, visible, command } = JSON.parse(info.stdout);
        if (!visible || !title || !log.includes("[ludens] ui=" + address)) continue;
        assert.match(title, /Gludens/);
        const target = command.match(/--server\s+"?([^"\s]+)/)?.[1];
        assert.equal(target, mode === "lite" ? address + "/?client=lite" : address);
        assert.match(command, /--show-window/);
        console.log("Electron PID %s, visible window %s, target %s, BrowserHost ping and daemon OK", pid, title, target);
      }
      await delay(4000);
      assert.equal(child.exitCode, null);
      assert.doesNotMatch(log, /console load failed|console renderer exited|BrowserHost startup failed|AppServerHost is stopped/);
      console.log("Windows %s ready at %s", mode, address);
      return;
    }
    throw Error(mode + " did not become ready");
  } finally {
    if (child.exitCode === null) spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)]);
    spawnSync("bun", ["server/src/cli/main.ts", "stop"], { env, timeout: 10000 });
    const file = join(home, "run", "app-server.log");
    if (existsSync(file)) console.log(readFileSync(file, "utf8").slice(-2000));
  }
}

if (mode === "setup") setup();
else if (choice) await launch();
else throw Error("Expected setup, lite, desktop or web");
