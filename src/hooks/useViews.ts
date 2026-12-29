import { useCallback, useEffect, useRef, useState } from "react";
import { loadViews, saveViews } from "@/lib/ipc";
import { SaveQueue } from "@/lib/saveQueue";
import { migrateKey as migrateKeyInMap } from "@/lib/slideKey";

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
 * Remembers the last viewed position of each slide (`views.json`), keyed by the
 * stable `slide.key`.
 *
 * This is a cache: it is never shown to the user and losing it costs nothing,
 * so failures are ignored on purpose (unlike annotations and settings).
 */
export function useViews() {
  const map = useRef<Record<string, ViewMem>>({});
  const [ready, setReady] = useState(false);
  const readyRef = useRef(false);

  const queueRef = useRef<SaveQueue<Record<string, ViewMem>> | null>(null);
  if (!queueRef.current) {
    queueRef.current = new SaveQueue<Record<string, ViewMem>>(
      async (snap) => {
        await saveViews(JSON.stringify(snap));
      },
      { debounceMs: SAVE_DELAY },
    );
  }
  const queue = queueRef.current;

  const saveSnapshot = useCallback(() => {
    const m = map.current;
    const ids = Object.keys(m);
    if (ids.length > MAX_ENTRIES) {
      ids.sort((a, b) => m[a].t - m[b].t);
      for (const k of ids.slice(0, ids.length - MAX_ENTRIES)) delete m[k];
    }
    queue.schedule({ ...m });
  }, [queue]);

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
      .finally(() => {
        if (!alive) return;
        readyRef.current = true;
        setReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const onLeave = () => void queue.flush();
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("beforeunload", onLeave);
      void queue.flush();
    };
  }, [queue]);

  const get = useCallback((id: string | null | undefined) => (id ? map.current[id] : undefined), []);

  const remember = useCallback(
    (id: string | null | undefined, v: Omit<ViewMem, "t">) => {
      // Before the store is loaded there is nothing trustworthy to write back.
      if (!id || !ready || !readyRef.current || !(v.scale > 0)) return;
      map.current[id] = { ...v, t: Date.now() };
      saveSnapshot();
    },
    [ready, saveSnapshot],
  );

  const migrateKey = useCallback(
    (slideKey: string, legacyIds: string[]): boolean => {
      if (!slideKey || !readyRef.current) return false;
      const res = migrateKeyInMap(map.current, slideKey, legacyIds, (current, legacy) => {
        if (!current) return legacy;
        return legacy.t > current.t ? legacy : current;
      });
      if (res.changed) saveSnapshot();
      return res.changed;
    },
    [saveSnapshot],
  );

  return { get, remember, ready, migrateKey };
}
