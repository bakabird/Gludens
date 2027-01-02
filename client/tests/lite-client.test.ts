import test, { type TestContext } from "node:test";
import type { LiteTask, LiteTaskInput } from "@ludens/protocol/app-rpc";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { act, createElement } from "react";
import { LudensRpcProvider, type LudensRpcClient } from "../lib/ludens-rpc";
import { LocaleProvider, type Locale } from "../lib/locale";
import { useLocalLanguage } from "../lib/use-local-language";
import { formatTime, normalizeUrl } from "../features/lite/use-lite-tasks";
import { resolveMediaUrl } from "../lib/media-resolver";
import { downloadLocalRecording, recordingDownloadHref } from "../features/lite/recording-download";

test("Lite uses the app-only download route exclusively on the packaged console", () => {
  const local = "ludens-media://local/media?kind=lite&id=abc";
  assert.equal(recordingDownloadHref(local, "abc", "http:"), undefined);
  assert.equal(recordingDownloadHref(local, "abc", "ludens-app:"), "/lite-download?id=abc");
  const remote = "https://example.org/media?kind=lite&id=abc&mt=ticket";
  assert.equal(recordingDownloadHref(remote, "abc", "https:"), remote + "&download=1");
});

test("Lite rejects HTML, partial responses and truncated recordings before downloading", async t => {
  const mp4 = { "Content-Type": "video/mp4" };
  const fallback = "<!doctype html><html></html>";
  const responses = [
    new Response(fallback, { headers: { "Content-Type": "text/html" } }),
    new Response(fallback, { headers: mp4 }),
    new Response("....ftyp", { status: 206, headers: mp4 }),
    new Response("....ftyp", { headers: { ...mp4, "Content-Length": "999" } }),
  ];
  const fetchMock = t.mock.method(globalThis, "fetch", async () => responses.shift()!);
  const url = "ludens-media://local/media?kind=lite&id=abc";
  while (responses.length) {
    await assert.rejects(downloadLocalRecording(url, "test.mp4"), /MP4/);
  }
  assert.equal(fetchMock.mock.calls.length, 4);
});

test("Lite accepts a bare local dev host and preserves paths, queries and fragments", () => {
  assert.equal(normalizeUrl("127.0.0.1:5173"), "http://127.0.0.1:5173/");
  assert.equal(normalizeUrl(" example.org/a?b=1#c "), "https://example.org/a?b=1#c");
  for (const url of ["", "/tmp/test", "file:///tmp/a", "https://user:pass@example.org", "javascript:alert(1)"]) {
    assert.equal(normalizeUrl(url), null);
  }
});

test("Lite displays seconds and hours, and resolves recording URLs via the media route", () => {
  assert.equal(formatTime(9), "00:09");
  assert.equal(formatTime(3599), "59:59");
  assert.equal(formatTime(3601), "01:00:01");
  const ref = {kind:"lite",id:"abc"} as const;
  assert.equal(resolveMediaUrl(ref, {kind:"electron-local"}),"ludens-media://local/media?kind=lite&id=abc");
  assert.equal(resolveMediaUrl(ref, {kind:"remote",url:"https://example.org"}, "ticket"),
    "https://example.org/media?kind=lite&id=abc&mt=ticket");
});

