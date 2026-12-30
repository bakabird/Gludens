import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveModelProxyEnv } from "../src/daemon/model-proxy.ts";
import { readJobRecord, startBackgroundJob, stopBackgroundJob } from "../src/daemon/process-manager.ts";

test("explicit HTTP(S) proxy settings override system discovery and preserve bypass rules", async () => {
  const proxy = await resolveModelProxyEnv({
    http_proxy: "http://proxy.test:3128", HTTPS_PROXY: "http://user:password@proxy.test:3129",
    no_proxy: ".internal,localhost",
  }, async () => { throw new Error("must not read system settings"); });
  expect(proxy).toEqual({
    HTTP_PROXY: "http://proxy.test:3128", HTTPS_PROXY: "http://user:password@proxy.test:3129",
    NO_PROXY: ".internal,localhost,127.0.0.1,::1,[::1]",
  });
});

test("scutil settings apply only enabled HTTP(S) proxies and preserve system exclusions", async () => {
  const settings = `<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
    1 : intranet.test
  }
  HTTPEnable : 1
  HTTPPort : 3456
  HTTPProxy : ::1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSProxy : socks.test
}`;
  const proxy = await resolveModelProxyEnv({ NO_PROXY: "example.test" }, async () => settings);
  expect(proxy).toEqual({
    HTTP_PROXY: "http://[::1]:3456",
    HTTPS_PROXY: "http://127.0.0.1:7897",
    NO_PROXY: "example.test,.local,intranet.test,localhost,127.0.0.1,::1,[::1]",
  });
  const invalid = await resolveModelProxyEnv({}, async () =>
    settings.replace("HTTPEnable : 1", "HTTPEnable : 0").replace("7897", "65536"));
  expect(invalid.HTTP_PROXY).toBeUndefined();
  expect(invalid.HTTPS_PROXY).toBeUndefined();
  expect(await resolveModelProxyEnv({}, async () => "")).toEqual({});
});

test("only the Core host inherits the proxy and no credentials enter job records", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "ludens-proxy-"));
  try {
    for (const name of ["host", "baseware"]) {
      const job = await startBackgroundJob({
        cwd, name,
        env: { PATH: process.env.PATH, HTTPS_PROXY: "http://user:private-fixture@proxy.test:8080" },
        command: [process.execPath, "-e", `
          const proxy = process.env.HTTPS_PROXY;
          console.log(JSON.stringify({
            hasProxy: Boolean(proxy && new URL(proxy).password),
            local: Boolean(process.env.NO_PROXY?.includes("127.0.0.1")),
          }));
        `],
      });
      try {
        for (let i = 0; i < 60 && (await readJobRecord(job.stateFile))?.state !== "exited"; ++i) {
          await Bun.sleep(25);
        }
        expect(JSON.parse(await readFile(job.log, "utf8"))).toEqual({
          hasProxy: name === "host", local: name === "host",
        });
        expect(await readFile(job.stateFile, "utf8")).not.toContain("private-fixture");
      } finally {
        await stopBackgroundJob(job.stateFile);
      }
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
