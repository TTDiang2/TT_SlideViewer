import { useCallback, useEffect, useRef, useState } from "react";
import { saveSeamConfig, seamConfig, seamDetect, type SeamConfigDto, type SeamTableDto } from "@/lib/ipc";
import { TABLE_VERSION, type SeamTable } from "@/lib/seam";
import type { ToastState } from "@/lib/toastQueue";

export type { ToastState };

const EMPTY: SeamConfigDto = { mode: "auto", tables: {} };
const HISTORY_LIMIT = 50;

/**
 * One undoable change: the slides whose tables it touched, and the global
 * switch, with the value before and after. Undo re-applies only these parts,
 * so a table that the background analysis added meanwhile is kept.
 */
export interface Step {
  mode?: { before: string; after: string };
  tables: Record<string, { before: SeamTableDto | undefined; after: SeamTableDto | undefined }>;
}

/** What changed between two configurations: null when nothing did. */
export function diffStep(prev: SeamConfigDto, next: SeamConfigDto): Step | null {
  const step: Step = { tables: {} };
  if (prev.mode !== next.mode) step.mode = { before: prev.mode, after: next.mode };
  const ids = new Set([...Object.keys(prev.tables ?? {}), ...Object.keys(next.tables ?? {})]);
  for (const id of ids) {
    const a = prev.tables?.[id];
    const b = next.tables?.[id];
    if (a !== b) step.tables[id] = { before: a, after: b };
  }
  return step.mode || Object.keys(step.tables).length > 0 ? step : null;
}

/** Re-apply one side of a step on top of the current configuration.
 *  Slides the step did not touch are left exactly as they are. */
export function applyStep(cur: SeamConfigDto, step: Step, side: "before" | "after"): SeamConfigDto {
  const tables = { ...(cur.tables ?? {}) };
  for (const [id, t] of Object.entries(step.tables)) {
    const v = t[side];
    if (v) tables[id] = v;
    else delete tables[id];
  }
  return step.mode ? { ...cur, tables, mode: step.mode[side] } : { ...cur, tables };
}

export const tableOf = (cfg: SeamConfigDto, id: string | null | undefined): SeamTable | null =>
  !id || cfg.mode !== "auto" ? null : (cfg.tables?.[id] ?? null);

const hitsOf = (t: { rows0?: Record<string, number>; cols0?: Record<string, number> }) =>
  Object.keys(t.rows0 ?? {}).length + Object.keys(t.cols0 ?? {}).length;

/**
 * Stitch (seam) correction state: the global switch plus one table per slide.
 *
 * Every user-driven change goes through `commit`, which records an undo step
 * and writes the configuration through to disk. Writes are never performed
 * inside state updaters and never fail silently.
 */
