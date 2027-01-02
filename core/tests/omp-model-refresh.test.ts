import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("one long-lived OMP process sees models.yml additions, edits and deletion", async () => {
  // OMP resolves its default config path at import time. Isolate it from the
  // user's credentials, but run all refreshes in the same SDK process.
  const home = await mkdtemp(join(tmpdir(), "gludens-omp-refresh-"));
  try {
    const probe = Bun.spawn([process.execPath, "-e", `
      import assert from "node:assert/strict";
      import { homedir } from "node:os";
      import { join } from "node:path";
      import { mkdir, writeFile, unlink, utimes } from "node:fs/promises";
      import { listAvailableOmpModels } from "./src/core/agent-omp/models.ts";
      assert.equal(homedir(), process.env.LUDENS_HOME);
      const dir = join(homedir(), ".omp", "agent");
      await mkdir(dir, { recursive: true });
      const path = join(dir, "models.yml");
      const save = async name => {
        await writeFile(path, JSON.stringify({providers: {
          fixture: {api: "openai-completions", baseUrl: "https://example.invalid/v1", apiKey: "offline-test",
            models: [{id: "vendor/flash", name, input: ["text", "image"]}]},
        }}));
        await utimes(path, 1700000000, 1700000000);
      };
      const read = async () => (await listAvailableOmpModels()).models
        .filter(m => m.fullId === "fixture/vendor/flash" && m.authenticated).map(m => m.name);
      assert.deepEqual(await read(), []);
      await save("First");
      assert.deepEqual(await read(), ["First"]);
      await save("Updated");
      assert.deepEqual(await read(), ["Updated"]);
      await unlink(path);
      assert.deepEqual(await read(), []);
    `], {
      cwd: join(import.meta.dir, ".."),
      env: { HOME: home, USERPROFILE: home, LUDENS_HOME: home, PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot, TEMP: home, TMPDIR: home },
      windowsHide: true, stdout: "ignore", stderr: "pipe",
    });
    const [code, error] = await Promise.all([probe.exited, new Response(probe.stderr).text()]);
    expect(code, error).toBe(0);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}, 30000);
