import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const shell = process.platform === "win32" ? join(process.env.ProgramFiles, "Git/bin/sh.exe") : "/bin/sh";

test("POSIX launchers share explicit language changes and leave system defaults unsaved", { skip: !existsSync(shell) }, () => {
  const home = mkdtempSync(join(tmpdir(), "gludens launcher "));
  try {
    const locale = join(home, ".gludens/locale");
    function invoke(entry, args, input = "") {
      const result = spawnSync(shell, [entry, ...args], {
        cwd: fileURLToPath(new URL("../../", import.meta.url)),
        env: { ...process.env, HOME: home, LC_ALL: "C" },
        input, encoding: "utf8", timeout: 5000,
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    }
    assert.match(invoke("run", [], "q\n"), /Launch Gludens/);
    assert.ok(!existsSync(locale));
    // Emulate macOS and a compatible Bun without touching the actual installation.
    const bun = join(home, "bun");
    writeFileSync(bun, '#!/bin/sh\nif [ "$1" = --version ]; then echo 1.4.0; else echo "$GLUDENS_SETUP_LANG"; fi\n', { mode: 0o755 });
    const setup = 'uname() { echo Darwin; }; export LUDENS_BUN="$HOME/bun"; . ./setup';
    assert.equal(invoke("-c", [setup, "setup", "--lang", "zh"]).trim(), "zh");
    assert.equal(readFileSync(locale, "utf8"), "zh\n");
    const menu = invoke("run", [], "l\nq\n");
    assert.ok(menu.includes("L) 切换到英文（Switch to English）"));
    assert.ok(menu.includes("L) Switch to Chinese (切换到中文)"));
    assert.equal(readFileSync(locale, "utf8"), "en\n");
    assert.equal(invoke("-c", [setup, "setup"]).trim(), "en");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
