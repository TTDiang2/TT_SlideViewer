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
import { SaveQueue } from "@/lib/saveQueue";
import { useI18n } from "@/lib/i18n";
import { migrateKey as migrateKeyInMap } from "@/lib/slideKey";
import type { Annotation } from "@/lib/types";

/** Milliseconds to wait after the last edit before the annotation store is written. */
const SAVE_DELAY = 200;

export function useSlides(root: string) {
  const [slides, setSlides] = useState<SlideMeta[]>([]);
  const [skipped, setSkipped] = useState<SkippedSlide[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  const reload = useCallback(async () => {
    const my = ++requestId.current;
    if (!root) {
      setSlides([]);
      setSkipped([]);
      setLoading(false);
      setError(null);
      setLoaded(true);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const r = await listSlides(root);
      if (my !== requestId.current) return;
      setSlides(r.slides);
      setSkipped(r.skipped ?? []);
      // Warming only pre-parses indexes; if it fails the slide is parsed on demand.
      void warmSlides(r.slides.map((x) => x.id)).catch(() => undefined);
    } catch (e) {
      if (my !== requestId.current) return;
      setError(String(e));
      setSlides([]);
      setSkipped([]);
    } finally {
      if (my === requestId.current) {
        setLoading(false);
        setLoaded(true);
      }
    }
  }, [root]);

  useEffect(() => {
    void reload();
    return () => {
      // Ignore responses from a previous root / unmount.
      requestId.current++;
    };
  }, [reload]);

  return { slides, skipped, loading, loaded, error, reload };
}

interface InfoState {
  id: string | null;
  info: SlideInfo | null;
  loading: boolean;
  error: string | null;
}

export function useSlideInfo(id: string | null) {
  const [state, setState] = useState<InfoState>({ id: null, info: null, loading: false, error: null });
  const requestId = useRef(0);

  useEffect(() => {
    const my = ++requestId.current;
    if (!id) {
      setState({ id: null, info: null, loading: false, error: null });
      return;
    }
    // Never expose the previous slide's info while the new one is loading.
    setState({ id, info: null, loading: true, error: null });
    slideInfo(id)
      .then((i) => {
        if (my !== requestId.current) return;
        setState({ id, info: i, loading: false, error: null });
      })
      // A slide that fails to open must say so; pretending it does not exist
      // sends the user looking for a problem with their data folder.
      .catch((e) => {
        if (my !== requestId.current) return;
        setState({ id, info: null, loading: false, error: String(e) });
      });
    return () => {
      if (my === requestId.current) requestId.current++;
    };
  }, [id]);

  const current = state.id === id ? state : null;
  return {
    info: current?.info ?? null,
    loading: id ? (current ? current.loading : true) : false,
    error: current?.error ?? null,
  };
}

interface HistEntry {
  slide: string;
  before: Annotation[];
  after: Annotation[];
}

function mergeAnnotations(current: Annotation[] | undefined, legacy: Annotation[]): Annotation[] {
  if (!current || !current.length) return legacy.slice();
  if (!Array.isArray(legacy) || !legacy.length) return current.slice();
  const seen = new Set(current.map((a) => a.id));
  const out = current.slice();
  for (const a of legacy) {
    if (!a || seen.has(a.id)) continue;
    seen.add(a.id);
    out.push(a);
  }
  return out;
}

export type AnnotationKey = string | null | undefined;

export interface AnnotationStore {
  /** Annotations of the current (primary) slide. */
  list: Annotation[];
  loaded: boolean;
  add: (a: Omit<Annotation, "id">) => Annotation | undefined;
  /** Append a batch (for example an imported GeoJSON) as ONE undo entry. */
  addMany: (items: Omit<Annotation, "id">[]) => void;
  patch: (id: string, p: Partial<Annotation>) => void;
  remove: (id: string) => void;
  removeLast: () => void;
  clear: () => void;
  /** Undo / redo one edit; returns false when there is nothing to undo. */
  undo: () => boolean;
  redo: () => boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** Move data stored under legacy path-based keys onto the stable slide key. */
  migrateKey: (slideKey: string, legacyIds: string[]) => boolean;

  /* Keyed API: operate on any slide key (primary or the dual-pane right side). */
  getList: (key: AnnotationKey) => Annotation[];
  addFor: (key: AnnotationKey, a: Omit<Annotation, "id">) => Annotation | undefined;
  addManyFor: (key: AnnotationKey, items: Omit<Annotation, "id">[]) => void;
  patchFor: (key: AnnotationKey, id: string, p: Partial<Annotation>) => void;
  removeFor: (key: AnnotationKey, id: string) => void;
  removeLastFor: (key: AnnotationKey) => void;
  clearFor: (key: AnnotationKey) => void;
  undoFor: (key: AnnotationKey) => boolean;
  redoFor: (key: AnnotationKey) => boolean;
  canUndoFor: (key: AnnotationKey) => boolean;
  canRedoFor: (key: AnnotationKey) => boolean;
}

/**
 * Every slide's annotations live in one JSON file in the app data dir, keyed by
 * the stable `slide.key` (not the file path).
 *
 * All store changes go through `apply`, which keeps a per-slide undo entry, so
 * Ctrl+Z only affects the slide currently open. Writes are debounced and
 * serialized; a failed write stays pending and is retried.
 */
export function useAnnotations(
  slideKey: string | null,
  hooks: { onError: (message: string) => void; onEdit: () => void },
  _secondaryKey?: string | null,
): AnnotationStore {
  const [all, setAll] = useState<Record<string, Annotation[]>>({});
  const store = useRef<Record<string, Annotation[]>>({});
  const [loaded, setLoaded] = useState(false);
  const loadedRef = useRef(false);
  const past = useRef<Record<string, HistEntry[]>>({});
  const future = useRef<Record<string, HistEntry[]>>({});
  const onError = useRef(hooks.onError);
  onError.current = hooks.onError;
  const onEdit = useRef(hooks.onEdit);
  onEdit.current = hooks.onEdit;
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;

  const queueRef = useRef<SaveQueue<Record<string, Annotation[]>> | null>(null);
  if (!queueRef.current) {
    queueRef.current = new SaveQueue<Record<string, Annotation[]>>(
      async (snap) => {
        await saveAnnotations(JSON.stringify(snap));
      },
      {
        debounceMs: SAVE_DELAY,
        onError: (e) => onError.current(`${tRef.current("toast.annotationsSaveFailed")}${String(e)}`),
      },
    );
  }
  const queue = queueRef.current;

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
        loadedRef.current = true;
        setAll(parsed);
        if (r.recovered_from) {
          onError.current(tRef.current("toast.annotationsCorrupt", { path: r.recovered_from }));
        }
      })
      .catch((e) => onError.current(`${tRef.current("toast.annotationsReadFailed")}${String(e)}`))
      .finally(() => alive && setLoaded(true));
    return () => {
      alive = false;
    };
  }, []);

  const flush = useCallback(() => {
    return queue.flush();
  }, [queue]);

  useEffect(() => {
    const onLeave = () => void flush();
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("beforeunload", onLeave);
      void flush();
    };
  }, [flush]);

  const install = useCallback(
    (next: Record<string, Annotation[]>) => {
      store.current = next;
      setAll(next);
      queue.schedule(next);
    },
    [queue],
  );

  const migrateKey = useCallback(
    (key: string, legacyIds: string[]): boolean => {
      if (!key || !loadedRef.current) return false;
      const next = { ...store.current };
      const res = migrateKeyInMap(next, key, legacyIds, mergeAnnotations);
      if (!res.changed) return false;
      install(next);
      return true;
    },
    [install],
  );

  const applyFor = useCallback(
    (key: AnnotationKey, fn: (cur: Annotation[]) => Annotation[]): Annotation[] | undefined => {
      if (!key) return undefined;
      const cur = store.current;
      const before = cur[key] ?? [];
      const after = fn(before);
      if (after === before) return after;
      install({ ...cur, [key]: after });
      const stack = past.current[key] ?? [];
      past.current[key] = [...stack.slice(-99), { slide: key, before, after }];
      future.current[key] = [];
      onEdit.current();
      return after;
    },
    [install],
  );

  const addFor = useCallback(
    (key: AnnotationKey, a: Omit<Annotation, "id">): Annotation | undefined => {
      if (!key) return undefined;
      const item: Annotation = { ...a, id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}` };
      applyFor(key, (cur) => [...cur, item]);
      return item;
    },
    [applyFor],
  );

  const addManyFor = useCallback(
    (key: AnnotationKey, items: Omit<Annotation, "id">[]) => {
      if (!key || !items.length) return;
      const seed = Date.now();
      const added: Annotation[] = items.map((a, i) => ({
        ...a,
        id: `${seed}-${i}-${Math.random().toString(36).slice(2, 7)}`,
      }));
      applyFor(key, (cur) => [...cur, ...added]);
    },
    [applyFor],
  );

  const patchFor = useCallback(
    (key: AnnotationKey, id: string, p: Partial<Annotation>) => {
      if (!key) return;
      const cur = store.current[key] ?? [];
      if (!cur.some((a) => a.id === id)) return;
      applyFor(key, (arr) => arr.map((a) => (a.id === id ? { ...a, ...p } : a)));
    },
    [applyFor],
  );

  const removeFor = useCallback(
    (key: AnnotationKey, id: string) => {
      if (!key) return;
      const cur = store.current[key] ?? [];
      // Deleting something that is not there must not add an undo entry or write.
      if (!cur.some((a) => a.id === id)) return;
      applyFor(key, (arr) => arr.filter((a) => a.id !== id));
    },
    [applyFor],
  );

  const removeLastFor = useCallback(
    (key: AnnotationKey) => {
      if (!key) return;
      const cur = store.current[key] ?? [];
      if (!cur.length) return;
      applyFor(key, (arr) => arr.slice(0, -1));
    },
    [applyFor],
  );

  const clearFor = useCallback(
    (key: AnnotationKey) => {
      if (!key) return;
      const cur = store.current[key] ?? [];
      if (!cur.length) return;
      applyFor(key, () => []);
    },
    [applyFor],
  );

  const undoFor = useCallback(
    (key: AnnotationKey): boolean => {
      if (!key) return false;
      const stack = past.current[key] ?? [];
      const entry = stack.pop();
      if (!entry) return false;
      past.current[key] = stack;
      future.current[key] = [...(future.current[key] ?? []), entry];
      install({ ...store.current, [key]: entry.before });
      return true;
    },
    [install],
  );

  const redoFor = useCallback(
    (key: AnnotationKey): boolean => {
      if (!key) return false;
      const stack = future.current[key] ?? [];
      const entry = stack.pop();
      if (!entry) return false;
      future.current[key] = stack;
      const p = past.current[key] ?? [];
      past.current[key] = [...p, entry];
      install({ ...store.current, [key]: entry.after });
      return true;
    },
    [install],
  );

  const getList = useCallback((key: AnnotationKey) => (key ? all[key] ?? [] : []), [all]);
  const canUndoFor = useCallback((key: AnnotationKey) => !!key && (past.current[key]?.length ?? 0) > 0, []);
  const canRedoFor = useCallback((key: AnnotationKey) => !!key && (future.current[key]?.length ?? 0) > 0, []);

  const add = useCallback((a: Omit<Annotation, "id">) => addFor(slideKey, a), [addFor, slideKey]);
  const addMany = useCallback(
    (items: Omit<Annotation, "id">[]) => addManyFor(slideKey, items),
    [addManyFor, slideKey],
  );
  const patch = useCallback(
    (id: string, p: Partial<Annotation>) => patchFor(slideKey, id, p),
    [patchFor, slideKey],
  );
  const remove = useCallback((id: string) => removeFor(slideKey, id), [removeFor, slideKey]);
  const removeLast = useCallback(() => removeLastFor(slideKey), [removeLastFor, slideKey]);
  const clear = useCallback(() => clearFor(slideKey), [clearFor, slideKey]);
  const undo = useCallback(() => undoFor(slideKey), [undoFor, slideKey]);
  const redo = useCallback(() => redoFor(slideKey), [redoFor, slideKey]);

  const canUndo = !!slideKey && (past.current[slideKey]?.length ?? 0) > 0;
  const canRedo = !!slideKey && (future.current[slideKey]?.length ?? 0) > 0;

  return {
    list: slideKey ? all[slideKey] ?? [] : [],
    loaded,
    add,
    addMany,
    patch,
    remove,
    removeLast,
    clear,
    undo,
    redo,
    canUndo,
    canRedo,
    migrateKey,
    getList,
    addFor,
    addManyFor,
    patchFor,
    removeFor,
    removeLastFor,
    clearFor,
    undoFor,
    redoFor,
    canUndoFor,
    canRedoFor,
  };
}
