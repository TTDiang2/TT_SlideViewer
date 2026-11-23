/**
 * LRU bitmap cache shared by both viewer panes.
 *
 * Tiles are decoded once into `ImageBitmap`s (cheap to draw, GPU resident) and
 * evicted least-recently-used when the byte budget is exceeded. `close()` is
 * always called on eviction so the GPU memory is actually released.
 */
export interface CacheEntry {
  bmp: ImageBitmap;
  bytes: number;
}

/**
 * Add a constant to every channel. WebView2 decodes tiles as premultiplied
 * RGBA; alpha is always 255 here, so a plain per-channel add is exact.
 */
async function shift(bmp: ImageBitmap, delta: number): Promise<ImageBitmap> {
  const { width: w, height: h } = bmp;
  const canvas: OffscreenCanvas | HTMLCanvasElement =
    typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (!ctx) return bmp;
  ctx.drawImage(bmp, 0, 0);
  try {
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    const add = delta * 1;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = d[i] + add < 0 ? 0 : d[i] + add > 255 ? 255 : d[i] + add;
      d[i + 1] = d[i + 1] + add < 0 ? 0 : d[i + 1] + add > 255 ? 255 : d[i + 1] + add;
      d[i + 2] = d[i + 2] + add < 0 ? 0 : d[i + 2] + add > 255 ? 255 : d[i + 2] + add;
    }
    ctx.putImageData(img, 0, 0);
  } catch {
    return bmp;
  }
  const out = await createImageBitmap(canvas as CanvasImageSource);
  bmp.close();
  return out;
}

export class TileCache {
  private map = new Map<string, CacheEntry>();
  private bytes = 0;
  budget: number;
  hits = 0;
  misses = 0;

  constructor(budgetBytes = 400 * 1024 * 1024) {
    this.budget = budgetBytes;
  }

  static key(slide: string, level: number, x: number, y: number) {
    return `${slide}|${level}|${x}|${y}`;
  }

  get(key: string): ImageBitmap | undefined {
    const e = this.map.get(key);
    if (!e) {
      this.misses++;
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, e);
    this.hits++;
    return e.bmp;
  }

  peek(key: string): ImageBitmap | undefined {
    return this.map.get(key)?.bmp;
  }

  /**
   * Decode a JPEG tile. `delta` (grey levels) is the tile's exposure offset:
   * it is baked into the bitmap once here rather than applied per frame, so
   * drawing stays a single drawImage.
   */
  async put(key: string, data: Uint8Array, delta = 0) {
    if (this.map.has(key)) return;
    let bmp: ImageBitmap;
    try {
      const blob = new Blob([data as unknown as BlobPart], { type: "image/jpeg" });
      bmp = await createImageBitmap(blob);
      if (Math.abs(delta) >= 0.2) bmp = await shift(bmp, delta);
    } catch {
      return;
    }
    const bytes = bmp.width * bmp.height * 4 + (data.byteLength || 0);
    this.map.set(key, { bmp, bytes });
    this.bytes += bytes;
    this.evict();
  }

  private evict() {
    while (this.bytes > this.budget && this.map.size > 8) {
      const oldest = this.map.keys().next().value as string | undefined;
      if (!oldest) break;
      const e = this.map.get(oldest)!;
      this.map.delete(oldest);
      this.bytes -= e.bytes;
      e.bmp.close();
    }
  }

  setBudget(bytes: number) {
    this.budget = Math.max(64 * 1024 * 1024, bytes);
    this.evict();
  }

  clear() {
    for (const e of this.map.values()) e.bmp.close();
    this.map.clear();
    this.bytes = 0;
  }

  stats() {
    const total = this.hits + this.misses;
    return {
      bytes: this.bytes,
      count: this.map.size,
      rate: total === 0 ? 0 : this.hits / total,
      hits: this.hits,
      misses: this.misses,
    };
  }

  resetStats() {
    this.hits = 0;
    this.misses = 0;
  }
}

export const tileCache = new TileCache();
