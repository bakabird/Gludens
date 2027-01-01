import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PixelMark, pixelMarkStates } from "../components/ui/pixel-mark";

const count = (html: string, cls: string) => html.split(`class="${cls}"`).length - 1;

test("PixelMark at rest draws a G, a D-pad and two action buttons", () => {
  const html = renderToStaticMarkup(createElement(PixelMark));
  assert.equal(count(html, "pm-c"), 1);
  assert.match(html, /<path class="pm-c"/);
  assert.match(html, /viewBox="0 0 16 16"/);
  assert.equal(count(html, "pm-h"), 1);
  assert.equal(count(html, "pm-b"), 1);
  assert.equal(count(html, "pm-p"), 1);
  assert.match(html, /data-state="idle"/);
  assert.match(html, /aria-hidden="true"/);
  assert.doesNotMatch(html, /data-loading|data-filled|data-assemble|role="img"/);
});

test("PixelMark exposes every state and motion flag as attributes for the stylesheet", () => {
  for (const state of pixelMarkStates) {
    assert.match(renderToStaticMarkup(createElement(PixelMark, { state })), new RegExp(`data-state="${state}"`));
  }
  const html = renderToStaticMarkup(createElement(PixelMark, { loading: true, filled: true, assemble: true, size: 48, className: "x" }));
  assert.equal(count(html, "pm-c"), 12, "the loader follows all twelve tiles of the G");
  assert.match(html, /data-loading="true"/);
  assert.match(html, /data-filled="true"/);
  assert.match(html, /data-assemble="true"/);
  assert.match(html, /width="48" height="48"/);
  assert.match(html, /class="pixel-mark x"/);
});

test("PixelMark is named only when given a label", () => {
  const html = renderToStaticMarkup(createElement(PixelMark, { label: "Gludens" }));
  assert.match(html, /role="img"/);
  assert.match(html, /aria-label="Gludens"/);
  assert.doesNotMatch(html, /aria-hidden/);
});
