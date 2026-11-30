/** One message of the toast at the bottom of the window. */
export interface ToastState {
  title: string;
  desc?: string;
  variant?: "default" | "success" | "error" | "info";
  /** milliseconds; storage problems stay longer because they matter */
  duration?: number;
}

export interface ToastQueue {
  /** The toast on screen; null when there is none. */
  current(): ToastState | null;
  /** Show a toast, or make it wait behind an error that is still being read. */
  push(t: ToastState): void;
  /** The toast on screen is done: step to the next one, or close. */
  dismiss(): void;
}

/** Errors are read one after another; beyond this number they are dropped. */
const MAX_WAITING_ERRORS = 6;

/**
 * One toast on screen at a time. An error stays until it has been read: later
 * errors wait in line, and routine news only shows afterwards (just the
 * latest of it). A routine "40 seams corrected" must never push a "your
 * annotations file was damaged" out of sight after a second.
 */
export function createToastQueue(show: (t: ToastState | null) => void): ToastQueue {
  let cur: ToastState | null = null;
  const waiting: ToastState[] = [];
  let routine: ToastState | null = null;
  return {
    current: () => cur,
    push(t) {
      if (cur?.variant === "error") {
        if (t.variant === "error") {
          if (waiting.length < MAX_WAITING_ERRORS) waiting.push(t);
        } else {
          routine = t;
        }
        return;
      }
      cur = t;
      show(t);
    },
    dismiss() {
      if (!cur) return;
      const next = waiting.shift();
      if (next) {
        cur = next;
        show(next);
        return;
      }
      // the errors have been read; now the routine news that waited behind them
      const r = routine;
      routine = null;
      if (r) {
        cur = r;
        show(r);
        return;
      }
      cur = null;
      show(null);
    },
  };
}
