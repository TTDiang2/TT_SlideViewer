import { afterEach, describe, expect, it, vi } from "vitest";
import { SaveQueue } from "./saveQueue";

function deferred() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("SaveQueue", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces and writes only the latest value", async () => {
    vi.useFakeTimers();
    const saver = vi.fn(async () => undefined);
    const q = new SaveQueue<number>(saver, { debounceMs: 50 });
    q.schedule(1);
    q.schedule(2);
    q.schedule(3);
    await vi.advanceTimersByTimeAsync(49);
    expect(saver).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(saver).toHaveBeenCalledTimes(1);
    expect(saver).toHaveBeenCalledWith(3);
    expect(q.saved).toBe(3);
  });

  it("serializes writes and coalesces changes made while a write is in flight", async () => {
    const gates: Array<ReturnType<typeof deferred>> = [];
    const calls: number[] = [];
    const saver = vi.fn((v: number) => {
      calls.push(v);
      const d = deferred();
      gates.push(d);
      return d.promise;
    });
    const q = new SaveQueue<number>(saver);
    q.schedule(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual([1]);

    q.schedule(2);
    q.schedule(3);
    await Promise.resolve();
    await Promise.resolve();
    // second write must not start before the first one finishes
    expect(calls).toEqual([1]);

    gates[0].resolve();
    while (calls.length < 2) await Promise.resolve();
    expect(calls).toEqual([1, 3]);
    gates[1].resolve();
    await q.flush();
    expect(q.saved).toBe(3);
    expect(q.isPending()).toBe(false);
  });

  it("flush cancels the debounce and writes immediately", async () => {
    vi.useFakeTimers();
    const saver = vi.fn(async () => undefined);
    const q = new SaveQueue<string>(saver, { debounceMs: 500 });
    q.schedule("a");
    await q.flush();
    expect(saver).toHaveBeenCalledWith("a");
    await vi.advanceTimersByTimeAsync(1000);
    expect(saver).toHaveBeenCalledTimes(1);
  });

  it("keeps the failed value pending, reports the error, and retries on flush", async () => {
    const errors: unknown[] = [];
    const saver = vi
      .fn<(v: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined);
    const q = new SaveQueue<string>(saver, { onError: (e) => errors.push(e) });
    q.schedule("x");
    await q.flush();
    expect(saver).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
    expect(q.isPending()).toBe(true);
    expect(q.saved).toBe(0);

    await q.flush();
    expect(saver).toHaveBeenCalledTimes(2);
    expect(saver).toHaveBeenLastCalledWith("x");
    expect(q.isPending()).toBe(false);
    expect(q.saved).toBe(1);
  });

  it("does not resurrect an old failed value when a newer value was scheduled", async () => {
    const errors: unknown[] = [];
    const gates: Array<ReturnType<typeof deferred>> = [];
    const calls: string[] = [];
    const saver = vi.fn((v: string) => {
      calls.push(v);
      const d = deferred();
      gates.push(d);
      return d.promise;
    });
    const q = new SaveQueue<string>(saver, { onError: (e) => errors.push(e) });
    q.schedule("old");
    await Promise.resolve();
    await Promise.resolve();
    q.schedule("new");
    gates[0].reject(new Error("fail"));
    while (calls.length < 2) await Promise.resolve();
    expect(errors).toHaveLength(1);
    expect(calls).toEqual(["old", "new"]);
    gates[1].resolve();
    await q.flush();
    expect(q.isPending()).toBe(false);
  });
});
