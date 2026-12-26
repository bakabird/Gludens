import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { act, createElement } from "react";
import type { ViewportControlAction, ViewportState } from "@ludens/protocol/viewport";
import { BrowserSizePicker } from "../features/live/browser-size-picker";
import { LocaleProvider } from "../lib/locale";

const browser: ViewportState = {
  stageKind: "browser",
  available: true,
  connected: true,
  machineId: "builtin-browser",
  driver: "browser",
  sessionId: "ws-1",
  width: 529,
  height: 297,
  pointerLocked: false,
  controlMode: "manual",
  capabilities: {
    navigate: true, keyboard: true, mouse: true, pointerLock: true, resize: true, nativeEmbed: true,
  },
};

test("BrowserSizePicker dispatches fixed and adaptive sizes and discards invalid or stale drafts", async t => {
  const { JSDOM } = createRequire(import.meta.url)("jsdom");
  const { window } = new JSDOM('<div id="root"></div>', { url: "http://localhost/" }) as {
    window: Window & typeof globalThis;
  };
  const { document } = window;
  const globals = { window, document, FormData: window.FormData, IS_REACT_ACT_ENVIRONMENT: true };
  const original = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  t.after(() => {
    window.close();
    for (const key of Object.keys(globals)) {
      if (original[key]) Object.defineProperty(globalThis, key, original[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new window.Event("close"));
  };

  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.getElementById("root")!);
  const actions: ViewportControlAction[] = [];
  const render = (state: ViewportState) => act(() => {
    root.render(createElement(LocaleProvider, null, createElement(BrowserSizePicker, {
      state, isAuto: false, onAction(action) { actions.push(action); },
    })));
  });
  const click = (selector: string) => act(() => document.querySelector<HTMLButtonElement>(selector)!.click());

  try {
    await render(browser);
    const trigger = document.querySelector<HTMLButtonElement>("[data-browser-size]")!;
    const dialog = document.querySelector("dialog")!;
    assert.match(trigger.title, /529 × 297/);
    for (const [preset, width, height] of [
      ["phone", 390, 844], ["tablet", 768, 1024], ["desktop", 1280, 720], ["adaptive", 1280, 720],
    ] as const) {
      await click("[data-browser-size]");
      assert.equal(dialog.dataset.slot, "dialog-content");
      await click(`[data-size-preset="${preset}"]`);
      assert.equal(dialog.open, false);
      assert.deepEqual(actions.pop(), { kind: "resize", browserPreset: preset, width, height });
    }

    await render({ ...browser, browserPreset: "phone", width: 390, height: 844 });
    await click("[data-browser-size]");
    assert.ok(dialog.querySelector('[data-size-preset="phone"][aria-pressed="true"]'));
    const widthInput = dialog.querySelector<HTMLInputElement>('[name="width"]')!;
    assert.equal(widthInput.value, "390");
    for (const invalid of ["", "239", "3841", "300.5"]) {
      widthInput.value = invalid;
      await click('button[type="submit"]');
      assert.ok(dialog.open);
      assert.equal(actions.length, 0);
    }
    widthInput.value = "412";
    await click('button[type="submit"]');
    assert.deepEqual(actions.pop(), { kind: "resize", browserPreset: "custom", width: 412, height: 844 });

    await click("[data-browser-size]");
    await render({ ...browser, sessionId: "ws-2" });
    assert.equal(dialog.open, false);
    await click("[data-browser-size]");
    await render({ ...browser, sessionId: "ws-2", controlMode: "auto" });
    assert.equal(dialog.open, false);
    assert.ok(trigger.disabled);
    assert.equal(actions.length, 0);
  } finally {
    await act(() => root.unmount());
  }
});
