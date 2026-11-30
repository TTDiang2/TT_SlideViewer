import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Crosshair, FolderSearch, Loader2, Trash2 } from "lucide-react";
import { TitleBar } from "@/components/TitleBar";
import { ResizeHandles } from "@/components/ResizeHandles";
import { SlideList } from "@/components/SlideList";
import { ViewerCanvas, type ViewerHandle, type ViewerStatus } from "@/components/ViewerCanvas";
import { Minimap } from "@/components/Minimap";
import { ToolBar } from "@/components/ToolBar";
import { StatusBar } from "@/components/StatusBar";
import { SettingsDialog } from "@/components/SettingsDialog";
import { SeamPanel } from "@/components/SeamPanel";
import { ShortcutHelp } from "@/components/ShortcutHelp";
import { SplitPane } from "@/components/SplitPane";
import { VelocityToast } from "@/components/ui/VelocityToast";
import { SpringSelect } from "@/components/ui/SpringSelect";
import { MorphingDialog } from "@/components/ui/MorphingDialog";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Form";
import { useAnnotations, useSlideInfo, useSlides } from "@/hooks/useSlide";
import { tableOf, useSeams, type ToastState } from "@/hooks/useSeams";
import { useViews } from "@/hooks/useViews";
import { createToastQueue } from "@/lib/toastQueue";
import { tileCache } from "@/lib/tileCache";
import { useTheme } from "@/lib/theme";
import {
  defaultRoot,
  loadSettings,
  saveExport,
  saveSettings,
  seamMeasure,
  type SeamProbeDto,
  type SeamTableDto,
  type SlideInfo,
} from "@/lib/ipc";
import { formatUm, niceScaleBar, screenToLayer0, type Rect, type Viewport } from "@/lib/coords";
import { TABLE_VERSION } from "@/lib/seam";
import type { Pt, Tool } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Annotation ink that stays readable on the current theme's canvas. */
const ACCENT_INK = { light: "#8f7214", dark: "#c9a227" } as const;

/** Upper zoom limit: 8 screen px per layer-0 px. */
const MAX_SCALE = 8;

/** What a slide's stitch table looks like before anything was measured. */
const BLANK: SeamTableDto = {
  rows0: {},
  cols0: {},
  tested: 0,
  hits: 0,
  u_row: 0,
  u_col: 0,
  level: 0,
  divisions: 0,
  v: TABLE_VERSION,
};

type Side = "L" | "R";
/** Annotations and stitch changes share one undo history. */
type EditKind = "annotation" | "seam";

const noop = () => undefined;

