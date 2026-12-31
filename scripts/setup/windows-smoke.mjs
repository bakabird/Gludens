// Exercise the actual Windows launcher and wizard on a disposable runner.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

assert.equal(process.platform, "win32");
const home = join(process.env.RUNNER_TEMP, "Gludens smoke");
const env = { ...process.env, LUDENS_HOME: home, PORT: "33167" };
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
  const output = invoke("setup.cmd", "1\r\n3\r\nn\r\n", 360_000);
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
  child.stdin.write("1\r\n");
  try {
    const deadline = Date.now() + 100_000;
    while (Date.now() < deadline) {
      await delay(1000);
      assert.equal(child.exitCode, null, "run.cmd exited before Lite was ready");
      if (!existsSync(join(home, "run", "browser-host.json"))) continue;
      const status = spawnSync("bun", ["server/src/cli/main.ts", "status"], { env, encoding: "utf8", timeout: 10000 });
      if (status.status !== 0 || !JSON.parse(status.stdout).running) continue;
      const response = await fetch("http://127.0.0.1:33167/?client=lite", { signal: AbortSignal.timeout(5000) });
      assert.equal(response.status, 200);
      assert.match(await response.text(), /@vite\/client/);
      const electron = spawnSync("powershell.exe", ["-NoProfile", "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Where-Object { $_.CommandLine -like '*client=lite*' } | Select-Object -ExpandProperty ProcessId",
      ], { encoding: "utf8", timeout: 10000 });
      assert.match(electron.stdout, /\d+/, "missing Lite Electron process");
      await delay(4000);
      assert.equal(child.exitCode, null);
      assert.doesNotMatch(log, /console load failed|console renderer exited|BrowserHost startup failed/);
      console.log("Lite Electron PID %s, Vite, BrowserHost and daemon ready", electron.stdout.trim());
      return;
    }
    throw Error("Lite did not become ready");
  } finally {
    if (child.exitCode === null) spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)]);
    spawnSync("bun", ["server/src/cli/main.ts", "stop"], { env, timeout: 10000 });
    const file = join(home, "run", "app-server.log");
    if (existsSync(file)) console.log(readFileSync(file, "utf8").slice(-2000));
  }
}

if (process.argv[2] === "setup") setup();
else if (process.argv[2] === "launch") await launch();
else throw Error("Expected setup or launch");
