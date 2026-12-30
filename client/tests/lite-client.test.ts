import test from "node:test";
import assert from "node:assert/strict";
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
