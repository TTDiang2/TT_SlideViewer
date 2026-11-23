import { useCallback, useEffect, useRef, useState } from "react";
import {
  listSlides,
  loadAnnotations,
  saveAnnotations,
  slideInfo,
  warmSlides,
  type SlideInfo,
  type SlideMeta,
} from "@/lib/ipc";
import type { Annotation } from "@/lib/types";

export function useSlides(root: string) {
  const [slides, setSlides] = useState<SlideMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!root) {
      setSlides([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const s = await listSlides(root);
      setSlides(s);
      void warmSlides(s.map((x) => x.id));
    } catch (e) {
      setError(String(e));
      setSlides([]);
    } finally {
      setLoading(false);
    }
  }, [root]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { slides, loading, error, reload };
}

export function useSlideInfo(id: string | null) {
  const [info, setInfo] = useState<SlideInfo | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!id) {
      setInfo(null);
      return;
    }
    let alive = true;
    setLoading(true);
    slideInfo(id)
      .then((i) => alive && setInfo(i))
      .catch(() => alive && setInfo(null))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [id]);
  return { info, loading };
}

/** Annotations for every slide live in one JSON file in the app data dir. */
export function useAnnotations(slideId: string | null) {
  const [all, setAll] = useState<Record<string, Annotation[]>>({});
  const [loaded, setLoaded] = useState(false);
  const timer = useRef<number | null>(null);
  const dirty = useRef(false);

  useEffect(() => {
    loadAnnotations()
      .then((json) => {
        try {
          const parsed = JSON.parse(json || "{}");
          if (parsed && typeof parsed === "object") setAll(parsed);
        } catch {
          /* ignore corrupt store */
        }
      })
      .finally(() => setLoaded(true));
  }, []);

  const persist = useCallback((next: Record<string, Annotation[]>) => {
    dirty.current = true;
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      dirty.current = false;
      void saveAnnotations(JSON.stringify(next));
    }, 300);
  }, []);

  const update = useCallback(
    (fn: (cur: Record<string, Annotation[]>) => Record<string, Annotation[]>) => {
      setAll((cur) => {
        const next = fn(cur);
        persist(next);
        return next;
      });
    },
    [persist],
  );

  const list = slideId ? all[slideId] ?? [] : [];

  /* ------------------------------------------------------------ undo/redo */

  interface HistEntry {
    slide: string;
    before: Annotation[];
    after: Annotation[];
  }
  const past = useRef<HistEntry[]>([]);
  const future = useRef<HistEntry[]>([]);
  const token = useRef(0);
  const pushed = useRef(0);

  /**
   * Every mutation goes through here so the previous state can be restored.
   * The history push happens inside the state updater (the only place that
   * sees the fresh list) but is guarded by a token so React's StrictMode
   * double-invocation cannot record the same edit twice.
   */
  const apply = useCallback(
    (fn: (cur: Annotation[]) => Annotation[]) => {
      if (!slideId) return;
      const my = ++token.current;
      update((cur) => {
        const before = cur[slideId] ?? [];
        const after = fn(before);
        if (pushed.current !== my) {
          pushed.current = my;
          past.current = [...past.current.slice(-99), { slide: slideId, before, after }];
          future.current = [];
        }
        return { ...cur, [slideId]: after };
      });
    },
    [slideId, update],
  );

  const add = useCallback(
    (a: Omit<Annotation, "id">): Annotation | undefined => {
      if (!slideId) return undefined;
      const item: Annotation = {
        ...a,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      };
      apply((cur) => [...cur, item]);
      return item;
    },
    [slideId, apply],
  );

  const patch = useCallback(
    (id: string, p: Partial<Annotation>) => {
      apply((cur) => cur.map((a) => (a.id === id ? { ...a, ...p } : a)));
    },
    [apply],
  );

  const remove = useCallback(
    (id: string) => {
      apply((cur) => cur.filter((a) => a.id !== id));
    },
    [apply],
  );

  const removeLast = useCallback(() => {
    apply((cur) => cur.slice(0, -1));
  }, [apply]);

  const clear = useCallback(() => {
    apply(() => []);
  }, [apply]);

  const undo = useCallback(() => {
    const entry = past.current.pop();
    if (!entry) return;
    future.current = [...future.current, entry];
    update((cur) => ({ ...cur, [entry.slide]: entry.before }));
  }, [update]);

  const redo = useCallback(() => {
    const entry = future.current.pop();
    if (!entry) return;
    past.current = [...past.current, entry];
    update((cur) => ({ ...cur, [entry.slide]: entry.after }));
  }, [update]);

  return {
    list,
    add,
    patch,
    remove,
    removeLast,
    clear,
    undo,
    redo,
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
    loaded,
  };
}
