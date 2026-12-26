import type { BrowserHostPointerEvent } from "@ludens/protocol/viewport";

const RIPPLE_MS = 520;
export const MOVE_MS = 150;
type Point = { x: number; y: number; at: number };
type Sample = Point & { hidden: boolean; held: boolean; action: BrowserHostPointerEvent["action"] };

// Rasterize once with subpixel coverage. The tip, not the center, is the hotspot.
function arrowSprite() {
  const outer = [[0,0],[0,24],[6,18],[11,28],[17,25],[12,16],[21,16]];
  const inner = [[2,4],[2,19],[6.6,14.5],[12,25.5],[14.4,24.3],[9,14],[15.2,14]];
  function inside(polygon: number[][], x: number, y: number) {
    let hit = false;
    for (let i = 0; i < polygon.length; i++) {
      const [a,b] = polygon[i];
      const [c,d] = polygon[(i+1) % polygon.length];
      if ((b > y) !== (d > y) && x < a + (c-a)*(y-b)/(d-b)) hit = !hit;
    }
    return hit;
  }
  const pixels = [];
  for (let y = 0; y < 28; y++) for (let x = 0; x < 21; x++) {
    let coverage = 0, fill = 0;
    for (let j = 0.125; j < 1; j += 0.25) for (let i = 0.125; i < 1; i += 0.25) {
      if (!inside(outer, x+i, y+j)) continue;
      coverage++;
      if (inside(inner, x+i, y+j)) fill++;
    }
    if (coverage) pixels.push({x, y, alpha: coverage/16, fill: fill/coverage});
  }
  return pixels;
}
const arrow = arrowSprite();

/** A transparent recording-only layer. Reading the layer never sends input to the game. */
export class LitePointer {
  private readonly pixels: Buffer;
  private readonly queue: Sample[] = [];
  private current?: Sample;
  private clicks: Point[] = [];

  constructor(private width: number, private height: number) {
    this.pixels = Buffer.alloc(width * height * 4);
  }

  push(event: BrowserHostPointerEvent, at: number) {
    if (!(event.width > 0 && event.height > 0 && Number.isFinite(event.x) && Number.isFinite(event.y))) return;
    const scale = Math.min(this.width / event.width, this.height / event.height);
    const x = Math.round((this.width - event.width * scale)/2 + scale * event.x);
    const y = Math.round((this.height - event.height * scale)/2 + scale * event.y);
    if (this.queue.length >= 1024) this.queue.shift();
    this.queue.push({ x, y, at, hidden: event.hidden, held: !!event.buttons, action: event.action });
  }

  private put(x: number, y: number, r: number, g: number, b: number, opacity: number) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const index = 4 * (x + this.width*y);
    this.pixels[index] = r;
    this.pixels[index+1] = g;
    this.pixels[index+2] = b;
    this.pixels[index+3] = Math.round(opacity * 255);
  }

  private ring(point: Point, radius: number, opacity: number) {
    const bound = Math.ceil(radius + 3);
    for (let dy = -bound; dy <= bound; dy++) for (let dx = -bound; dx <= bound; dx++) {
      const d = Math.hypot(dx, dy) - radius;
      const x = point.x + dx, y = point.y + dy;
      if (d < -2) this.put(x, y, 255, 102, 40, opacity * .17);
      else if (d < -1) this.put(x, y, 255, 252, 238, opacity);
      else if (d < 2) this.put(x, y, 255, 91, 25, opacity);
      else if (d < 3) this.put(x, y, 59, 22, 14, opacity * .55);
    }
  }

  // The buffer is reused after FFmpeg has consumed the previous frame.
  render(at: number, locked: boolean): Buffer {
    this.pixels.fill(0);
    while (this.queue.length && this.queue[0].at <= at) {
      this.current = this.queue.shift()!;
      if (this.current.action === "down" && !locked) this.clicks.push(this.current);
    }
    const p = this.current;
    if (locked || !p) {
      this.clicks = [];
      return this.pixels;
    }
    this.clicks = this.clicks.filter(click => at - click.at < RIPPLE_MS);
    for (const click of this.clicks) {
      const t = (at-click.at) / RIPPLE_MS;
      this.ring(click, 9 + 24 * (1 - (1-t)**2), 1 - t*t);
    }
    if (p.hidden) return this.pixels;

    // Absolute clicks often arrive without any preceding move events. Ease into
    // the next target, ending exactly on the press frame. Do not anticipate drags.
    let { x, y } = p;
    const next = this.queue[0];
    if (next && !p.held && !next.hidden && next.action !== "visibility" && next.at-at < MOVE_MS) {
      const t = 1 - (next.at-at) / Math.min(MOVE_MS, next.at-p.at);
      const ease = t*t*(3-2*t);
      x += Math.round((next.x-x)*ease);
      y += Math.round((next.y-y)*ease);
    }
    if (p.held) this.ring(p, 10, 0.94);
    for (const part of arrow) {
      const shade = 23 + 232 * part.fill;
      this.put(x + part.x, y + part.y, shade, shade, shade, part.alpha);
    }
    return this.pixels;
  }
}