export default function App() {
  const [root, setRoot] = useState("");
  const { slides, skipped, loading, loaded, error, reload } = useSlides(root);
  const [activeId, setActiveId] = useState<string | null>(null);
  const { info, error: infoError } = useSlideInfo(activeId);
  const [rightId, setRightId] = useState<string | null>(null);
  const { info: rightInfo } = useSlideInfo(rightId);
  const { choice, resolved, setTheme, toggle } = useTheme();
  const views = useViews();
  /** settings have been read; nothing is written back before that */
  const [booted, setBooted] = useState(false);

  const [maximized, setMaximized] = useState(false);
  const [tool, setTool] = useState<Tool>("pan");
  const [dual, setDual] = useState(false);
  /** Space is held: a drag pans whatever tool is active */
  const [spacePan, setSpacePan] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [showStatus, setShowStatus] = useState(true);
  const [showCache, setShowCache] = useState(false);
  const [cacheMb, setCacheMb] = useState(400);
  const [defaultZoom, setDefaultZoom] = useState("fit");
  /** standard | high | ultra - how early the finest pyramid level is used */
  const [quality, setQuality] = useState("high");
  const [status, setStatus] = useState<ViewerStatus>({ level: 0, scale: 1, x: 0, y: 0 });
  const [view, setView] = useState<{ vp: Viewport; size: { w: number; h: number } }>({
    vp: { scale: 0.01, tx: 0, ty: 0 },
    size: { w: 0, h: 0 },
  });
  const [cacheStats, setCacheStats] = useState({ rate: 0, bytes: 0 });
  const [toast, setToast] = useState<ToastState | null>(null);
  const [seamOpen, setSeamOpen] = useState(false);
  const [seamBusy, setSeamBusy] = useState(false);
  const [seamAll, setSeamAll] = useState<{ done: number; total: number } | null>(null);
  const [seamPick, setSeamPick] = useState(false);
  const [probe, setProbe] = useState<{ p: SeamProbeDto | null; at: { x: number; y: number } } | null>(null);
  const [busy, setBusy] = useState(false);
  const [textDlg, setTextDlg] = useState<{ id?: string; at?: Pt } | null>(null);
  const [textVal, setTextVal] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [marqueeMode, setMarqueeMode] = useState(false);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  const leftRef = useRef<ViewerHandle>(null);
  const rightRef = useRef<ViewerHandle>(null);
  const infoRef = useRef<SlideInfo | null>(null);
  const rightInfoRef = useRef<SlideInfo | null>(null);
  infoRef.current = info;
  rightInfoRef.current = rightInfo;
  const spaceHeld = useRef(false);
  /** the pane that is being moved by the other one right now */
  const syncGuard = useRef<Side | null>(null);
  const hist = useRef<{ undo: EditKind[]; redo: EditKind[] }>({ undo: [], redo: [] });
  const tileErrorAt = useRef(0);
  /** changes with every toast shown, so each message starts its own clock */
  const [toastKey, setToastKey] = useState(0);
  // errors are never pushed out by routine news: see lib/toastQueue
  const [toasts] = useState(() =>
    createToastQueue((t) => {
      setToastKey((k) => k + 1);
      setToast(t);
    }),
  );

  const accentInk = ACCENT_INK[resolved];
  const toastMsg = useCallback((t: ToastState) => toasts.push(t), [toasts]);
  const toastError = useCallback(
    (message: string) => toastMsg({ title: message, variant: "error", duration: 12000 }),
    [toastMsg],
  );
  const dismissToast = useCallback(() => toasts.dismiss(), [toasts]);

  /* ------------------------------------------------------------ history */

  const pushEdit = useCallback((kind: EditKind) => {
    const h = hist.current;
    h.undo.push(kind);
    if (h.undo.length > 120) h.undo.shift();
    h.redo = [];
  }, []);
  const pushAnnotation = useCallback(() => pushEdit("annotation"), [pushEdit]);
  const pushSeam = useCallback(() => pushEdit("seam"), [pushEdit]);

  const seams = useSeams(toastMsg, pushSeam);
  const annotations = useAnnotations(activeId, { onError: toastError, onEdit: pushAnnotation });
  const { undo: undoAnnotations, redo: redoAnnotations } = annotations;
  const { undo: undoSeams, redo: redoSeams } = seams;

  /** Undo the most recent edit of either kind. */
  const undo = useCallback(() => {
    for (;;) {
      const kind = hist.current.undo.pop();
      if (!kind) return;
      const done = kind === "annotation" ? undoAnnotations() : undoSeams();
      if (done) {
        hist.current.redo.push(kind);
        setSelectedId(null);
        return;
      }
    }
  }, [undoAnnotations, undoSeams]);

  const redo = useCallback(() => {
    for (;;) {
      const kind = hist.current.redo.pop();
      if (!kind) return;
      const done = kind === "annotation" ? redoAnnotations() : redoSeams();
      if (done) {
        hist.current.undo.push(kind);
        return;
      }
    }
  }, [redoAnnotations, redoSeams]);

  const canUndo = annotations.canUndo || seams.canUndo;
  const canRedo = annotations.canRedo || seams.canRedo;

  /* ------------------------------------------------------------- window */

  useEffect(() => {
    const win = getCurrentWindow();
    const sync = () => void win.isMaximized().then(setMaximized);
    sync();
    let un: (() => void) | undefined;
    void win.onResized(sync).then((f) => (un = f));
    return () => un?.();
  }, []);

  const openHelp = useCallback(() => {
    setSettingsOpen(false);
    setHelpOpen(true);
  }, []);
  const openSettings = useCallback(() => {
    setHelpOpen(false);
    setSettingsOpen(true);
  }, []);

  /* ----------------------------------------------------------- settings */

  useEffect(() => {
    void loadSettings()
      .then(async (r) => {
        const s = r.settings;
        if (s.root) setRoot(s.root);
        else {
          const d = await defaultRoot();
          if (d) setRoot(d);
        }
        if (s.cache_mb) setCacheMb(s.cache_mb);
        if (s.default_zoom) setDefaultZoom(s.default_zoom);
        if (s.quality) setQuality(s.quality);
        if (typeof s.show_status === "boolean") setShowStatus(s.show_status);
        if (typeof s.show_cache === "boolean") setShowCache(s.show_cache);
        if (s.theme === "light" || s.theme === "dark" || s.theme === "system") setTheme(s.theme);
        if (r.recovered_from) toastError(`设置文件损坏，已另存为：${r.recovered_from}。本次使用默认设置。`);
      })
      .catch((e) => toastError(`设置读取失败：${String(e)}`))
      .finally(() => setBooted(true));
  }, [setTheme, toastError]);

  useEffect(() => {
    if (!booted) return;
    const t = window.setTimeout(() => {
      void saveSettings({
        root,
        cache_mb: cacheMb,
        default_zoom: defaultZoom,
        theme: choice,
        quality,
        show_status: showStatus,
        show_cache: showCache,
      }).catch((e) => toastError(`设置保存失败：${String(e)}`));
    }, 500);
    return () => window.clearTimeout(t);
  }, [booted, root, cacheMb, defaultZoom, choice, quality, showStatus, showCache, toastError]);

  useEffect(() => {
    tileCache.clear();
  }, [root]);

  useEffect(() => {
    tileCache.setBudget(cacheMb * 1024 * 1024);
  }, [cacheMb]);

  useEffect(() => {
    if (!showStatus || !showCache) return;
    const t = window.setInterval(() => {
      const s = tileCache.stats();
      setCacheStats({ rate: s.rate, bytes: s.bytes });
    }, 1000);
    return () => window.clearInterval(t);
  }, [showStatus, showCache]);

  /* ------------------------------------------------------------ loading */

  useEffect(() => {
    if (!loaded) return;
    if (slides.length === 0) {
      setActiveId(null);
      return;
    }
    if (!activeId || !slides.some((s) => s.id === activeId)) {
      setActiveId(slides[0].id);
      setRightId(slides[1]?.id ?? slides[0].id);
    }
  }, [slides, loaded, activeId]);

  useEffect(() => {
    setTool("pan");
    setSelectedId(null);
    if (!info) return;
    const id = info.id;
    // Read the remembered position now: the viewer reports its default view
    // within a frame of mounting, and that report would overwrite it.
    const mem = defaultZoom === "last" ? views.get(id) : undefined;
    const t = window.setTimeout(() => {
      const v = leftRef.current;
      if (!v) return;
      if (mem && Number.isFinite(mem.cx) && Number.isFinite(mem.cy) && mem.scale > 0) {
        v.setCenter({ x: mem.cx, y: mem.cy }, Math.min(mem.scale, MAX_SCALE));
      } else if (defaultZoom === "actual") v.actualSize();
      else v.fit();
    }, 40);
    return () => window.clearTimeout(t);
    // runs when the slide or the default-zoom mode changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info?.id, defaultZoom]);

  /* --------------------------------------------------------------- seams */

  const seamTable = useMemo(() => tableOf(seams.cfg, info?.id), [seams.cfg, info?.id]);
  const rightSeamTable = useMemo(() => tableOf(seams.cfg, rightInfo?.id), [seams.cfg, rightInfo?.id]);
  const seamEnabled = seams.enabled;
  // the automatic analysis after opening, or a manual "re-analyse" of this slide:
  // either way the boundaries are not settled yet, so nothing may be measured
  const seamAnalyzing = !!info && (seams.analyzing === info.id || seamBusy);
  const seamHits = seamTable
    ? Object.keys(seamTable.rows0 ?? {}).length + Object.keys(seamTable.cols0 ?? {}).length
    : 0;
  const seamLevel = status.level;

  useEffect(() => {
    seams.requestAnalysis(info?.id);
  }, [info?.id, seams.ready, seams.cfg.mode, seams.requestAnalysis]);

  useEffect(() => {
    if (dual) seams.requestAnalysis(rightInfo?.id);
  }, [dual, rightInfo?.id, seams.ready, seams.cfg.mode, seams.requestAnalysis]);

  // Tell the user what was applied and by how much - silently changing pixels
  // is worse than one short toast.
  useEffect(() => {
    const t = info ? tableOf(seams.cfg, info.id) : null;
    if (!t || t.cleared) return;
    const hits = Object.keys(t.rows0 ?? {}).length + Object.keys(t.cols0 ?? {}).length;
    if (hits === 0 || (!t.u_row && !t.u_col)) return;
    toastMsg({
      title: `已应用接缝校正（${hits} 处）`,
      desc: `行 ${t.u_row} px / 列 ${t.u_col} px，约 ${((t.u_row || t.u_col) * (info?.mpp || 0)).toFixed(1)} µm · 状态栏可查看或关闭`,
      variant: "info",
    });
    // only when another slide is opened
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info?.id]);

  /** click on a boundary -> measure that one seam, then ask */
  const onSeamPickAt = useCallback(
    async (axis: "row" | "col", index: number, level: number, at: { x: number; y: number }) => {
      const id = infoRef.current?.id;
      if (!id) return;
      const t = seams.cfg.tables?.[id];
      const fallback = axis === "row" ? (t?.u_row ?? 0) : (t?.u_col ?? 0);
      setProbe({ p: null, at });
      try {
        const p = await seamMeasure(id, level, axis, index, fallback);
        setProbe({ p, at });
      } catch (e) {
        setProbe(null);
        toastError(`接缝测量失败：${String(e)}`);
      }
    },
    [seams.cfg, toastError],
  );

  const applyProbe = useCallback(() => {
    if (!probe?.p || probe.p.u <= 0) return;
    const id = infoRef.current?.id;
    if (!id) return;
    const p = probe.p;
    const ok = seams.commit((prev) => {
      const cur: SeamTableDto = prev.tables?.[id] ?? { ...BLANK };
      const rows0 = { ...(cur.rows0 ?? {}) };
      const cols0 = { ...(cur.cols0 ?? {}) };
      const mr = new Set(cur.manual_rows0 ?? []);
      const mc = new Set(cur.manual_cols0 ?? []);
      if (p.axis === "row") {
        rows0[String(p.index0)] = p.u;
        mr.add(p.index0);
      } else {
        cols0[String(p.index0)] = p.u;
        mc.add(p.index0);
      }
      return {
        ...prev,
        mode: "auto",
        tables: {
          ...prev.tables,
          [id]: {
            ...cur,
            rows0,
            cols0,
            manual_rows0: [...mr],
            manual_cols0: [...mc],
            hits: Object.keys(rows0).length + Object.keys(cols0).length,
            cleared: false,
            v: TABLE_VERSION,
          },
        },
      };
    });
    setProbe(null);
    if (ok) {
      toastMsg({
        title: `已加入 ${p.axis === "row" ? "行" : "列"} ${p.index0}`,
        desc: `收 ${p.u} px · ${((p.u * (infoRef.current?.mpp ?? 0)) / 1).toFixed(1)} µm，可撤销`,
        variant: "success",
      });
    }
  }, [probe, seams.commit, toastMsg]);

  /** Manual re-measurement of the current slide. */
  const onSeamDetect = useCallback(async () => {
    const id = infoRef.current?.id;
    if (!id || seamBusy) return;
    setSeamBusy(true);
    try {
      const hits = await seams.detect(id);
      toastMsg(
        hits
          ? { title: `已重新校正 ${hits} 处接缝`, desc: "可按 Ctrl+Z 撤销", variant: "success" }
          : { title: "这张切片没有检测到接缝", desc: "可能本来就没有照片重叠", variant: "info" },
      );
    } catch (e) {
      toastError(`接缝分析失败：${String(e)}`);
    } finally {
      setSeamBusy(false);
    }
  }, [seamBusy, seams.detect, toastError, toastMsg]);

  /** Measure every slide in the folder that has not been measured yet. */
  const onSeamApplyAll = useCallback(async () => {
    if (seamAll || seamBusy || slides.length === 0) return;
    setSeamAll({ done: 0, total: slides.length });
    try {
      const r = await seams.analyseAll(
        slides.map((s) => s.id),
        (done, total) => setSeamAll({ done, total }),
      );
      setSeamAll(null);
      const okCount = r.measured - r.failed.length;
      toastMsg(
        r.failed.length
          ? {
              title: `已分析 ${okCount} 例，${r.failed.length} 例失败`,
              desc: "失败的切片下次打开时会再试一次，也可以在接缝面板里手动「重新分析」",
              variant: "error",
              duration: 8000,
            }
          : {
              title: `已分析 ${r.measured} 例`,
              desc: `${r.withSeams} 例存在照片重叠，已应用校正；其余未测到重叠`,
              variant: "success",
            },
      );
    } catch (e) {
      setSeamAll(null);
      toastError(`批量分析失败：${String(e)}`);
    }
  }, [seamAll, seamBusy, slides, seams.analyseAll, toastError, toastMsg]);

  /** Tile batches could not be read - typically the data folder went away. */
  const onTileError = useCallback(
    (message: string) => {
      const now = performance.now();
      if (now - tileErrorAt.current < 10000) return;
      tileErrorAt.current = now;
      toastError(`切片数据读取失败：${message}。请确认数据目录仍然可用，然后点「重新扫描」。`);
    },
    [toastError],
  );

  /* --------------------------------------------------------------- view */

  const handleView = useCallback(
    (side: Side, vp: Viewport, size: { w: number; h: number }) => {
      if (side === "L") {
        setView({ vp, size });
        const v = leftRef.current;
        const id = infoRef.current?.id;
        if (v && id && vp.scale > 0.001) {
          const c = v.getCenter();
          views.remember(id, { cx: c.x, cy: c.y, scale: vp.scale });
        }
      }
      if (!dual || syncGuard.current === side) return;
      // Mirror the view: the same zoom, and the same relative position of
      // the viewport centre on the other slide. Works both ways.
      const src = side === "L" ? infoRef.current : rightInfoRef.current;
      const dstInfo = side === "L" ? rightInfoRef.current : infoRef.current;
      const dst = side === "L" ? rightRef.current : leftRef.current;
      if (!src || !dstInfo || !dst || !(src.width > 0) || !(src.height > 0)) return;
      const nx = (size.w / 2 - vp.tx) / vp.scale / src.width;
      const ny = (size.h / 2 - vp.ty) / vp.scale / src.height;
      const rs = dst.getSize();
      syncGuard.current = side === "L" ? "R" : "L";
      dst.setViewport({
        scale: vp.scale,
        tx: rs.w / 2 - nx * dstInfo.width * vp.scale,
        ty: rs.h / 2 - ny * dstInfo.height * vp.scale,
      });
      // The moved pane reports its view on its next frame; ignore that one.
      requestAnimationFrame(() => {
        syncGuard.current = null;
      });
    },
    [dual, views.remember],
  );

  const jumpTo = (x: number, y: number) => {
    const v = leftRef.current;
    if (!v) return;
    const vp = v.getViewport();
    const s = v.getSize();
    v.setViewport({ scale: vp.scale, tx: s.w / 2 - x * vp.scale, ty: s.h / 2 - y * vp.scale });
  };

  /* ------------------------------------------------------------- export */

  const doExport = useCallback(
    async (rect: Rect | null) => {
      const v = leftRef.current;
      const meta = infoRef.current;
      if (!v || !meta) return;
      setBusy(true);
      try {
        // Marquee rects are screen pixels; exports work in layer-0 pixels.
        const r = rect
          ? (() => {
              const vp = v.getViewport();
              const a = screenToLayer0(vp, rect.x, rect.y);
              const b = screenToLayer0(vp, rect.x + rect.w, rect.y + rect.h);
              return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
            })()
          : null;
        const blob = await v.exportImage(r);
        if (!blob) {
          toastError("导出失败：没能生成图像（区域可能太大）");
          return;
        }
        const lvl = status.level;
        const cx = r ? Math.round(r.x) : Math.max(0, Math.round(status.x));
        const cy = r ? Math.round(r.y) : Math.max(0, Math.round(status.y));
        const base = `${[meta.case_no, meta.tooth, meta.site].filter((s) => !!s).join("-") || "slide"}_L${lvl}_${cx}_${cy}`;
        const path = await save({
          defaultPath: `${base}.png`,
          filters: [{ name: "PNG 图像", extensions: ["png"] }],
        });
        if (!path) return;
        // Ship the PNG as base64: a JSON number array for a multi-MB PNG
        // would stall the IPC for seconds.
        const dataUrl = await new Promise<string>((res, rej) => {
          const fr = new FileReader();
          fr.onload = () => res(fr.result as string);
          fr.onerror = () => rej(fr.error);
          fr.readAsDataURL(blob);
        });
        const saved = await saveExport(path, dataUrl.slice(dataUrl.indexOf(",") + 1));
        toastMsg({ title: "截图已导出", desc: saved, variant: "success" });
      } catch (e) {
        toastError(`导出失败：${String(e)}`);
      } finally {
        setBusy(false);
      }
    },
    [status.level, status.x, status.y, toastError, toastMsg],
  );

  const onShot = (mode: "view" | "rect") => {
    if (mode === "view") void doExport(null);
    else {
      setMarqueeMode(true);
      setMarquee(null);
    }
  };

  /* ---------------------------------------------------------- annotate */

  const editText = (id: string) => {
    setTextDlg({ id });
    setTextVal(annotations.list.find((a) => a.id === id)?.text ?? "");
  };

  const submitText = () => {
    const val = textVal.trim();
    if (val && textDlg?.id) {
      const target = annotations.list.find((a) => a.id === textDlg.id);
      // a shape's caption is optional: an empty one removes it
      annotations.patch(textDlg.id, { text: target && target.type !== "text" ? val || undefined : val });
    } else if (val && textDlg?.at) {
      const made = annotations.add({
        type: "text",
        points: [textDlg.at],
        text: val,
        color: accentInk,
        size: 15,
        slide: activeId || "",
        level: status.level,
      });
      if (made) setSelectedId(made.id);
    }
    setTextDlg(null);
    setTextVal("");
    setTool("pan");
  };

  const confirmClearAnnotations = () => {
    const n = annotations.list.length;
    annotations.clear();
    setConfirmClear(false);
    setSelectedId(null);
    toastMsg({ title: `已清除 ${n} 条标注`, desc: "本次会话内可按 Ctrl+Z 撤销", variant: "info" });
  };

  /* ------------------------------------------------------------ hotkeys */

  /**
   * One dispatcher for every shortcut, re-bound on each render through a ref
   * so it always sees the current callbacks without re-subscribing.
   */
  const onKey = useRef<(e: KeyboardEvent, down: boolean) => void>(() => undefined);
  onKey.current = (e, down) => {
    const t = e.target as HTMLElement | null;
    const typing = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);

    // Hold Space to pan. Both edges are cancelled so that a button which
    // happens to have focus is not "clicked" by the key.
    if (e.key === " " || e.code === "Space") {
      if (typing) return;
      e.preventDefault();
      if (down !== spaceHeld.current) {
        spaceHeld.current = down;
        setSpacePan(down);
      }
      return;
    }
    if (!down || typing) return;

    if (e.key === "F1" || e.key === "?") {
      e.preventDefault();
      openHelp();
      return;
    }

    const mod = e.ctrlKey || e.metaKey;
    if (mod) {
      switch (e.key.toLowerCase()) {
        case "z":
          e.preventDefault();
          if (e.shiftKey) redo();
          else undo();
          return;
        case "y":
          e.preventDefault();
          redo();
          return;
        case "s":
          e.preventDefault();
          onShot("view");
          return;
        case "0":
          e.preventDefault();
          leftRef.current?.fit();
          return;
        case "=":
        case "+":
          e.preventDefault();
          leftRef.current?.zoomBy(1.35);
          return;
        case "-":
        case "_":
          e.preventDefault();
          leftRef.current?.zoomBy(1 / 1.35);
          return;
        default:
          return;
      }
    }

    switch (e.key) {
      case "+":
      case "=":
        leftRef.current?.zoomBy(1.35);
        break;
      case "-":
      case "_":
        leftRef.current?.zoomBy(1 / 1.35);
        break;
      case "0":
        leftRef.current?.fit();
        break;
      case "f":
      case "F": {
        const win = getCurrentWindow();
        void win.isFullscreen().then((v) => win.setFullscreen(!v));
        break;
      }
      /* tools: pressing the active tool's key returns to panning */
      case "m":
      case "M":
        if (!((infoRef.current?.mpp ?? 0) > 0)) {
          toastMsg({ title: "这张切片没有比例标定，无法测量距离", variant: "info" });
          break;
        }
        // the toolbar button is disabled meanwhile; a line drawn before the
        // photo boundaries are known would sit on the wrong cells afterwards
        if (seamAnalyzing) {
          toastMsg({ title: "接缝分析中，几秒后就可以测量", variant: "info" });
          break;
        }
        setTool((cur) => (cur === "measure" ? "pan" : "measure"));
        break;
      case "t":
      case "T":
        setTool((cur) => (cur === "text" ? "pan" : "text"));
        break;
      case "r":
      case "R":
        setTool((cur) => (cur === "rect" ? "pan" : "rect"));
        break;
      case "a":
      case "A":
        setTool((cur) => (cur === "arrow" ? "pan" : "arrow"));
        break;
      case "p":
      case "P":
        setTool((cur) => (cur === "freehand" ? "pan" : "freehand"));
        break;
      case "h":
      case "H":
        setTool("pan");
        break;
      case "v":
      case "V":
        setDual((d) => !d);
        break;
      /* panning with the arrow keys */
      case "ArrowLeft":
      case "ArrowRight":
      case "ArrowUp":
      case "ArrowDown": {
        e.preventDefault();
        const v = leftRef.current;
        if (!v) break;
        const step = e.shiftKey ? 160 : 48;
        const vp = v.getViewport();
        const dx = e.key === "ArrowLeft" ? step : e.key === "ArrowRight" ? -step : 0;
        const dy = e.key === "ArrowUp" ? step : e.key === "ArrowDown" ? -step : 0;
        v.setViewport({ ...vp, tx: vp.tx + dx, ty: vp.ty + dy });
        break;
      }
      /* Escape backs out of one thing at a time, innermost first */
      case "Escape":
        if (probe) setProbe(null);
        else if (textDlg) {
          setTextDlg(null);
          setTextVal("");
          setTool("pan");
        } else if (confirmClear) setConfirmClear(false);
        else if (helpOpen) setHelpOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
        else if (seamPick) setSeamPick(false);
        else {
          setMarqueeMode(false);
          setMarquee(null);
          setSelectedId(null);
          setTool("pan");
          leftRef.current?.cancel();
        }
        break;
      case "Delete":
      case "Backspace":
        if (selectedId) {
          annotations.remove(selectedId);
          setSelectedId(null);
        } else {
          annotations.removeLast();
        }
        break;
    }
  };

  useEffect(() => {
    const down = (e: KeyboardEvent) => onKey.current(e, true);
    const up = (e: KeyboardEvent) => onKey.current(e, false);
    // The key-up event never arrives if the window loses focus mid-press.
    const blur = () => {
      spaceHeld.current = false;
      setSpacePan(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  /* --------------------------------------------------------------- data */

  const pickRoot = async () => {
    const dir = await open({ directory: true, multiple: false, title: "选择 MIRAX 数据目录" });
    if (typeof dir === "string") {
      setRoot(dir);
      setActiveId(null);
    }
  };

  const bar = useMemo(
    () =>
      // without a recorded scale there is no honest length to show
      info && info.mpp > 0 && view.size.w > 0 ? niceScaleBar(view.vp.scale, info.mpp) : null,
    [info, view],
  );
  const leftLevels = useMemo(() => info?.levels.map((l) => l.level) ?? [], [info]);
  const rightLevels = useMemo(() => rightInfo?.levels.map((l) => l.level) ?? [], [rightInfo]);
  const rightOptions = slides.map((s) => ({
    value: s.id,
    label: [s.case_no, s.tooth, s.site].filter((x) => !!x).join(" · "),
  }));
  const levelBias = quality === "ultra" ? 8 : quality === "high" ? 1 : 0;

  /* --------------------------------------------------------------- view */

  const viewer = (side: Side) => {
    const meta = side === "L" ? info : rightInfo;
    if (!meta) {
      if (side === "R") return <Opening label="正在打开切片…" />;
      if (infoError) {
        return (
          <MessageCard
            title="无法打开这张切片"
            message={infoError}
            action={{
              label: "更换数据目录",
              onClick: () => void pickRoot(),
            }}
          />
        );
      }
      // nothing to open at all: the welcome card takes over
      if (booted && loaded && slides.length === 0) return null;
      return <Opening label={!booted || loading ? "正在读取切片库…" : "正在打开切片…"} />;
    }
    const common = {
      mpp: meta.mpp,
      bbox: meta.bbox,
      canvasW: meta.width,
      canvasH: meta.height,
      tileW: meta.tile_w,
      tileH: meta.tile_h,
      gridW: meta.grid_w,
      gridH: meta.grid_h,
      seamTable: tableOf(seams.cfg, meta.id),
      levelBias,
      forcePan: spacePan,
      onTileError,
      color: accentInk,
    } as const;
    const levels = (side === "L" ? leftLevels : rightLevels) as number[];
    if (side === "R") {
      // The right pane is for comparing: it pans and zooms like the left one,
      // with the same stitch correction and quality, but measuring and
      // annotating happen on the left.
      return (
        <ViewerCanvas
          key={`R-${meta.id}`}
          ref={rightRef}
          slideId={meta.id}
          levels={levels}
          {...common}
          seamPick={false}
          tool="pan"
          annotations={[]}
          selectedId={null}
          onStatus={() => undefined}
          onView={(vp, size) => handleView("R", vp, size)}
          onAddAnnotation={noop}
          onUpdateAnnotation={noop}
          onRemoveAnnotation={noop}
          onSelect={noop}
          onTextRequest={noop}
          onEditText={noop}
        />
      );
    }
    return (
      <ViewerCanvas
        key={meta.id}
        ref={leftRef}
        slideId={meta.id}
        levels={levels}
        {...common}
        seamPick={seamPick}
        onSeamPick={(axis, idx, lvl, at) => void onSeamPickAt(axis, idx, lvl, at)}
        tool={tool}
        annotations={annotations.list}
        selectedId={selectedId}
        onStatus={setStatus}
        onView={(vp, size) => handleView("L", vp, size)}
        onAddAnnotation={annotations.add}
        onUpdateAnnotation={annotations.patch}
        onRemoveAnnotation={annotations.remove}
        onSelect={setSelectedId}
        onTextRequest={(p) => {
          setTextDlg({ at: p });
          setTextVal("");
        }}
        onEditText={editText}
      />
    );
  };

  /* --------------------------------------------------------------- render */

  return (
    <div className={cn("win-shell", maximized && "maximized")}>
      <div className="win-card">
        <TitleBar
          title="TT SlideViewer"
          subtitle={info?.name}
          maximized={maximized}
          theme={resolved}
          onToggleTheme={toggle}
          onOpenHelp={openHelp}
        />

        <div className="flex min-h-0 flex-1">
          <SlideList
            slides={slides}
            skipped={skipped}
            activeId={activeId}
            root={root}
            loading={loading}
            loaded={booted && loaded}
            onSelect={setActiveId}
            onPickRoot={pickRoot}
            onOpenSettings={openSettings}
            onOpenHelp={openHelp}
            onReload={() => void reload()}
          />

          <main className="relative flex min-w-0 flex-1 flex-col">
            <div className="relative min-h-0 flex-1 overflow-hidden bg-background">
              {dual ? (
                <SplitPane
                  left={<div className="relative h-full w-full">{viewer("L")}</div>}
                  right={
                    <div className="relative h-full w-full border-l border-border">
                      {viewer("R")}
                      <div className="absolute left-2 top-2 z-20 w-[190px]">
                        <SpringSelect
                          options={rightOptions}
                          value={rightId ?? undefined}
                          onChange={setRightId}
                          label=""
                        />
                      </div>
                    </div>
                  }
                />
              ) : (
                <div className="relative h-full w-full">
                  {viewer("L")}
                  {!info && !infoError && booted && loaded && slides.length === 0 && (
                    <Welcome error={error} hasRoot={!!root} onPickRoot={pickRoot} onRetry={() => void reload()} />
                  )}
                </div>
              )}

              {marqueeMode && (
                <MarqueeOverlay
                  onDone={(r) => {
                    setMarqueeMode(false);
                    setMarquee(null);
                    if (r && info) void doExport(r);
                  }}
                  onRect={setMarquee}
                  rect={marquee}
                />
              )}

              {info && (
                <>
                  <ToolBar
                    tool={tool}
                    onTool={setTool}
                    onZoom={(f) => leftRef.current?.zoomBy(f)}
                    onFit={() => leftRef.current?.fit()}
                    onActual={() => leftRef.current?.actualSize()}
                    onShot={onShot}
                    dual={dual}
                    onDual={() => setDual((v) => !v)}
                    busy={busy}
                    seamAnalyzing={seamAnalyzing}
                    canMeasure={info.mpp > 0}
                  />
                  <SeamPanel
                    open={seamOpen}
                    onClose={() => setSeamOpen(false)}
                    enabled={seamEnabled}
                    onToggle={seams.toggle}
                    level={seamLevel}
                    mpp={info ? info.mpp : 0}
                    measuredLevel={seamTable?.level ?? null}
                    table={seamTable}
                    analyzing={seamAnalyzing}
                    busy={seamBusy}
                    onDetect={() => void onSeamDetect()}
                    onClear={() => {
                      if (seams.clearSlide(info.id)) {
                        toastMsg({ title: "已清除这张切片的接缝校正", desc: "可按 Ctrl+Z 撤销", variant: "info" });
                      }
                    }}
                    onDrop={(axis, index) => seams.dropEntry(info.id, axis, index)}
                    onApplyAll={() => void onSeamApplyAll()}
                    allProgress={seamAll ? `分析中 ${seamAll.done}/${seamAll.total}…` : null}
                    slideCount={slides.length}
                    picking={seamPick}
                    onTogglePick={() => {
                      setSeamPick((v) => !v);
                      setProbe(null);
                    }}
                    canUndo={canUndo}
                    onUndo={undo}
                    canRedo={canRedo}
                    onRedo={redo}
                  />
                  {probe && (
                    <div
                      className="absolute z-40 w-[272px] rounded-xl border border-border bg-surface-raised p-2.5 shadow-[0_18px_50px_-12px_rgba(0,0,0,.5)] backdrop-blur-[14px]"
                      style={{
                        left: Math.max(8, Math.min(probe.at.x + 16, (view.size.w || 900) - 292)),
                        top: Math.max(8, Math.min(probe.at.y + 16, (view.size.h || 700) - 176)),
                      }}
                    >
                      <div className="flex items-center gap-1.5 text-[11.5px] font-medium">
                        <Crosshair size={12} strokeWidth={1.8} className="text-primary" />
                        {probe.p ? (
                          <span>
                            {probe.p.axis === "row" ? "行" : "列"} {probe.p.index0}
                            <span className="ml-1.5 font-normal text-tertiary">在 L{probe.p.level} 测量</span>
                          </span>
                        ) : (
                          <span>测量中…</span>
                        )}
                      </div>

                      {!probe.p && (
                        <div className="mt-2 flex items-center gap-1.5 text-[11px] text-tertiary">
                          <Loader2 size={12} className="animate-spin" /> 正在比对两侧像素…
                        </div>
                      )}

                      {probe.p && probe.p.u > 0 && (
                        <>
                          <div className="mt-1.5 text-[13px] font-medium tabnum">
                            收 {probe.p.u} px
                            {info && (
                              <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">
                                ≈ {(probe.p.u * info.mpp).toFixed(1)} µm
                              </span>
                            )}
                          </div>
                          <div className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
                            接缝两侧差异{" "}
                            <span className="tabnum">{probe.p.ratio_before.toFixed(1)}</span> →{" "}
                            <span
                              className={cn(
                                "tabnum font-medium",
                                probe.p.verdict === "ok"
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-amber-600 dark:text-amber-400",
                              )}
                            >
                              {Number.isFinite(probe.p.ratio_after) ? probe.p.ratio_after.toFixed(1) : "—"}
                            </span>{" "}
                            倍（1.0 = 与瓦片内部同样平滑）
                          </div>
                          <div className="mt-1 text-[10.5px] leading-relaxed text-tertiary">
                            {probe.p.verdict === "ok"
                              ? "裁剪后接缝基本消失，可以应用。"
                              : probe.p.verdict === "weak"
                                ? "证据偏弱：裁剪后仍有可见差异，请自行判断。"
                                : "裁剪后仍不连续——这里的问题可能不是重复，不建议应用。"}
                          </div>
                        </>
                      )}

                      {probe.p && probe.p.u === 0 && (
                        <div className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                          这条接缝没有测到重复量（{probe.p.tested} 对瓦片）。
                          <br />
                          若你肉眼确认为重复，可换一条边界再试。
                        </div>
                      )}

                      <div className="mt-2 flex items-center justify-end gap-1.5">
                        <Button variant="ghost" size="sm" onClick={() => setProbe(null)} className="h-6 px-2 text-[11px]">
                          取消
                        </Button>
                        {probe.p && probe.p.u > 0 && (
                          <Button
                            variant={probe.p.verdict === "bad" ? "destructive" : "primary"}
                            size="sm"
                            onClick={applyProbe}
                            className="h-6 px-2 text-[11px]"
                          >
                            {probe.p.verdict === "ok" ? "应用" : "仍然应用"}
                          </Button>
                        )}
                      </div>
                    </div>
                  )}
                  {!dual && (
                    <Minimap
                      slideId={info.id}
                      canvasW={info.width}
                      canvasH={info.height}
                      bbox={info.bbox}
                      viewport={view.vp}
                      viewSize={view.size}
                      onJump={jumpTo}
                    />
                  )}
                  {bar && (
                    <div className="pointer-events-none absolute bottom-4 left-4 z-20 flex flex-col gap-1">
                      <div className="h-[2px] bg-muted-foreground" style={{ width: Math.round(bar.px) }} />
                      <div className="text-[11px] tabnum text-muted-foreground">{formatUm(bar.um)}</div>
                    </div>
                  )}
                  {annotations.list.length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="absolute right-3 top-3 z-20 h-7 gap-1.5 px-2 text-[11px] backdrop-blur-[12px]"
                      leftIcon={<Trash2 size={12} strokeWidth={1.5} />}
                      onClick={() => setConfirmClear(true)}
                    >
                      清除标注 ({annotations.list.length})
                    </Button>
                  )}
                </>
              )}
            </div>

            <StatusBar
              info={info}
              status={status}
              cacheRate={cacheStats.rate}
              cacheBytes={cacheStats.bytes}
              visible={showStatus}
              showCache={showCache}
              seamOn={seamEnabled}
              seamHits={seamHits}
              seamAnalyzing={seamAnalyzing}
              onSeam={() => setSeamOpen((v) => !v)}
            />
          </main>
        </div>
      </div>

      <ResizeHandles disabled={maximized} />

      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        root={root}
        onPickRoot={pickRoot}
        cacheMb={cacheMb}
        setCacheMb={setCacheMb}
        showStatus={showStatus}
        setShowStatus={setShowStatus}
        showCache={showCache}
        setShowCache={setShowCache}
        defaultZoom={defaultZoom}
        setDefaultZoom={setDefaultZoom}
        quality={quality}
        setQuality={setQuality}
        theme={choice}
        setTheme={setTheme}
        annotated={annotations.list.length}
        onOpenHelp={openHelp}
      />

      <ShortcutHelp open={helpOpen} onClose={() => setHelpOpen(false)} />

      <MorphingDialog
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        title="清除本切片的全部标注？"
        subtitle={`${annotations.list.length} 条标注将被删除`}
        widthClass="max-w-[380px]"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setConfirmClear(false)}>
              取消
            </Button>
            <Button variant="destructive" size="sm" onClick={confirmClearAnnotations}>
              清除
            </Button>
          </>
        }
      >
        <p className="text-xs leading-relaxed text-muted-foreground">
          清除后，本次会话内可以按 Ctrl+Z 撤销；关闭程序后无法恢复。
        </p>
      </MorphingDialog>

      <MorphingDialog
        open={!!textDlg}
        onClose={() => setTextDlg(null)}
        title={
          textDlg?.id
            ? annotations.list.find((a) => a.id === textDlg.id)?.type === "text"
              ? "编辑文字标注"
              : "编辑标注备注"
            : "添加文字标注"
        }
        subtitle="文字标注生成后可拖动位置、调整字号与颜色"
        widthClass="max-w-[360px]"
      >
        <Input
          autoFocus
          value={textVal}
          onChange={(e) => setTextVal(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") submitText();
            if (e.key === "Escape") setTextDlg(null);
          }}
          placeholder="备注内容…"
        />
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => setTextDlg(null)}>
            取消
          </Button>
          <Button variant="primary" size="sm" onClick={submitText}>
            {textDlg?.id ? "保存" : "添加"}
          </Button>
        </div>
      </MorphingDialog>

      <VelocityToast
        key={toastKey}
        open={!!toast}
        onDismiss={dismissToast}
        title={toast?.title ?? ""}
        description={toast?.desc}
        variant={toast?.variant ?? "default"}
        position="bottom-center"
        // just above the floating toolbar, which it used to cover
        containerClassName="bottom-[104px]"
        wrap
        duration={toast?.duration ?? 4200}
      />
    </div>
  );
}

/* ---------------------------------------------------------- sub-components */

/** Quiet placeholder while something is on its way; says nothing that could be mistaken for an error. */
function Opening({ label }: { label: string }) {
  return (
    <div className="flex h-full items-center justify-center gap-2 text-xs text-tertiary" role="status">
      <Loader2 size={14} strokeWidth={1.5} className="animate-spin" /> {label}
    </div>
  );
}

function MessageCard({
  title,
  message,
  action,
}: {
  title: string;
  message: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="flex h-full items-center justify-center p-10">
      <div className="w-[460px] rounded-xl border border-border bg-surface-raised p-7">
        <div className="mb-1.5 text-base font-medium">{title}</div>
        <div className="break-all text-xs leading-relaxed text-danger">{message}</div>
        {action && (
          <div className="mt-6 flex flex-col gap-2">
            <Button variant="secondary" size="md" className="w-full justify-start text-[13px]" onClick={action.onClick}>
              {action.label}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Shown only when there is no slide to open: no data root, an unreadable root, or an empty one. */
function Welcome({
  error,
  hasRoot,
  onPickRoot,
  onRetry,
}: {
  error: string | null;
  hasRoot: boolean;
  onPickRoot: () => void;
  onRetry: () => void;
}) {
  return (
    <div className="flex h-full items-center justify-center p-10">
      <div className="w-[460px] rounded-xl border border-border bg-surface-raised p-7">
        <div className="mb-1.5 text-xl font-medium">TT SlideViewer</div>
        <div className="text-xs leading-relaxed text-muted-foreground">
          选择一个包含 MIRAX 病例文件夹的数据目录。目录只读，瓦片按需读取。
        </div>
        {!hasRoot && !error && (
          <div className="mt-4 text-xs leading-relaxed text-tertiary">
            目录下每个子文件夹是一张切片，需要包含 Index.dat 与 Slidedat.ini。
          </div>
        )}
        {hasRoot && !error && (
          <div className="mt-4 text-xs leading-relaxed text-tertiary">
            该目录下没有找到可用的切片（每个病例文件夹需要包含 Index.dat）。
          </div>
        )}
        {error && <div className="mt-4 break-all text-xs leading-relaxed text-danger">{error}</div>}
        <div className="mt-6 flex flex-col gap-2">
          <Button
            variant="primary"
            size="lg"
            className="w-full justify-center text-[14px]"
            leftIcon={<FolderSearch size={17} strokeWidth={1.5} />}
            onClick={onPickRoot}
          >
            {hasRoot ? "更换数据目录" : "选择数据目录"}
          </Button>
          {hasRoot && (
            <Button variant="secondary" size="md" className="w-full justify-center text-[13px]" onClick={onRetry}>
              重新扫描
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function MarqueeOverlay({
  onDone,
  onRect,
  rect,
}: {
  onDone: (r: { x: number; y: number; w: number; h: number } | null) => void;
  onRect: (r: { x: number; y: number; w: number; h: number } | null) => void;
  rect: { x: number; y: number; w: number; h: number } | null;
}) {
  const start = useRef<{ x: number; y: number } | null>(null);
  return (
    <div
      className="absolute inset-0 z-40 cursor-crosshair bg-black/10"
      onPointerDown={(e) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        start.current = { x: e.clientX - r.left, y: e.clientY - r.top };
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const x = e.clientX - r.left;
        const y = e.clientY - r.top;
        onRect({
          x: Math.min(start.current.x, x),
          y: Math.min(start.current.y, y),
          w: Math.abs(x - start.current.x),
          h: Math.abs(y - start.current.y),
        });
      }}
      onPointerUp={() => {
        if (rect && rect.w > 8 && rect.h > 8) onDone(rect);
        else onDone(null);
        start.current = null;
      }}
      onPointerCancel={() => onDone(null)}
    >
      {rect && (
        <div
          className="absolute border border-primary bg-accent-dim"
          style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
        />
      )}
      <div className="absolute left-1/2 top-3 -translate-x-1/2 rounded-md border border-border bg-[color-mix(in_srgb,var(--bg-panel)_88%,transparent)] px-2 py-1 text-[11px] text-muted-foreground backdrop-blur-[12px]">
        拖动框选导出区域 · Esc 取消
      </div>
    </div>
  );
}
