import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { readLocale, writeLocale } from "../../scripts/locale.mjs";

test("terminal and local RPC share a preference across profiles and reject remote writes", () => {
  const home = mkdtempSync(join(tmpdir(), "gludens-locale-"));
  try {
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    const cwd = resolve(import.meta.dir, "../..");
    expect(readLocale(home)).toBeUndefined();
    writeLocale("en", home);
    const result = spawnSync(process.execPath, ["-e", `
      import { RpcRouter } from "./server/src/server/rpc-router.ts";
      import assert from "node:assert/strict";
      import { homedir } from "node:os";
      assert.equal(homedir(), process.env.USERPROFILE);
      const router = new RpcRouter({ home: homedir() + "/web", devMode: true });
      const invoke = (method, params, transport = "ws") =>
        router.dispatch(method, params, { transport, isAuthenticated: true }, new AbortController().signal);
      assert.equal(await invoke("locale/get"), "en");
      await assert.rejects(invoke("locale/set", { locale: "fr" }));
      assert.equal(await invoke("locale/set", { locale: "zh" }), "zh");
      assert.equal(await invoke("locale/get", undefined, "uds"), "zh");
      const remote = new RpcRouter({ home: homedir() });
      await assert.rejects(remote.dispatch("locale/set", {locale:"en"},
        { transport: "ws", isAuthenticated: true }, new AbortController().signal), /local session/);
    `], { env, cwd, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(readLocale(home)).toBe("zh");
    if (process.platform === "win32") {
      const menu = spawnSync("cmd.exe", ["/d", "/c", "run.cmd"], {
        cwd, env, input: "L\r\nq\r\n", encoding: "utf8", timeout: 10000,
      });
      expect(menu.status, menu.stderr).toBe(0);
      expect(readLocale(home)).toBe("en");
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 20000);
