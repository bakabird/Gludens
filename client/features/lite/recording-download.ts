// Only the packaged console serves /lite-download. Vite would return index.html.
export function recordingDownloadHref(url: string, id: string, protocol: string) {
  if (!url.startsWith("ludens-media:")) return url + "&download=1";
  return protocol === "ludens-app:" ? `/lite-download?id=${encodeURIComponent(id)}` : undefined;
}

export async function downloadLocalRecording(url: string, filename: string) {
  // The dev console is on HTTP. Read the same Electron media resource used for
  // playback, then give the browser a same-origin download without exposing a file path.
  const response = await fetch(url);
  if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0]?.trim() !== "video/mp4") {
    await response.body?.cancel();
    throw new Error("Expected an MP4 recording");
  }
  const length = response.headers.get("content-length");
  const video = await response.blob();
  if (!video.size || (length !== null && video.size !== Number(length)) ||
      await video.slice(4, 8).text() !== "ftyp") {
    throw new Error("Invalid or incomplete MP4 recording");
  }
  const link = document.createElement("a");
  const objectUrl = URL.createObjectURL(video);
  try {
    link.href = objectUrl;
    link.download = filename;
    link.click();
  } finally {
    // Let Chromium consume the URL before releasing the backing store.
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}
