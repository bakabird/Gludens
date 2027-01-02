import { expect, test } from "bun:test";
import { installDriver, setupCua } from "./cua.mjs";

function scenario(platform = "darwin") {
  const log = [], probes = [], installs = [];
  const ui = {
    log: line => log.push(line),
    select: async () => 1,
    confirm: async () => false,
  };
  const state = { installed: false, macOS: "15.0", swift: true, legacy: true };
  const options = {
    platform, home: platform === "darwin" ? "/Users/test" : "C:\\Users\\test", exists: () => false,
    check(command, ...args) {
      probes.push([command, ...args]);
      if (command === "sw_vers") return state.macOS;
      if (command === "xcode-select" || command === "xcrun") return state.swift ? "/usr/bin" : "";
      if (command.endsWith("powershell.exe")) return "5.1.19041.1";
      if (!state.installed) return "";
      if (args[0] === "mcp") return state.legacy ? "--legacy-mcp" : "";
      return "cua-driver 0.91.0";
    },
    async install(os) {
      installs.push(os);
      state.installed = true;
    },
  };
  return { ui, state, options, log, probes, installs };
}

test("CUA guidance uses the setup language", async () => {
  const { ui, options, log } = scenario("win32");
  await setupCua({ ...ui, locale: "en" }, options);
  expect(log.join(" ")).toContain("docs/en/setup.md");
  expect(log.join(" ")).not.toMatch(/\p{Script=Han}/u);
});

test("existing user-local binary takes precedence and permission prompts are never triggered", async () => {
  const { ui, options, state, log, probes, installs } = scenario();
  state.installed = true;
  options.exists = () => true;
  expect(await setupCua(ui, options)).toBe(true);
  expect(probes.slice(-2)).toEqual([
    ["/Users/test/.local/bin/cua-driver", "--version"],
    ["/Users/test/.local/bin/cua-driver", "mcp", "--help"],
  ]);
  expect(log.join(" ")).toContain("~/.local/bin/cua-driver permissions grant");
  expect(installs).toEqual([]);
});

test("declining installation gives manual guidance and preserves browser mode", async () => {
  const { ui, options, log, installs } = scenario();
  expect(await setupCua(ui, options)).toBe(false);
  expect(log.join(" ")).toContain("https://cua.ai/docs/cua-driver/quickstart");
  expect(installs).toEqual([]);
});

test("manual Swift repair and installation are rechecked before reporting success", async () => {
  const { ui, state, options, log, installs } = scenario();
  state.swift = false;
  ui.select = async () => { state.swift = true; return 0; };
  ui.confirm = async () => true;
  expect(await setupCua(ui, options)).toBe(true);
  expect(log.join(" ")).toContain("xcode-select --install");
  expect(installs).toEqual(["darwin"]);
});

test("incompatible installation cannot trigger automatic replacement", async () => {
  const { ui, state, options, log, installs } = scenario();
  state.installed = true;
  state.legacy = false;
  ui.confirm = async () => true;
  expect(await setupCua(ui, options)).toBe(false);
  expect(log.join(" ")).toContain("--legacy-mcp");
  expect(installs).toEqual([]);
});

test("current driver installation needs macOS 14 even though capture supports 13", async () => {
  const { ui, state, options, installs } = scenario();
  state.macOS = "13.6";
  ui.confirm = async () => true;
  expect(await setupCua(ui, options)).toBe(false);
  expect(installs).toEqual([]);
});

test("Windows checks PowerShell and the executable and reports the audio limitation", async () => {
  const { ui, options, log, installs, probes } = scenario("win32");
  ui.confirm = async () => true;
  expect(await setupCua(ui, options)).toBe(true);
  expect(installs).toEqual(["win32"]);
  expect(probes[0][0]).toEndWith("powershell.exe");
  expect(probes.at(-1)).toEqual(["cua-driver.exe", "mcp", "--help"]);
  expect(log.join(" ")).toContain("暂不录音");
});

test("a bad download never executes even after the user confirms installation", async () => {
  for (const os of ["darwin", "win32"]) {
    const { ui, options, log } = scenario(os);
    let executed = false;
    options.install = platform => installDriver(platform, async () => new Response("bad install"), () => { executed = true; });
    ui.confirm = async () => true;
    expect(await setupCua(ui, options)).toBe(false);
    expect(log.join(" ")).toContain("校验失败");
    expect(executed).toBe(false);
  }
});
