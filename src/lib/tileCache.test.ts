import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TileCache } from "./tileCache";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function stubBitmap(width = 256, height = 256) {
  return {
    width,
    height,
    close: vi.fn(),
  } as unknown as ImageBitmap & { close: ReturnType<typeof vi.fn> };
}

const DATA = new Uint8Array([1, 2, 3, 4]);

describe("TileCache", () => {
  let decodes: Deferred<ImageBitmap>[];
  let createImageBitmap: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    decodes = [];
    createImageBitmap = vi.fn(() => {
      const d = deferred<ImageBitmap>();
      decodes.push(d);
      return d.promise;
    });
    vi.stubGlobal("createImageBitmap", createImageBitmap);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("closes the losing bitmap when two puts of the same key decode concurrently", async () => {
    const cache = new TileCache();
    const first = cache.put("k", DATA);
    const second = cache.put("k", DATA);
    expect(decodes).toHaveLength(2);

    const b1 = stubBitmap();
    const b2 = stubBitmap();
    decodes[0].resolve(b1);
    await first;
    decodes[1].resolve(b2);
    await second;

    expect(cache.get("k")).toBe(b1);
    expect(b1.close).not.toHaveBeenCalled();
    expect(b2.close).toHaveBeenCalledTimes(1);
    expect(cache.stats().count).toBe(1);
    expect(cache.stats().bytes).toBe(256 * 256 * 4 + DATA.byteLength);
  });

  it("closes a pending decode and leaves the cache empty when clear() races it", async () => {
    const cache = new TileCache();
    const pending = cache.put("k", DATA);
    cache.clear();

    const bmp = stubBitmap(128, 128);
    decodes[0].resolve(bmp);
    await pending;

    expect(bmp.close).toHaveBeenCalledTimes(1);
    expect(cache.peek("k")).toBeUndefined();
    expect(cache.stats()).toMatchObject({ bytes: 0, count: 0 });
  });

  it("allows a fresh put after clear() even while an older decode is still pending", async () => {
    const cache = new TileCache();
    const stale = cache.put("k", DATA);
    cache.clear();
    const fresh = cache.put("k", DATA);
    expect(decodes).toHaveLength(2);

    const oldBmp = stubBitmap();
    const newBmp = stubBitmap();
    decodes[0].resolve(oldBmp);
    await stale;
    decodes[1].resolve(newBmp);
    await fresh;

    expect(oldBmp.close).toHaveBeenCalledTimes(1);
    expect(newBmp.close).not.toHaveBeenCalled();
    expect(cache.get("k")).toBe(newBmp);
    expect(cache.stats().count).toBe(1);
  });

  it("ignores decode failures", async () => {
    const cache = new TileCache();
    const pending = cache.put("k", DATA);
    decodes[0].reject(new Error("bad jpeg"));
    await expect(pending).resolves.toBeUndefined();
    expect(cache.stats()).toMatchObject({ bytes: 0, count: 0 });
  });
});