async function renderLite(t: TestContext, remote = false, recording: Partial<LiteTask> = {}, prefs?: { locale: Locale }) {
  const require = createRequire(import.meta.url);
  require.extensions[".css"] ??= () => {};
  const { JSDOM } = require("jsdom");
  const { window } = new JSDOM('<div id="root"></div>', {
    url: "http://localhost/?client=lite&task=old", pretendToBeVisual: true,
  }) as { window: Window & typeof globalThis };
  window.scrollTo = () => {};
  const { document, location, history, requestAnimationFrame } = window;
  const globals = { window, document, location, history, requestAnimationFrame, IS_REACT_ACT_ENVIRONMENT: true };
  const original = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  t.after(async () => {
    await act(() => root.unmount());
    window.close();
    for (const key of Object.keys(globals)) {
      if (original[key]) Object.defineProperty(globalThis, key, original[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const { createRoot } = await import("react-dom/client");
  const { default: LiteClient } = require("../features/lite/lite-client");
  const input = { url: "http://localhost:5173/game?x=1#start", model: "test/b", effort: "high", serviceTier: "priority", seconds: 2400,
    portrait: false, prompt: "手动展示玩法" };
  const old = Object.freeze({ ...input, id: "old", createdAt: 1, startedAt: 1000, endedAt: 3000,
    recorded: true, status: "stopped", ...recording });
  const missing = { ...old, id: "missing", status: "failed", recorded: false, compactRecorded: false, error: "failed",
    model: "test/missing", seconds: 73, prompt: undefined };
  const starts: LiteTaskInput[] = [];
  const target = remote ? { kind: "remote", url: "https://example.org" } as const : { kind: "electron-local" } as const;
  const rows: unknown[] = [old, missing];
  let refreshes = 0;
  const rpc = {
    getSnapshot: () => ({ isReady: true, target, serverInfo: { capabilities: { hostStorageConfig: true } } }),
    subscribeSnapshot: () => () => {},
    async call(method: string, params: unknown) {
      if (method === "models/list") {
        refreshes++;
        return { models: [
          { fullId: "test/a", authenticated: true, supportedEfforts: [], supportedServiceTiers: [] },
          { fullId: "test/b", authenticated: true, supportedEfforts: ["low", "high"], supportedServiceTiers: ["priority"] },
          { fullId: "test/noauth", authenticated: false },
        ] };
      }
      if (prefs && method === "locale/get") return prefs.locale;
      if (prefs && method === "locale/set") return prefs.locale = (params as { locale: Locale }).locale;
      if (method === "lite/list") return rows.slice();
      if (method === "lite/start") {
        const request = params as LiteTaskInput;
        starts.push(request);
        const task = { ...old, ...request, id: "new-" + starts.length, width: 1280, height: 800 };
        rows.unshift(task);
        return task;
      }
      throw new Error(method);
    },
  } as unknown as LudensRpcClient;
  const root = createRoot(document.getElementById("root")!);
  const click = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click());
  const field = (selector: string) => document.querySelector<HTMLInputElement>(selector)!;
  const change = (selector: string, value: string) => act(async () => {
    const select = document.querySelector<HTMLSelectElement>(selector)!;
    select.value = value;
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  function WithLanguage() {
    return createElement(LocaleProvider, { language: useLocalLanguage(), children: createElement(LiteClient) });
  }
  await act(async () => root.render(createElement(LudensRpcProvider, {
    client: rpc, initialTarget: target, children: createElement(prefs ? WithLanguage : LiteClient),
  })));
  return { field, click, change, starts, input, window, document, location, refreshes: () => refreshes };
}

test("Lite follows terminal preferences on load and focus and writes explicit changes", async t => {
  const prefs = { locale: "zh" as Locale };
  const { click, window, document } = await renderLite(t, false, {}, prefs);
  assert.equal(document.documentElement.lang, "zh-CN");
  await click(".lt-language");
  assert.equal(prefs.locale, "en");
  assert.equal(document.documentElement.lang, "en");
  prefs.locale = "zh";
  await act(async () => { window.dispatchEvent(new window.Event("focus")); });
  assert.equal(document.documentElement.lang, "zh-CN");
});

test("Lite leaves the remote host language untouched", async t => {
  const prefs = { locale: "en" as Locale };
  const { click, document } = await renderLite(t, true, {}, prefs);
  const initial = document.documentElement.lang;
  await click(".lt-language");
  assert.notEqual(document.documentElement.lang, initial);
  assert.equal(prefs.locale, "en");
});

test("Lite freezes the countdown while waiting for the app and keeps Stop available", async t => {
  const { document } = await renderLite(t, false, {
    mode: "app", status: "running", recorded: false, endedAt: undefined, seconds: 60,
    pausedAt: 12000, pausedMs: 2000,
  });
  assert.equal(document.querySelector(".lt-preview footer code")!.textContent, "lite.remaining 00:51");
  assert.equal(document.querySelector(".lt-stage [role=status]")!.textContent, "lite.restoreWindow");
  assert.equal(document.querySelectorAll('.lt-status[data-state="paused"]').length, 2);
  assert.ok(document.querySelector(".lt-stop:enabled"));
});

test("Lite excludes pause time in history and keeps interrupted recordings playable", async t => {
  const { document } = await renderLite(t, false, { status: "failed", pausedMs: 1000 });
  assert.equal(document.querySelector(".lt-row code")!.textContent, "00:01");
  assert.equal(document.querySelector("video")!.src, "ludens-media://local/media?kind=lite&id=old");
  assert.equal(document.querySelectorAll(".lt-download:enabled").length, 2);
});

test("Lite switches playback and download together and exposes both files in history", async t => {
  const { click, document } = await renderLite(t, true, { compactRecorded: true });
  const video = () => document.querySelector("video")!.src;
  const download = () => document.querySelector<HTMLAnchorElement>(".lt-preview a.lt-download")!;
  const base = "https://example.org/media?kind=lite&id=old";
  assert.equal(video(), base);
  assert.equal(download().download, "ludens-old.mp4");
  await click(".lt-cuts button:last-child");
  assert.equal(video(), base + "-compact");
  assert.equal(download().download, "ludens-old-compact.mp4");
  assert.equal(download().href, base + "-compact&download=1");
  assert.deepEqual(Array.from(document.querySelectorAll<HTMLAnchorElement>(".lt-history a.lt-download"), a => a.href),
    [base + "&download=1", base + "-compact&download=1"]);
  await click(".lt-cuts button:first-child");
  assert.equal(video(), base);
  assert.equal(download().href, base + "&download=1");
});

test("Lite offers the full video during compact export", async t => {
  const { document } = await renderLite(t, false, { status: "finishing" });
  assert.equal(document.querySelector("video")!.src, "ludens-media://local/media?kind=lite&id=old");
  assert.equal(document.querySelector(".lt-preview .lt-status")!.textContent, "lite.exportingCompact");
  assert.equal(document.querySelectorAll(".lt-download:enabled").length, 2);
  assert.equal(document.querySelector(".lt-cuts"), null);
});

test("Lite retains full playback and downloads if compact export fails", async t => {
  const { document } = await renderLite(t, false, { compactError: "encoding failed" });
  assert.equal(document.querySelector(".lt-preview [role=alert]")!.textContent, "lite.compactError");
  assert.equal(document.querySelector("video")!.src, "ludens-media://local/media?kind=lite&id=old");
  assert.equal(document.querySelectorAll(".lt-download:enabled").length, 2);
  assert.equal(document.querySelector(".lt-cuts"), null);
});

test("Lite keeps a compact recording accessible after the full file is removed", async t => {
  const { document } = await renderLite(t, false, { recorded: false, compactRecorded: true });
  assert.equal(document.querySelector("video")!.src, "ludens-media://local/media?kind=lite&id=old-compact");
  assert.equal(document.querySelectorAll(".lt-download:enabled").length, 2);
  assert.equal(document.querySelector(".lt-cuts"), null);
});

test("Lite restores model options, saves local defaults and starts only the edited draft", async t => {
  const { field, click, change, starts, input, window, document, location, refreshes } = await renderLite(t);
  assert.ok(document.querySelector("video"));
  assert.equal(document.querySelectorAll("button.lt-download").length, 2);
  assert.equal(document.querySelector('a[href^="/lite-download"]'), null);
  await click(".lt-refill");
  assert.equal(location.search, "?client=lite");
  assert.equal(document.querySelector("video"), null);
  assert.equal(field("#lt-url").value, input.url);
  assert.equal(field("#lt-prompt").value, input.prompt);
  assert.equal(field('input[type="number"]').value, "40");
  assert.equal(field("select").value, "60");
  assert.equal(field(".lt-preview").dataset.portrait, "false");
  await click(".lt-model-heading button");
  assert.equal(field("#lt-effort").value, "high");
  assert.equal(field("#lt-tier").value, "priority");
  assert.equal(document.querySelectorAll("#lt-tier option").length, 2);
  await change("#lt-effort", "low");
  await change("#lt-tier", "");
  await click(".lt-model-line:last-child button");
  assert.deepEqual(JSON.parse(window.localStorage.getItem("ludens-lite-model")!), { model: "test/b", effort: "low" });
  await click(".lt-row:last-child .lt-refill");
  assert.equal(field('input[type="number"]').value, "73");
  assert.equal(field("select").value, "1");
  assert.equal(field("#lt-prompt").value, "");
  assert.equal(field('button[type="submit"]').disabled, true);
  await click(".lt-new");
  assert.equal(field("#lt-url").value, "");
  await click(".lt-model-heading button");
  assert.equal(field("#lt-effort").value, "low");
  assert.equal(field("#lt-tier").value, "");
  await click(".lt-model-line:first-child button");
  assert.equal(refreshes(), 2);
  assert.equal(field("#lt-effort").value, "low");
  await change("#lt-tier", "priority");
  await click("#lt-model");
  assert.equal(document.querySelectorAll(".lt-menu button").length, 2);
  await click(".lt-menu button");
  assert.equal(field("#lt-effort").disabled, true);
  assert.equal(field("#lt-tier").disabled, true);
  await click("#lt-model");
  await click(".lt-menu button:last-child");
  assert.equal(field("#lt-effort").value, "");
  assert.equal(field("#lt-tier").value, "");
  await click(".lt-model-line:last-child button:last-child");
  assert.equal(window.localStorage.getItem("ludens-lite-model"), null);
  await click(".lt-refill");
  await click(".lt-size button");
  assert.deepEqual(starts, []);
  await click('button[type="submit"]');
  assert.deepEqual(starts, [{ ...input, portrait: true }]);
});

test("Lite lists windows on demand and only restores the exact same window", async t => {
  const { field, click, change, starts, input, window, document } = await renderLite(t);
  const app = { id: "opaque-id", name: "Game" };
  let windows = [app];
  let calls = 0;
  Object.defineProperty(window, "ludens", { value: {
    window: { platform: "darwin", initialState: { captionStyle: "macos" } },
    dialog: { async hasCuaDriver() { return true; }, async listAppWindows() {
      calls++;
      if (calls === 1) throw new Error("permission denied");
      return windows;
    } },
  } });
  await click(".lt-refill");
  assert.equal(calls, 0);
  await click(".lt-mode button:last-child");
  assert.equal(document.querySelector("#lt-url, .lt-size"), null);
  assert.equal(field("#lt-window-hint").textContent, "lite.macWindowHint");
  assert.equal(field(".lt-app-window [role=alert]").textContent, "permission denied");
  assert.equal(field(".lt-run").disabled, true);
  await click(".lt-app-window button");
  assert.equal(field("#lt-window").value, "");
  assert.equal(field(".lt-run").disabled, true);
  await change("#lt-window", app.id);
  assert.equal(field(".lt-run").disabled, false);
  await click(".lt-mode button:first-child");
  assert.equal(field("#lt-url").value, input.url);
  assert.ok(field(".lt-size"));
  await click(".lt-mode button:last-child");
  assert.equal(field("#lt-window").value, app.id);
  await click(".lt-run");
  assert.deepEqual(starts, [{ ...input, mode: "app", app, url: "", portrait: false }]);
  assert.equal(field(".lt-preview header code").textContent, "1280 × 800");
  assert.equal(field(".lt-row > button").title, app.name);
  assert.equal(calls, 3, "viewing a recording should not request window access");
  await click(".lt-refill");
  assert.equal(field("#lt-window").value, app.id);
  windows = [{ ...app, id: "different" }];
  await click(".lt-refill");
  assert.equal(field("#lt-window").value, "");
  assert.equal(field(".lt-app-window [role=alert]").textContent, "lite.staleWindow");
  assert.equal(field(".lt-run").disabled, true);
  await change("#lt-window", windows[0].id);
  assert.equal(field(".lt-run").disabled, false);
});

test("Windows refresh checks CUA and keeps the window guidance when installed", async t => {
  const { field, click, window } = await renderLite(t);
  let installed = false;
  Object.defineProperty(window, "ludens", { value: {
    window: { platform: "win32", initialState: { captionStyle: "win32-overlay" } },
    dialog: {
      async listAppWindows() { return [{ id: "win", name: "Game" }]; },
      async hasCuaDriver() { return installed; },
    },
  } });
  await click(".lt-mode button:last-child");
  assert.equal(field(".lt-driver p").textContent, "lite.cuaRequired");
  assert.equal(field("#lt-window-hint").textContent, "lite.winWindowHint");
  installed = true;
  await click(".lt-app-window button");
  assert.equal(field("#lt-window-hint").textContent, "lite.winWindowHint");
  assert.equal(field(".lt-driver"), null);
});

test("Lite separates URL, browser and app targets and guides CUA installation", async t => {
  const { field, click, change, starts, window, document } = await renderLite(t);
  const app = { id: "game", name: "Game" };
  const browser = { id: "ff", name: "Firefox", kind: "browser-window" };
  const scopes: string[] = [];
  const results = ["cancelled", "failed", "installed"];
  let confirmed = false;
  let installed = false;
  Object.defineProperty(window, "ludens", { value: {
    window: { platform: "win32", initialState: { captionStyle: "win32-overlay" } },
    dialog: {
      async listAppWindows(scope: string) { scopes.push(scope); return scope === "browser" ? [browser] : [app]; },
      async prepareAppWindow(id: string) {
        assert.equal(id, browser.id);
        return confirmed ? browser : null;
      },
      async hasCuaDriver() { return installed; },
      async installCuaDriver() {
        const result = results.shift();
        installed = result === "installed";
        return result;
      },
    },
  } });
  await click(".lt-refill");
  assert.equal(document.querySelectorAll(".lt-mode button").length, 3);
  assert.ok(field("#lt-url"));
  assert.deepEqual(scopes, []);
  await click(".lt-mode button:nth-child(2)");
  assert.equal(field("#lt-url"), null);
  await change("#lt-window", browser.id);
  assert.equal(field(".lt-run").disabled, true);
  await click(".lt-driver button");
  assert.ok(field(".lt-driver button"));
  assert.equal(field(".lt-driver [role=alert]"), null);
  await click(".lt-driver button");
  assert.ok(field(".lt-driver [role=alert]"));
  await click(".lt-driver button");
  assert.equal(field(".lt-driver"), null);
  assert.equal(field(".lt-run").disabled, false);
  await click(".lt-mode button:last-child");
  assert.equal(field("#lt-window").value, "");
  assert.equal(field(".lt-edge"), null);
  await change("#lt-window", app.id);
  await click(".lt-mode button:nth-child(2)");
  assert.equal(field("#lt-window").value, browser.id);
  assert.deepEqual(scopes, ["browser", "app", "browser"]);
  await click(".lt-run");
  assert.equal(starts.length, 0);
  confirmed = true;
  await click(".lt-run");
  assert.deepEqual(starts[0].app, browser);
  await click(".lt-refill");
  assert.equal(field(".lt-mode button:nth-child(2)").getAttribute("aria-pressed"), "true");
  assert.equal(field("#lt-window").value, browser.id);
});

test("Lite pairs Edge without disclosing the code or silently switching targets", async t => {
  const { field, click, change, starts, window, document } = await renderLite(t);
  const app = { id: "opaque", name: "Same title", kind: "edge-window" };
  const tab = { id: "paired", name: "Same title", kind: "edge-tab" };
  const calls: boolean[] = [];
  const copied: string[] = [];
  const code = "12345.test-secret";
  const windows = [app];
  let paired = false;
  Object.defineProperty(window.navigator, "clipboard", { value: {
    async writeText(text: string) { copied.push(text); },
  } });
  Object.defineProperty(window, "ludens", { value: {
    window: { platform: "win32", initialState: { captionStyle: "win32-overlay" } },
    dialog: {
      async listAppWindows() { return windows.slice(); },
      async hasCuaDriver() { return false; },
      async edgeStatus() { return paired ? "connected" : "unpaired"; },
      async openEdgeExtensions() { return false; },
      async forgetEdge() { paired = false; },
      async prepareEdgeTab(folder: boolean) {
        calls.push(folder);
        if (calls.length === 2) throw new Error(code);
        return folder ? "" : code;
      },
    },
  } });
  await click(".lt-refill");
  await click(".lt-mode button:nth-child(2)");
  await change("#lt-window", app.id);
  assert.equal(field("#lt-window-hint").textContent, "lite.edgeWindowHint");
  assert.deepEqual(calls, []);
  await click(".lt-edge summary");
  await click(".lt-edge li:first-child button");
  assert.equal(field(".lt-edge [role=alert]").textContent, "lite.edgeManual");
  await click(".lt-edge li:nth-child(2) button");
  assert.deepEqual(copied, []);
  await click(".lt-edge li:nth-child(3) button");
  assert.equal(field(".lt-edge [role=alert]").textContent, "lite.edgeError");
  await click(".lt-edge li:nth-child(3) button");
  assert.deepEqual(calls, [true, false, false]);
  assert.deepEqual(copied, [code]);
  assert.ok(!document.body.innerHTML.includes(code));
  windows.push(tab);
  paired = true;
  await click(".lt-app-window .lt-model-heading button");
  assert.equal(field(".lt-edge summary"), null);
  assert.equal(field(".lt-edge [role=status]").textContent, "lite.edgeConnected");
  assert.equal(field("#lt-window").value, "");
  assert.equal(field(".lt-run").disabled, true);
  assert.match(field('#lt-window option[value="paired"]').textContent!, /lite.edgeTab/);
  await change("#lt-window", tab.id);
  assert.equal(field(".lt-driver"), null);
  assert.equal(field("#lt-window-hint").textContent, "lite.edgeTabHint");
  await click(".lt-run");
  assert.deepEqual(starts[0].app, tab);
  assert.ok(!JSON.stringify(starts).includes(code));
  await click(".lt-refill");
  assert.equal(field("#lt-window").value, tab.id);
  const next = { ...tab, id: "another" };
  windows.push(next);
  await click(".lt-app-window .lt-model-heading button");
  await change("#lt-window", next.id);
  await click(".lt-run");
  assert.deepEqual(starts[1].app, next);
  assert.deepEqual(copied, [code]);
});

test("Lite keeps an offline pairing until the user confirms unpairing", async t => {
  const { field, click, change, window } = await renderLite(t);
  const tab = { id: "first", name: "Example", kind: "edge-tab" };
  let status = "offline";
  let attempts = 0;
  Object.defineProperty(window, "ludens", { value: {
    window: { platform: "win32", initialState: { captionStyle: "win32-overlay" } },
    dialog: {
      async listAppWindows() { return status === "connected" ? [tab] : []; },
      async hasCuaDriver() { return true; },
      async edgeStatus() { return status; },
      async prepareEdgeTab() { throw new Error("Unexpected pairing"); },
      async forgetEdge() {
        attempts++;
        if (attempts === 1) throw new Error("failure");
        status = "unpaired";
      },
    },
  } });
  await click(".lt-refill");
  await click(".lt-mode button:nth-child(2)");
  assert.equal(field(".lt-edge summary"), null);
  assert.equal(field(".lt-edge [role=status]").textContent, "lite.edgeOffline");
  await click(".lt-edge-state button");
  await click(".lt-edge-state button:first-of-type");
  assert.equal(attempts, 0);
  status = "connected";
  await click(".lt-app-window .lt-model-heading button");
  await change("#lt-window", tab.id);
  assert.equal(field(".lt-run").disabled, false);
  await click(".lt-edge-state button");
  await click(".lt-edge-state button:last-child");
  assert.equal(field(".lt-edge [role=alert]").textContent, "lite.edgeForgetError");
  assert.equal(field(".lt-edge summary"), null);
  await click(".lt-edge-state button");
  await click(".lt-edge-state button:last-child");
  assert.equal(attempts, 2);
  assert.equal(field(".lt-edge summary").textContent, "lite.pairEdge");
  assert.equal(field("#lt-window").value, "");
  assert.equal(field(".lt-run").disabled, true);
});

test("Lite does not enumerate local windows on a remote connection", async t => {
  const { field, click, window } = await renderLite(t, true);
  let calls = 0;
  Object.defineProperty(window, "ludens", { value: {
    window: { platform: "win32", initialState: { captionStyle: "win32-overlay" } },
    dialog: { async listAppWindows() { calls++; return []; }, async prepareEdgeTab() { calls++; } },
  } });
  await click(".lt-mode button:last-child");
  assert.equal(field("#lt-window-hint").textContent, "lite.desktopRequired");
  assert.equal(field(".lt-edge"), null);
  assert.equal(field("#lt-window").disabled, true);
  assert.equal(field(".lt-run").disabled, true);
  assert.equal(calls, 0);
});
