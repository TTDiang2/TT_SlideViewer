export interface SaveQueueOptions {
  /** Wait this long after the last `schedule` before writing. 0 writes immediately. */
  debounceMs?: number;
  onError?: (error: unknown) => void;
}

/**
 * Serializes writes so two saves can never overlap or land out of order.
 *
 * `schedule` coalesces rapid edits to the latest value (debounced when
 * `debounceMs > 0`). `flush()` cancels a pending debounce and drains the
 * current value immediately. If a write fails, the value stays pending for the
 * next schedule/flush and the error is reported through `onError`.
 */
export class SaveQueue<T> {
  private pending: T | undefined;
  private hasPending = false;
  private revision = 0;
  private savedRevision = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private readonly debounceMs: number;
  private readonly onError?: (error: unknown) => void;

  constructor(private readonly saver: (value: T) => Promise<unknown>, options: SaveQueueOptions = {}) {
    this.debounceMs = options.debounceMs ?? 0;
    this.onError = options.onError;
  }

  /** Queue `value` as the latest state to save. Returns its monotonic revision. */
  schedule(value: T): number {
    this.pending = value;
    this.hasPending = true;
    this.revision++;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.debounceMs > 0) {
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.pump();
      }, this.debounceMs);
    } else {
      void this.pump();
    }
    return this.revision;
  }

  /** Immediately write any pending value and wait for queued writes to settle. */
  flush(): Promise<void> {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.hasPending && !this.running) return Promise.resolve();
    return this.pump();
  }

  /** True while a value has not been successfully written yet. */
  isPending() {
    return this.hasPending;
  }

  /** Last revision that was written successfully. */
  get saved() {
    return this.savedRevision;
  }

  private pump(): Promise<void> {
    if (this.running) return this.running;
    // Start on a microtask so `running` is assigned before the body can finish.
    const run = Promise.resolve().then(async () => {
      try {
        while (this.hasPending) {
          const value = this.pending as T;
          const rev = this.revision;
          this.hasPending = false;
          this.pending = undefined;
          try {
            await this.saver(value);
            if (rev > this.savedRevision) this.savedRevision = rev;
          } catch (err) {
            // A newer value may have been scheduled while the write was in
            // flight; that one will be attempted instead of resurrecting this.
            const hasNewer = this.hasPending;
            if (!hasNewer && rev === this.revision) {
              this.pending = value;
              this.hasPending = true;
            }
            this.onError?.(err);
            if (!hasNewer) break;
          }
        }
      } finally {
        this.running = null;
      }
    });
    this.running = run;
    return run;
  }
}
