import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { buildDevExecutionPlan } from "../dev.mjs";

const windows = readFileSync(new URL("./windows.ps1", import.meta.url), "utf8");

test("Windows entry points preserve paths and return the child exit status", () => {
  for (const mode of ["Setup", "Run"]) {
    const entry = readFileSync(new URL(`../../${mode.toLowerCase()}.cmd`, import.meta.url), "utf8");
    assert.ok(entry.includes(`-File "%~dp0scripts\\setup\\windows.ps1" -Mode ${mode}`));
    assert.match(entry, /exit \/b %ERRORLEVEL%\s*$/i);
  }
  assert.equal(windows.charCodeAt(0), 0xfeff); // PowerShell 5.1 Chinese text
  assert.match(windows, /& \$bun scripts\/setup\/index\.mjs\s+exit \$LASTEXITCODE/);
  assert.match(windows, /& \$bun scripts\/dev\.mjs @launch --home \$dataDir --port \$port\s+exit \$LASTEXITCODE/);
});

test("WinGet is only offered to setup users without compatible Bun and requires consent", () => {
  assert.match(windows, /-ge \[version\]'1\.4\.0'/);
  const consent = windows.indexOf("if ([Console]::ReadLine() -match");
  const missing = windows.indexOf("if (!$bun -and $Mode -eq 'Setup')");
  const install = windows.indexOf("& winget.exe install --id Oven-sh.Bun --exact --source winget");
  assert.ok(0 <= missing && missing < consent && consent < install);
  assert.ok(windows.indexOf("$bun = Find-CompatibleBun", install) > install);
});

test("Windows launcher menu arguments reach the existing Lite, desktop and web modes", () => {
  const home = resolve("试玩 目录");
  const menu = new Map();
  for (const [, key, list] of windows.matchAll(/'(\d?)'\s+\{ \$launch = @\(([^)]+)\)/g)) {
    const args = Array.from(list.matchAll(/'([^']+)'/g), m => m[1]);
    const plan = buildDevExecutionPlan([...args, "--home", home, "--port", "3016"], {});
    menu.set(key, plan);
  }
  assert.deepEqual(menu.get(""), menu.get("1"));
  assert.equal(menu.get("1").desktopDevUrl, "http://127.0.0.1:3016/?client=lite");
  assert.equal(menu.get("2").desktopDevUrl, "http://127.0.0.1:3016");
  assert.equal(menu.get("3").mode, "web");
  assert.deepEqual(menu.get("3").viteArgs.slice(-2), ["--open", "/"]);
  assert.match(windows, /'3'.*Join-Path \$dataDir 'web'/);
});

test("Windows runs both .cmd files from a different directory", { skip: process.platform !== "win32" }, () => {
  const root = mkdtempSync(join(tmpdir(), "试玩 项目 "));
  try {
    mkdirSync(join(root, "scripts/setup"), { recursive: true });
    for (const name of ["setup.cmd", "run.cmd", "scripts/setup/windows.ps1"]) {
      copyFileSync(new URL("../../" + name, import.meta.url), join(root, name));
    }
    writeFileSync(join(root, "scripts/setup/index.mjs"), "console.log(process.env.GLUDENS_SETUP_LANG); process.exit(42);");
    writeFileSync(join(root, "scripts/dev.mjs"), "console.log(JSON.stringify(process.argv.slice(2)));");
    function invoke(name, input = "", args = "") {
      return spawnSync(process.env.ComSpec, ["/d", "/s", "/c", `""${join(root, name)}" ${args}"`], {
        cwd: tmpdir(), input, encoding: "utf8", timeout: 15000, windowsVerbatimArguments: true,
        env: { ...process.env, USERPROFILE: root, LUDENS_BUN: process.execPath, LUDENS_HOME: "test home", PORT: "3021" },
      });
    }
    const locale = join(root, ".gludens", "locale");
    const setup = invoke("setup.cmd", "", "--lang en");
    assert.equal(setup.status, 42, setup.stderr);
    assert.equal(setup.stdout.trim(), "en");
    assert.equal(readFileSync(locale, "utf8"), "en\n");
    const toggle = invoke("run.cmd", "L\nq\n");
    assert.equal(toggle.status, 0, toggle.stderr);
    assert.match(toggle.stdout, /L\) Switch to Chinese[\s\S]*L\) .*Switch to English/);
    assert.equal(readFileSync(locale, "utf8"), "zh\n");
    assert.equal(invoke("setup.cmd").stdout.trim(), "zh");
    assert.equal(invoke("run.cmd", "q\n", "--lang fr").status, 1);
    assert.equal(readFileSync(locale, "utf8"), "zh\n");
    const web = invoke("run.cmd", "3\n");
    assert.equal(web.status, 0, web.stderr);
    assert.ok(web.stdout.includes(JSON.stringify(["web", "--open", "/", "--home", "test home\\web", "--port", "3021"])));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
