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
import { SplitPane } from "@/components/SplitPane";
import { VelocityToast } from "@/components/ui/VelocityToast";
import { SpringSelect } from "@/components/ui/SpringSelect";
import { MorphingDialog } from "@/components/ui/MorphingDialog";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Form";
import { useAnnotations, useSlideInfo, useSlides } from "@/hooks/useSlide";
import { tileCache } from "@/lib/tileCache";
import { useTheme } from "@/lib/theme";
import {
  defaultRoot,
  loadSettings,
  saveExport,
  saveSettings,
  seamConfig,
  seamDetect,
  seamMeasure,
  saveSeamConfig,
  type SeamProbeDto,
  type SeamConfigDto,
  type SlideInfo,
} from "@/lib/ipc";
import { tableIsEmpty } from "@/lib/seam";
import { formatUm, niceScaleBar, screenToLayer0, type Viewport } from "@/lib/coords";
import type { Pt, Tool } from "@/lib/types";
import { cn } from "@/lib/utils";

interface ToastState {
  title: string;
  desc?: string;
  variant?: "default" | "success" | "error" | "info";
}

/** Annotation ink that stays readable on the current theme's canvas. */
const ACCENT_INK = { light: "#a8861b", dark: "#c9a227" } as const;

export default function App() {
  const [root, setRoot] = useState(() => localStorage.getItem("tt.root") || "");
  const { slides, loading, error, reload } = useSlides(root);
  const [activeId, setActiveId] = useState<string | null>(null);
  const { info } = useSlideInfo(activeId);
  const [rightId, setRightId] = useState<string | null>(null);
  const { info: rightInfo } = useSlideInfo(rightId);
  const annotations = useAnnotations(activeId);
  const { choice, resolved, setTheme, toggle } = useTheme();

  const [maximized, setMaximized] = useState(false);
  const [tool, setTool] = useState<Tool>("pan");
  const [dual, setDual] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showStatus, setShowStatus] = useState(true);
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
  const [seamCfg, setSeamCfg] = useState<SeamConfigDto>({ mode: "auto", tables: {} });
  const [seamAll, setSeamAll] = useState<{ done: number; total: number } | null>(null);
  /** slide id whose background measurement is running */
  const [autoBusy, setAutoBusy] = useState<string | null>(null);
  /** slides already measured in this session, so we do not repeat it */
  const analyzedRef = useRef<Set<string>>(new Set());
  /** crosshair mode: click a tile boundary to add it by hand */
  const [seamPick, setSeamPick] = useState(false);
  const [probe, setProbe] = useState<{ p: SeamProbeDto | null; at: { x: number; y: number } } | null>(null);
  const [seamHistory, setSeamHistory] = useState<SeamConfigDto[]>([]);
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

  const toastMsg = (t: ToastState) => setToast(t);
  const accentInk = ACCENT_INK[resolved];

  /* --------------------------------------------------------------- seams */

  useEffect(() => {
    void seamConfig()
      .then((c) => {
        // Before v2 the switch defaulted to "off" and nobody chose it, so an
        // old "off" must not keep the new automatic correction disabled.
        const legacy = (c.cfg_v ?? 0) < 2;
        const next = {
          ...c,
          mode: legacy ? "auto" : c.mode || "auto",
          tables: c.tables || {},
          cfg_v: 2,
        };
        setSeamCfg(next);
        if (legacy) void saveSeamConfig(next).catch(() => undefined);
      })
      .catch(() => undefined);
  }, []);

  const levelBias = quality === "ultra" ? 8 : quality === "high" ? 1 : 0;
  const seamLevel = status.level;
  // one table per slide, keyed in layer-0 tiles - every level derives from it
  const seamTable = useMemo(() => {
    if (seamCfg.mode !== "auto" || !info) return null;
    return seamCfg.tables[info.id] ?? null;
  }, [seamCfg, info]);
  const seamEnabled = seamCfg.mode === "auto";
  const seamAnalyzing = !!info && autoBusy === info.id;
  const seamHits = seamTable
    ? Object.keys(seamTable.rows0 ?? {}).length + Object.keys(seamTable.cols0 ?? {}).length
    : 0;

  const persistSeams = useCallback(async (next: SeamConfigDto) => {
    setSeamCfg(next);
    try {
      await saveSeamConfig(next);
    } catch (e) {
      toastMsg({ title: "配置保存失败", desc: String(e), variant: "error" });
    }
  }, []);

  /** Apply a config change and write it through to disk. */
  const commitSeam = useCallback((fn: (prev: SeamConfigDto) => SeamConfigDto) => {
    setSeamCfg((prev) => {
      const next = fn(prev);
      void saveSeamConfig(next).catch(() => undefined);
      return next;
    });
  }, []);

  /**
   * Opening a slide that has no stored table measures it in the background.
   * The image is already on screen and stays interactive; only measuring is
   * held back until the geometry is known, because a measurement taken on the
   * uncorrected grid would be 36 um too long and would look perfectly normal.
   */
  useEffect(() => {
    if (!info || seamCfg.mode !== "auto") return;
    const id = info.id;
    // a table from an older layout is ignored: it only covered the seams that
    // happened to carry tissue, which leaves the grid inconsistent
    if ((seamCfg.tables[id]?.v ?? 0) >= 3 || analyzedRef.current.has(id)) return;
    analyzedRef.current.add(id);
    setAutoBusy(id);
    void seamDetect(id, 0)
      .then((t) => {
        const hits = Object.keys(t.rows0).length + Object.keys(t.cols0).length;
        commitSeam((prev) => ({
          ...prev,
          tables: { ...prev.tables, [id]: { ...t, hits } },
        }));
        if (hits > 0) {
          toastMsg({
            title: `已自动校正 ${hits} 处接缝`,
            desc: `每处约 ${Math.round(t.u_row || t.u_col)} px（L0 像素）· 本切片下次打开不再分析`,
            variant: "success",
          });
        }
      })
      .catch(() => undefined)
      .finally(() => setAutoBusy((cur) => (cur === id ? null : cur)));
  }, [info, seamCfg.mode, seamCfg.tables, commitSeam]);

  const writeTable = useCallback(
    (fn: (t: import("@/lib/ipc").SeamTableDto) => import("@/lib/ipc").SeamTableDto | null) => {
      if (!info) return;
      setSeamCfg((prev) => {
        const cur =
          prev.tables[info.id] ??
          ({ rows0: {}, cols0: {}, tested: 0, hits: 0, u_row: 0, u_col: 0, level: 0, divisions: 0, v: 2 } as const);
        const next = fn({ ...cur });
        const tables = { ...prev.tables };
        if (next) tables[info.id] = next;
        else delete tables[info.id];
        const cfg = { ...prev, tables };
        void saveSeamConfig(cfg).catch(() => undefined);
        return cfg;
      });
    },
    [info],
  );

  /** Manual re-measurement of the current slide (rarely needed). */
  const onSeamDetect = useCallback(async () => {
    if (!info || seamBusy) return;
    setSeamBusy(true);
    try {
      const t = await seamDetect(info.id, 0);
      const prev = seamCfg.tables[info.id];
      const rows0 = { ...t.rows0 };
      const cols0 = { ...t.cols0 };
      // hand-added seams survive a re-measurement
      for (const k of prev?.manual_rows0 ?? []) {
        const v = prev?.rows0?.[String(k)];
        if (v != null) rows0[String(k)] = v;
      }
      for (const k of prev?.manual_cols0 ?? []) {
        const v = prev?.cols0?.[String(k)];
        if (v != null) cols0[String(k)] = v;
      }
      const next = { ...t, rows0, cols0, hits: Object.keys(rows0).length + Object.keys(cols0).length };
      commitSeam((p2) => ({ ...p2, tables: { ...p2.tables, [info.id]: next } }));
      toastMsg({
        title: next.hits > 0 ? `已重新校正 ${next.hits} 处接缝` : "这张切片没有检测到接缝",
        desc: next.hits > 0 ? `重复量约 ${t.u_row || t.u_col} px（L0 像素）` : "可能不是 MIRAX 扫描，或本来就没有重叠",
        variant: next.hits > 0 ? "success" : "info",
      });
    } catch (e) {
      toastMsg({ title: "分析失败", desc: String(e), variant: "error" });
    } finally {
      setSeamBusy(false);
    }
  }, [info, seamBusy, seamCfg, commitSeam]);

  /** Measure every slide in the folder that has not been measured yet. */
  const onSeamApplyAll = useCallback(async () => {
    if (seamAll || seamBusy || slides.length === 0) return;
    setSeamAll({ done: 0, total: slides.length });
    const tables = { ...seamCfg.tables };
    let hitSlides = 0;
    for (let i = 0; i < slides.length; i++) {
      const s = slides[i];
      try {
        if (!tables[s.id]) {
          const t = await seamDetect(s.id, 0);
          const hits = Object.keys(t.rows0).length + Object.keys(t.cols0).length;
          tables[s.id] = { ...t, hits };
          if (hits > 0) hitSlides += 1;
        } else if ((tables[s.id].hits ?? 0) > 0) {
          hitSlides += 1;
        }
      } catch {
        /* one broken slide must not abort the sweep */
      }
      setSeamAll({ done: i + 1, total: slides.length });
    }
    await persistSeams({ ...seamCfg, tables });
    setSeamAll(null);
    toastMsg({
      title: `已分析 ${slides.length} 例`,
      desc: `${hitSlides} 例存在照片重叠，已全部应用校正`,
      variant: "success",
    });
  }, [seamAll, seamBusy, slides, seamCfg, persistSeams]);

  const pushHistory = useCallback(() => {
    setSeamHistory((h) => [...h.slice(-19), seamCfg]);
  }, [seamCfg]);

  const onSeamUndo = useCallback(() => {
    setSeamHistory((h) => {
      if (h.length === 0) return h;
      const prev = h[h.length - 1];
      void saveSeamConfig(prev).catch(() => undefined);
      setSeamCfg(prev);
      return h.slice(0, -1);
    });
  }, []);

  /** click on a boundary -> measure that one seam, then ask */
  const onSeamPickAt = useCallback(
    async (axis: "row" | "col", index: number, level: number, at: { x: number; y: number }) => {
      if (!info) return;
      const fallback = axis === "row" ? (seamCfg.tables[info.id]?.u_row ?? 0) : (seamCfg.tables[info.id]?.u_col ?? 0);
      setProbe({ p: null, at });
      try {
        const p = await seamMeasure(info.id, level, axis, index, fallback);
        setProbe({ p, at });
      } catch (e) {
        setProbe(null);
        toastMsg({ title: "测量失败", desc: String(e), variant: "error" });
      }
    },
    [info, seamCfg],
  );

  const applyProbe = useCallback(() => {
    if (!probe?.p || !info || probe.p.u <= 0) return;
    const p = probe.p;
    pushHistory();
    setSeamCfg((prev) => {
      const cur =
        prev.tables[info.id] ??
        ({ rows0: {}, cols0: {}, tested: 0, hits: 0, u_row: 0, u_col: 0, level: 0, divisions: 0, v: 2 } as const);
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
      const next = {
        ...cur,
        rows0,
        cols0,
        manual_rows0: [...mr],
        manual_cols0: [...mc],
        hits: Object.keys(rows0).length + Object.keys(cols0).length,
      };
      const cfg = { ...prev, mode: "auto", tables: { ...prev.tables, [info.id]: next } };
      void saveSeamConfig(cfg).catch(() => undefined);
      return cfg;
    });
    setProbe(null);
    toastMsg({
      title: `已加入 ${p.axis === "row" ? "行" : "列"} ${p.index0}`,
      desc: `收 ${p.u} px${info ? ` · ${((p.u * info.mpp) / 1).toFixed(1)} µm` : ""}，可撤销`,
      variant: "success",
    });
  }, [probe, info, pushHistory]);

  /**
   * Adopting a suspect entry does not apply it blindly: it runs the same
   * single-seam measurement the crosshair tool uses, so the user sees the
   * before/after numbers before anything is cropped.
   */
  const onSeamAdopt = useCallback(
    (axis: "row" | "col", index0: number) => {
      const step = 1 << seamLevel;
      const idx = Math.round((index0 + 1) / step) - 1;
      if (idx < 0) return;
      const at = { x: Math.max(40, (view.size.w || 960) - 372), y: 168 };
      void onSeamPickAt(axis, idx, seamLevel, at);
    },
    [onSeamPickAt, seamLevel, view.size.w],
  );

  const onSeamToggle = useCallback(
    (on: boolean) => {
      void persistSeams({ ...seamCfg, mode: on ? "auto" : "off" });
    },
    [seamCfg, persistSeams],
  );

  // Tell the user what was applied and by how much - silently changing pixels
  // is worse than one short toast.
  useEffect(() => {
    if (!info) return;
    const t = seamCfg.tables[info.id];
    if (!t) return;
    const hits = Object.keys(t.rows0 ?? {}).length + Object.keys(t.cols0 ?? {}).length;
    if (hits === 0 || !t.u_row && !t.u_col) return;
    const u = t.u_row || t.u_col;
    toastMsg({
      title: `已应用接缝校正（${hits} 处）`,
      desc: `行 ${t.u_row} px / 列 ${t.u_col} px，约 ${(u * (info.mpp || 0)).toFixed(1)} µm · 状态栏可查看或关闭`,
      variant: "info",
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info?.id]);



  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setProbe(null);
        setSeamPick(false);
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && seamHistory.length > 0) {
        e.preventDefault();
        onSeamUndo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [seamHistory.length, onSeamUndo]);

  /* ------------------------------------------------------------- window */

  useEffect(() => {
    const win = getCurrentWindow();
    const sync = () => void win.isMaximized().then(setMaximized);
    sync();
    let un: (() => void) | undefined;
    void win.onResized(sync).then((f) => (un = f));
    return () => un?.();
  }, []);

  /* ----------------------------------------------------------- settings */

  useEffect(() => {
    void loadSettings()
      .then(async (s) => {
        if (s.root) setRoot(s.root);
        else if (!localStorage.getItem("tt.root")) {
          const d = await defaultRoot();
          if (d) setRoot(d);
        }
        if (s.cache_mb) setCacheMb(s.cache_mb);
        if (s.default_zoom) setDefaultZoom(s.default_zoom);
        if (s.quality) setQuality(s.quality);
        if (s.theme === "light" || s.theme === "dark" || s.theme === "system") {
          setTheme(s.theme);
        }
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (root) localStorage.setItem("tt.root", root);
    tileCache.clear();
  }, [root]);

  useEffect(() => {
    tileCache.setBudget(cacheMb * 1024 * 1024);
  }, [cacheMb]);

  useEffect(() => {
    if (!root) return;
    const t = window.setTimeout(() => {
      void saveSettings({
        root,
        cache_mb: cacheMb,
        default_zoom: defaultZoom,
        theme: choice,
        quality,
      });
    }, 500);
    return () => window.clearTimeout(t);
  }, [root, cacheMb, defaultZoom, choice, quality]);

  useEffect(() => {
    const t = window.setInterval(() => {
      const s = tileCache.stats();
      setCacheStats({ rate: s.rate, bytes: s.bytes });
    }, 1000);
    return () => window.clearInterval(t);
  }, []);

  /* ------------------------------------------------------------ loading */

  useEffect(() => {
    if (slides.length === 0) {
      setActiveId(null);
      return;
    }
    if (!activeId || !slides.some((s) => s.id === activeId)) {
      setActiveId(slides[0].id);
      setRightId(slides[1]?.id ?? slides[0].id);
    }
  }, [slides, activeId]);

  useEffect(() => {
    setTool("pan");
    setSelectedId(null);
    if (!info) return;
    const t = window.setTimeout(() => {
      if (defaultZoom === "actual") leftRef.current?.actualSize();
      else leftRef.current?.fit();
    }, 40);
    return () => window.clearTimeout(t);
  }, [info?.id, defaultZoom]);

  /* --------------------------------------------------------------- view */

  const handleView = useCallback(
    (vp: Viewport, size: { w: number; h: number }) => {
      setView({ vp, size });
      if (dual && rightRef.current && rightInfoRef.current && infoRef.current) {
        const cx = (size.w / 2 - vp.tx) / vp.scale;
        const cy = (size.h / 2 - vp.ty) / vp.scale;
        const nx = cx / infoRef.current.width;
        const ny = cy / infoRef.current.height;
        const rs = rightRef.current.getSize();
        const ri = rightInfoRef.current;
        rightRef.current.setViewport({
          scale: vp.scale,
          tx: rs.w / 2 - nx * ri.width * vp.scale,
          ty: rs.h / 2 - ny * ri.height * vp.scale,
        });
      }
    },
    [dual],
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
    async (rect: { x: number; y: number; w: number; h: number } | null) => {
      const v = leftRef.current;
      if (!v || !info) return;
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
        if (!blob) return;
        const lvl = status.level;
        const cx = r ? Math.round(r.x) : Math.max(0, Math.round(status.x));
        const cy = r ? Math.round(r.y) : Math.max(0, Math.round(status.y));
        const base = `${[info.case_no, info.tooth, info.site]
          .filter((s) => !!s)
          .join("-") || "slide"}_L${lvl}_${cx}_${cy}`;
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
        toastMsg({ title: "导出失败", desc: String(e), variant: "error" });
      } finally {
        setBusy(false);
      }
    },
    [info, status.level, status.x, status.y],
  );

  const onShot = (mode: "view" | "rect") => {
    if (mode === "view") void doExport(null);
    else {
      setMarqueeMode(true);
      setMarquee(null);
    }
  };

  /* ---------------------------------------------------------- annotate */

  const submitText = () => {
    const val = textVal.trim();
    if (val && textDlg?.id) {
      annotations.patch(textDlg.id, { text: val });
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

  /* ------------------------------------------------------------ hotkeys */

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      const mod = e.ctrlKey || e.metaKey;

      /* ---- modifier combinations (browser defaults are hijacked) ---- */
      if (mod) {
        switch (e.key.toLowerCase()) {
          case "z":
            e.preventDefault();
            if (e.shiftKey) annotations.redo();
            else annotations.undo();
            setSelectedId(null);
            return;
          case "y":
            e.preventDefault();
            annotations.redo();
            setSelectedId(null);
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
        /* tools */
        case "m":
        case "M":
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
        case "Escape":
          setMarqueeMode(false);
          setMarquee(null);
          setTextDlg(null);
          setSettingsOpen(false);
          setSelectedId(null);
          setTool("pan");
          leftRef.current?.cancel();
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
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [annotations, selectedId, onShot]);

  /* ------------------------------------------------------------- render */

  const pickRoot = async () => {
    const dir = await open({ directory: true, multiple: false, title: "选择 MIRAX 数据目录" });
    if (typeof dir === "string") {
      setRoot(dir);
      setActiveId(null);
    }
  };

  const bar = useMemo(
    () => (info && view.size.w > 0 ? niceScaleBar(view.vp.scale, info.mpp) : null),
    [info, view],
  );

  const leftLevels = useMemo(() => info?.levels.map((l) => l.level) ?? [], [info]);
  const rightLevels = useMemo(() => rightInfo?.levels.map((l) => l.level) ?? [], [rightInfo]);

  const rightOptions = slides.map((s) => ({
    value: s.id,
    label: [s.case_no, s.tooth, s.site].filter((x) => !!x).join(" · "),
  }));

  return (
    <div className={`win-shell${maximized ? " maximized" : ""}`}>
      <div className="win-card">
        <TitleBar
          title="TT SlideViewer"
          subtitle={info?.name}
          maximized={maximized}
          theme={resolved}
          onToggleTheme={toggle}
        />

        <div className="flex min-h-0 flex-1">
          <SlideList
            slides={slides}
            activeId={activeId}
            root={root}
            loading={loading}
            onSelect={setActiveId}
            onPickRoot={pickRoot}
            onOpenSettings={() => setSettingsOpen(true)}
            onReload={() => void reload()}
          />

          <main className="relative flex min-w-0 flex-1 flex-col">
            <div className="relative min-h-0 flex-1 overflow-hidden bg-background">
              {dual ? (
                <SplitPane
                  left={
                    <div className="relative h-full w-full">
                      {info && (
                        <ViewerCanvas
                          key={`L-${info.id}`}
                          ref={leftRef}
                          slideId={info.id}
                          levels={leftLevels}
                          mpp={info.mpp}
                          bbox={info.bbox}
                          canvasW={info.width}
                          canvasH={info.height}
                          seamTable={seamTable}
                          levelBias={levelBias}
                          seamPick={seamPick}
                          onSeamPick={(axis, idx, lvl, at) => void onSeamPickAt(axis, idx, lvl, at)}
                          tool={tool}
                          measureMode={tool === "measure"}
                          annotations={annotations.list}
                          color={accentInk}
                          selectedId={selectedId}
                          onStatus={setStatus}
                          onView={handleView}
                          onAddAnnotation={annotations.add}
                          onUpdateAnnotation={annotations.patch}
                          onRemoveAnnotation={annotations.remove}
                          onSelect={setSelectedId}
                          onTextRequest={(p) => {
                            setTextDlg({ at: p });
                            setTextVal("");
                          }}
                          onEditText={(id) => {
                            const a = annotations.list.find((x) => x.id === id);
                            setTextDlg({ id });
                            setTextVal(a?.text ?? "");
                          }}
                        />
                      )}
                    </div>
                  }
                  right={
                    <div className="relative h-full w-full border-l border-border">
                      {rightInfo && (
                        <ViewerCanvas
                          key={`R-${rightInfo.id}`}
                          ref={rightRef}
                          slideId={rightInfo.id}
                          levels={rightLevels}
                          mpp={rightInfo.mpp}
                          bbox={rightInfo.bbox}
                          canvasW={rightInfo.width}
                          canvasH={rightInfo.height}
                          seamTable={null}
                          tool={tool}
                          measureMode={false}
                          annotations={[]}
                          color={accentInk}
                          selectedId={null}
                          onStatus={() => undefined}
                          onView={() => undefined}
                          onAddAnnotation={() => undefined}
                          onUpdateAnnotation={() => undefined}
                          onRemoveAnnotation={() => undefined}
                          onSelect={() => undefined}
                          onTextRequest={() => undefined}
                          onEditText={() => undefined}
                        />
                      )}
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
                  {info ? (
                    <ViewerCanvas
                      key={info.id}
                      ref={leftRef}
                      slideId={info.id}
                      levels={leftLevels}
                      mpp={info.mpp}
                      bbox={info.bbox}
                      canvasW={info.width}
                      canvasH={info.height}
                          seamTable={seamTable}
                          levelBias={levelBias}
                          seamPick={seamPick}
                          onSeamPick={(axis, idx, lvl, at) => void onSeamPickAt(axis, idx, lvl, at)}
                      tool={tool}
                      measureMode={tool === "measure"}
                      annotations={annotations.list}
                      color={accentInk}
                      selectedId={selectedId}
                      onStatus={setStatus}
                      onView={handleView}
                      onAddAnnotation={annotations.add}
                      onUpdateAnnotation={annotations.patch}
                      onRemoveAnnotation={annotations.remove}
                      onSelect={setSelectedId}
                      onTextRequest={(p) => {
                        setTextDlg({ at: p });
                        setTextVal("");
                      }}
                      onEditText={(id) => {
                        const a = annotations.list.find((x) => x.id === id);
                        setTextDlg({ id });
                        setTextVal(a?.text ?? "");
                      }}
                    />
                  ) : (
                    <Welcome
                      loading={loading}
                      error={error}
                      onPickRoot={pickRoot}
                      onRetry={() => void reload()}
                      hasRoot={!!root}
                    />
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
                    measuring={tool === "measure"}
                    onTool={setTool}
                    onZoom={(f) => leftRef.current?.zoomBy(f)}
                    onFit={() => leftRef.current?.fit()}
                    onActual={() => leftRef.current?.actualSize()}
                    onShot={onShot}
                    dual={dual}
                    onDual={() => setDual((v) => !v)}
                    busy={busy}
                    seamAnalyzing={seamAnalyzing}
                  />
                  <SeamPanel
                    open={seamOpen}
                    onClose={() => setSeamOpen(false)}
                    enabled={seamEnabled}
                    onToggle={onSeamToggle}
                    level={seamLevel}
                    mpp={info ? info.mpp : 0}
                    measuredLevel={seamTable?.level ?? null}
                    table={seamTable}
                    analyzing={seamAnalyzing}
                    busy={seamBusy}
                    onDetect={() => void onSeamDetect()}
                    onClear={() => writeTable(() => null)}
                    onAdopt={onSeamAdopt}
                    picking={seamPick}
                    onTogglePick={() => {
                      setSeamPick((v) => !v);
                      setProbe(null);
                    }}
                    canUndo={seamHistory.length > 0}
                    onUndo={onSeamUndo}
                    onDrop={(axis, index) =>
                      writeTable((t) => {
                        const key = axis === "row" ? "rows0" : "cols0";
                        const next = { ...t, [key]: { ...t[key] } };
                        delete (next[key] as Record<string, number>)[String(index)];
                        return next;
                      })
                    }
                    onApplyAll={() => void onSeamApplyAll()}
                    allProgress={seamAll ? `分析中 ${seamAll.done}/${seamAll.total}…` : null}
                    slideCount={slides.length}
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
                            <span className="ml-1.5 font-normal text-tertiary">
                              在 L{probe.p.level} 测量
                            </span>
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
                          <div className="mt-1.5 text-[13px] font-medium tabular-nums">
                            收 {probe.p.u} px
                            {info && (
                              <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">
                                ≈ {(probe.p.u * info.mpp).toFixed(1)} µm
                              </span>
                            )}
                          </div>
                          <div className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">
                            接缝两侧差异{" "}
                            <span className="tabular-nums">{probe.p.ratio_before.toFixed(1)}</span> →{" "}
                            <span
                              className={cn(
                                "tabular-nums font-medium",
                                probe.p.verdict === "ok" ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400",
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
                          若你肉眼确认为重复，可在面板里手动填数值。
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
                      <div
                        className="h-[2px] bg-muted-foreground"
                        style={{ width: Math.round(bar.px) }}
                      />
                      <div className="text-[11px] tabnum text-muted-foreground">
                        {formatUm(bar.um)}
                      </div>
                    </div>
                  )}
                  {annotations.list.length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="absolute right-3 top-3 z-20 h-7 gap-1.5 px-2 text-[11px] backdrop-blur-[12px]"
                      leftIcon={<Trash2 size={12} strokeWidth={1.5} />}
                      onClick={annotations.clear}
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
        defaultZoom={defaultZoom}
        setDefaultZoom={setDefaultZoom}
        quality={quality}
        setQuality={setQuality}
        theme={choice}
        setTheme={setTheme}
        annotated={annotations.list.length}
      />

      <MorphingDialog
        open={!!textDlg}
        onClose={() => setTextDlg(null)}
        title={textDlg?.id ? "编辑文字标注" : "添加文字标注"}
        subtitle="生成后可拖动位置、调整字号与颜色"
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
        open={!!toast}
        onDismiss={() => setToast(null)}
        title={toast?.title ?? ""}
        description={toast?.desc}
        variant={toast?.variant ?? "default"}
        position="bottom-center"
        duration={4200}
      />
    </div>
  );
}

function Welcome({
  loading,
  error,
  hasRoot,
  onPickRoot,
  onRetry,
}: {
  loading: boolean;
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
          选择一个包含 MIRAX 病例文件夹的数据目录。目录将只读挂载，逐级读取 JPEG 瓦片。
        </div>
        {loading && (
          <div className="mt-4 flex items-center gap-2 text-xs text-tertiary">
            <Loader2 size={14} className="animate-spin" strokeWidth={1.5} /> 正在解析切片索引…
          </div>
        )}
        {error && <div className="mt-4 text-xs text-danger">{error}</div>}
        {!loading && hasRoot && !error && (
          <div className="mt-4 text-xs text-tertiary">
            该目录下没有找到可用的切片（需要 Index.dat）。
          </div>
        )}
        <div className="mt-6 flex flex-col gap-2">
          <Button
            variant="primary"
            size="lg"
            className="w-full justify-center text-[14px]"
            leftIcon={<FolderSearch size={17} strokeWidth={1.5} />}
            onClick={onPickRoot}
          >
            选择数据目录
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
