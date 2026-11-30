import { useCallback, useEffect, useRef, useState } from "react";
import {
  listSlides,
  loadAnnotations,
  saveAnnotations,
  slideInfo,
  warmSlides,
  type SlideInfo,
  type SlideMeta,
  type SkippedSlide,
} from "@/lib/ipc";
import type { Annotation } from "@/lib/types";

/** Milliseconds to wait after the last edit before the annotation store is written. */
const SAVE_DELAY = 200;

export function useSlides(root: string) {
  const [slides, setSlides] = useState<SlideMeta[]>([]);
  const [skipped, setSkipped] = useState<SkippedSlide[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!root) {
      setSlides([]);
      setSkipped([]);
      setLoaded(true);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const r = await listSlides(root);
      setSlides(r.slides);
      setSkipped(r.skipped ?? []);
      // Warming only pre-parses indexes; if it fails the slide is parsed on demand.
      void warmSlides(r.slides.map((x) => x.id)).catch(() => undefined);
    } catch (e) {
      setError(String(e));
      setSlides([]);
      setSkipped([]);
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, [root]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { slides, skipped, loading, loaded, error, reload };
}

export function useSlideInfo(id: string | null) {
  const [info, setInfo] = useState<SlideInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) {
      setInfo(null);
      setError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    slideInfo(id)
      .then((i) => {
        if (!alive) return;
        setInfo(i);
        setError(null);
      })
      // A slide that fails to open must say so; pretending it does not exist
      // sends the user looking for a problem with their data folder.
      .catch((e) => {
        if (!alive) return;
        setInfo(null);
        setError(String(e));
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [id]);

  return { info, loading, error };
}

interface HistEntry {
  slide: string;
  before: Annotation[];
  after: Annotation[];
}

export interface AnnotationStore {
  /** Annotations of the current slide. */
  list: Annotation[];
  loaded: boolean;
  add: (a: Omit<Annotation, "id">) => Annotation | undefined;
  patch: (id: string, p: Partial<Annotation>) => void;
  remove: (id: string) => void;
  removeLast: () => void;
  clear: () => void;
  /** Undo / redo one edit; returns false when there is nothing to undo. */
  undo: () => boolean;
  redo: () => boolean;
  canUndo: boolean;
  canRedo: boolean;
}

/**
 * Every slide's annotations live in one JSON file in the app data dir.
 *
 * All store changes go through `apply`, which keeps an undo entry, so Ctrl+Z
 * can restore the previous state. Writes are debounced and every failure is
 * reported through `onError`; a failed write is retried with the next one.
 */
export function useAnnotations(
  slideId: string | null,
  hooks: { onError: (message: string) => void; onEdit: () => void },
): AnnotationStore {
  const [all, setAll] = useState<Record<string, Annotation[]>>({});
  const store = useRef<Record<string, Annotation[]>>({});
  const [loaded, setLoaded] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const past = useRef<HistEntry[]>([]);
  const future = useRef<HistEntry[]>([]);
  const timer = useRef<number | null>(null);
  /** The store as last changed, i.e. what still has to reach disk. */
  const unsaved = useRef<Record<string, Annotation[]> | null>(null);
  const onError = useRef(hooks.onError);
  onError.current = hooks.onError;
  const onEdit = useRef(hooks.onEdit);
  onEdit.current = hooks.onEdit;

  useEffect(() => {
    let alive = true;
    loadAnnotations()
      .then((r) => {
        if (!alive) return;
        let parsed: Record<string, Annotation[]> = {};
        try {
          const v = JSON.parse(r.json || "{}");
          if (v && typeof v === "object" && !Array.isArray(v)) parsed = v as Record<string, Annotation[]>;
        } catch {
          /* the backend already quarantined an unreadable file */
        }
        store.current = parsed;
        setAll(parsed);
        if (r.recovered_from) {
          onError.current(`标注文件损坏，已另存为：${r.recovered_from}。本次从空标注开始，旧文件没有被覆盖。`);
        }
      })
      .catch((e) => onError.current(`标注读取失败：${String(e)}`))
      .finally(() => alive && setLoaded(true));
    return () => {
      alive = false;
    };
  }, []);

  const flush = useCallback(() => {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const snap = unsaved.current;
    if (!snap) return;
    unsaved.current = null;
    void saveAnnotations(JSON.stringify(snap)).catch((e) => {
      // Keep it pending: the next edit (or the next flush) tries again.
      if (!unsaved.current) unsaved.current = snap;
      onError.current(`标注保存失败：${String(e)}`);
    });
  }, []);

  useEffect(() => {
    const onLeave = () => flush();
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("beforeunload", onLeave);
      flush();
    };
  }, [flush]);

  const install = useCallback(
    (next: Record<string, Annotation[]>) => {
      store.current = next;
      setAll(next);
      unsaved.current = next;
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(flush, SAVE_DELAY);
    },
    [flush],
  );

  const syncFlags = useCallback(() => {
    setCanUndo(past.current.length > 0);
    setCanRedo(future.current.length > 0);
  }, []);

  const apply = useCallback(
    (fn: (cur: Annotation[]) => Annotation[]) => {
      if (!slideId) return undefined;
      const cur = store.current;
      const before = cur[slideId] ?? [];
      const after = fn(before);
      install({ ...cur, [slideId]: after });
      past.current = [...past.current.slice(-99), { slide: slideId, before, after }];
      future.current = [];
      syncFlags();
      onEdit.current();
      return after;
    },
    [install, slideId, syncFlags],
  );

  const add = useCallback(
    (a: Omit<Annotation, "id">): Annotation | undefined => {
      if (!slideId) return undefined;
      const item: Annotation = { ...a, id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}` };
      apply((cur) => [...cur, item]);
      return item;
    },
    [apply, slideId],
  );

  const patch = useCallback(
    (id: string, p: Partial<Annotation>) => {
      apply((cur) => cur.map((a) => (a.id === id ? { ...a, ...p } : a)));
    },
    [apply],
  );

  const remove = useCallback((id: string) => apply((cur) => cur.filter((a) => a.id !== id)), [apply]);
  const removeLast = useCallback(() => apply((cur) => cur.slice(0, -1)), [apply]);
  const clear = useCallback(() => apply(() => []), [apply]);

  const undo = useCallback((): boolean => {
    const entry = past.current.pop();
    if (!entry) return false;
    future.current = [...future.current, entry];
    install({ ...store.current, [entry.slide]: entry.before });
    syncFlags();
    return true;
  }, [install, syncFlags]);

  const redo = useCallback((): boolean => {
    const entry = future.current.pop();
    if (!entry) return false;
    past.current = [...past.current, entry];
    install({ ...store.current, [entry.slide]: entry.after });
    syncFlags();
    return true;
  }, [install, syncFlags]);

  return { list: slideId ? all[slideId] ?? [] : [], loaded, add, patch, remove, removeLast, clear, undo, redo, canUndo, canRedo };
}
