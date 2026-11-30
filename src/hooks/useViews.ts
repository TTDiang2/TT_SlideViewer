import { useCallback, useEffect, useRef, useState } from "react";
import { loadViews, saveViews } from "@/lib/ipc";

/** Where a slide was last looked at: viewport centre in layer-0 pixels, and scale. */
export interface ViewMem {
  cx: number;
  cy: number;
  scale: number;
  /** last used, unix ms; the oldest entries are dropped first */
  t: number;
}

const MAX_ENTRIES = 400;
const SAVE_DELAY = 800;

/**
 * Remembers the last viewed position of each slide (`views.json`).
 *
 * This is a cache: it is never shown to the user and losing it costs nothing,
 * so failures are ignored on purpose (unlike annotations and settings).
 */
export function useViews() {
  const map = useRef<Record<string, ViewMem>>({});
  const [ready, setReady] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    loadViews()
      .then((r) => {
        if (!alive) return;
        try {
          const v = JSON.parse(r.json || "{}");
          if (v && typeof v === "object" && !Array.isArray(v)) map.current = v as Record<string, ViewMem>;
        } catch {
          /* cache */
        }
      })
      .catch(() => undefined)
      .finally(() => alive && setReady(true));
    return () => {
      alive = false;
    };
  }, []);

  const get = useCallback((id: string | null | undefined) => (id ? map.current[id] : undefined), []);

  const remember = useCallback(
    (id: string | null | undefined, v: Omit<ViewMem, "t">) => {
      // Before the store is loaded there is nothing trustworthy to write back.
      if (!id || !ready || !(v.scale > 0)) return;
      const m = map.current;
      m[id] = { ...v, t: Date.now() };
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        const ids = Object.keys(m);
        if (ids.length > MAX_ENTRIES) {
          ids.sort((a, b) => m[a].t - m[b].t);
          for (const k of ids.slice(0, ids.length - MAX_ENTRIES)) delete m[k];
        }
        void saveViews(JSON.stringify(m)).catch(() => undefined);
      }, SAVE_DELAY);
    },
    [ready],
  );

  return { get, remember };
}