export function useSeams(notify: (t: ToastState) => void, onEdit: () => void) {
  const [cfg, setCfg] = useState<SeamConfigDto>(EMPTY);
  const cfgRef = useRef<SeamConfigDto>(EMPTY);
  const [ready, setReady] = useState(false);
  const readyRef = useRef(false);
  const past = useRef<Step[]>([]);
  const future = useRef<Step[]>([]);
  const [, setVersion] = useState(0);
  /** slides measured in this session, so they are not measured again */
  const analysed = useRef(new Set<string>());
  const inFlight = useRef(new Set<string>());
  const [analyzing, setAnalyzing] = useState<string | null>(null);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const onEditRef = useRef(onEdit);
  onEditRef.current = onEdit;

  const install = useCallback((next: SeamConfigDto) => {
    cfgRef.current = next;
    setCfg(next);
  }, []);

  const persist = useCallback((next: SeamConfigDto) => {
    void saveSeamConfig(next).catch((e) =>
      notifyRef.current({ title: "接缝配置保存失败", desc: String(e), variant: "error", duration: 8000 }),
    );
  }, []);

  useEffect(() => {
    let alive = true;
    void seamConfig()
      .then((r) => {
        if (!alive) return;
        // Before v2 the switch defaulted to "off" and nobody chose it, so an
        // old "off" must not keep the automatic correction disabled.
        const legacy = (r.config.cfg_v ?? 0) < 2;
        const next: SeamConfigDto = {
          mode: legacy ? "auto" : r.config.mode || "auto",
          tables: r.config.tables || {},
          cfg_v: 2,
        };
        install(next);
        if (legacy) persist(next);
        if (r.recovered_from) {
          notifyRef.current({
            title: "接缝配置文件损坏",
            desc: `已从空配置启动，原文件另存为：${r.recovered_from}。各切片会在打开时重新分析。`,
            variant: "error",
            duration: 10000,
          });
        }
      })
      .catch((e) => {
        if (alive) notifyRef.current({ title: "接缝配置读取失败", desc: String(e), variant: "error", duration: 8000 });
      })
      .finally(() => {
        if (!alive) return;
        readyRef.current = true;
        setReady(true);
      });
    return () => {
      alive = false;
    };
  }, [install, persist]);

  /** Apply a change the user made: undoable, and written to disk. */
  const commit = useCallback(
    (fn: (prev: SeamConfigDto) => SeamConfigDto): boolean => {
      const prev = cfgRef.current;
      const next = fn(prev);
      const step = diffStep(prev, next);
      if (!step) return false;
      past.current = [...past.current.slice(-(HISTORY_LIMIT - 1)), step];
      future.current = [];
      setVersion((v) => v + 1);
      onEditRef.current();
      install(next);
      persist(next);
      return true;
    },
    [install, persist],
  );

  /** Apply a change made by the app itself (background analysis): no undo step. */
  const applyQuiet = useCallback(
    (fn: (prev: SeamConfigDto) => SeamConfigDto) => {
      const prev = cfgRef.current;
      const next = fn(prev);
      if (next === prev) return;
      install(next);
      persist(next);
    },
    [install, persist],
  );

  const undo = useCallback((): boolean => {
    const step = past.current.pop();
    if (!step) return false;
    future.current = [...future.current, step];
    setVersion((v) => v + 1);
    const next = applyStep(cfgRef.current, step, "before");
    install(next);
    persist(next);
    return true;
  }, [install, persist]);

  const redo = useCallback((): boolean => {
    const step = future.current.pop();
    if (!step) return false;
    past.current = [...past.current, step];
    setVersion((v) => v + 1);
    const next = applyStep(cfgRef.current, step, "after");
    install(next);
    persist(next);
    return true;
  }, [install, persist]);

  /**
   * Measure a slide in the background if it has no current table. Measuring
   * is held back from the user only insofar as the image stays interactive;
   * the result is applied in place when it lands.
   */
  const requestAnalysis = useCallback(
    (id: string | null | undefined) => {
      if (!id || !readyRef.current || cfgRef.current.mode !== "auto") return;
      const t = cfgRef.current.tables?.[id];
      // A table from an older layout only covered the seams that happened to
      // carry tissue, which leaves the grid inconsistent: measure again.
      if (t && ((t.v ?? 0) >= TABLE_VERSION || t.cleared)) return;
      if (analysed.current.has(id) || inFlight.current.has(id)) return;
      inFlight.current.add(id);
      setAnalyzing(id);
      void seamDetect(id, 0)
        .then((table) => {
          analysed.current.add(id);
          const hits = hitsOf(table);
          applyQuiet((prev) => ({ ...prev, tables: { ...prev.tables, [id]: { ...table, hits } } }));
          if (hits > 0) {
            notifyRef.current({
              title: `已自动校正 ${hits} 处接缝`,
              desc: "打开切片时在后台测得相邻照片的重叠并已应用；本切片下次打开不再分析",
              variant: "success",
            });
          }
        })
        .catch((e) =>
          notifyRef.current({
            title: "接缝分析失败",
            desc: `${String(e)}（本次会话不再自动重试，可在接缝面板里点「重新分析」）`,
            variant: "error",
            duration: 8000,
          }),
        )
        .finally(() => {
          inFlight.current.delete(id);
          setAnalyzing((cur) => (cur === id ? null : cur));
        });
    },
    [applyQuiet],
  );

  const toggle = useCallback((on: boolean) => commit((prev) => ({ ...prev, mode: on ? "auto" : "off" })), [commit]);

  /** Explicit "do not correct this slide". Stays that way across restarts until re-measured. */
  const clearSlide = useCallback(
    (id: string) =>
      commit((prev) => {
        const old = prev.tables?.[id];
        return {
          ...prev,
          tables: {
            ...prev.tables,
            [id]: {
              rows0: {},
              cols0: {},
              tested: 0,
              hits: 0,
              u_row: 0,
              u_col: 0,
              level: 0,
              divisions: old?.divisions ?? 0,
              cleared: true,
              v: TABLE_VERSION,
            },
          },
        };
      }),
    [commit],
  );

  const dropEntry = useCallback(
    (id: string, axis: "row" | "col", index: number) =>
      commit((prev) => {
        const cur = prev.tables?.[id];
        if (!cur) return prev;
        const key = axis === "row" ? "rows0" : "cols0";
        const entries = { ...cur[key] };
        delete entries[String(index)];
        const manual = (axis === "row" ? cur.manual_rows0 : cur.manual_cols0) ?? [];
        return {
          ...prev,
          tables: {
            ...prev.tables,
            [id]: {
              ...cur,
              [key]: entries,
              [axis === "row" ? "manual_rows0" : "manual_cols0"]: manual.filter((k) => k !== index),
              hits: hitsOf({ rows0: axis === "row" ? entries : cur.rows0, cols0: axis === "col" ? entries : cur.cols0 }),
            },
          },
        };
      }),
    [commit],
  );

  /** Re-measure one slide now. Hand-added seams survive. Resolves to the hit count, or null on failure. */
  const detect = useCallback(
    async (id: string): Promise<number | null> => {
      const t = await seamDetect(id, 0);
      const prevTable = cfgRef.current.tables?.[id];
      const rows0 = { ...(t.rows0 ?? {}) };
      const cols0 = { ...(t.cols0 ?? {}) };
      for (const k of prevTable?.manual_rows0 ?? []) {
        const v = prevTable?.rows0?.[String(k)];
        if (v != null) rows0[String(k)] = v;
      }
      for (const k of prevTable?.manual_cols0 ?? []) {
        const v = prevTable?.cols0?.[String(k)];
        if (v != null) cols0[String(k)] = v;
      }
      const hits = hitsOf({ rows0, cols0 });
      commit((prev) => ({
        ...prev,
        tables: { ...prev.tables, [id]: { ...t, rows0, cols0, hits, cleared: false } },
      }));
      return hits;
    },
    [commit],
  );

  /**
   * Measure every listed slide that has no table yet, one after another.
   * Slides that fail are reported, never counted as done.
   */
  const analyseAll = useCallback(
    async (ids: string[], onProgress: (done: number, total: number) => void) => {
      const todo = ids.filter((id) => !cfgRef.current.tables?.[id]);
      const failed: string[] = [];
      let withSeams = 0;
      for (let i = 0; i < todo.length; i++) {
        const id = todo[i];
        try {
          const t = await seamDetect(id, 0);
          analysed.current.add(id);
          const hits = hitsOf(t);
          if (hits > 0) withSeams += 1;
          applyQuiet((prev) => ({ ...prev, tables: { ...prev.tables, [id]: { ...t, hits } } }));
        } catch {
          failed.push(id);
        }
        onProgress(i + 1, todo.length);
      }
      return { total: ids.length, measured: todo.length, failed, withSeams };
    },
    [applyQuiet],
  );

  return {
    cfg,
    ready,
    enabled: cfg.mode === "auto",
    analyzing,
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
    commit,
    requestAnalysis,
    toggle,
    clearSlide,
    dropEntry,
    detect,
    analyseAll,
    undo,
    redo,
  };
}
