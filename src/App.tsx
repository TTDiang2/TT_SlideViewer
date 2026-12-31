import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Clock, FilePlus, FolderSearch, Loader2, Lock, RefreshCw, Trash2, Unlock } from "lucide-react";
import { TitleBar } from "@/components/TitleBar";
import { ResizeHandles } from "@/components/ResizeHandles";
import { SlideList } from "@/components/SlideList";
import { ViewerCanvas, type ViewerHandle, type ViewerStatus } from "@/components/ViewerCanvas";
import { Minimap } from "@/components/Minimap";
import { MagPresetBar, ToolBar } from "@/components/ToolBar";
import { StatusBar } from "@/components/StatusBar";
import { SettingsDialog } from "@/components/SettingsDialog";
import { ShortcutHelp } from "@/components/ShortcutHelp";
import { SlideMetaModal } from "@/components/SlideMetaModal";
import { ExportDialog, type ExportOptions as ExportDialogOptions } from "@/components/ExportDialog";
import { AnnotationPanel } from "@/components/AnnotationPanel";
import { AdjustmentsPopover } from "@/components/AdjustmentsPopover";
import { AutoCountPanel, type AutoCountParams } from "@/components/AutoCountPanel";
import { SplitPane } from "@/components/SplitPane";
import { VelocityToast } from "@/components/ui/VelocityToast";
import { SpringSelect } from "@/components/ui/SpringSelect";
import { MorphingDialog } from "@/components/ui/MorphingDialog";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Form";
import { useAnnotations, useSlideInfo, useSlides } from "@/hooks/useSlide";
import { useViews } from "@/hooks/useViews";
import { createToastQueue, type ToastState } from "@/lib/toastQueue";
import { SaveQueue } from "@/lib/saveQueue";
import { legacyIdsForSlide } from "@/lib/slideKey";
import { tileCache } from "@/lib/tileCache";
import { useTheme } from "@/lib/theme";
import { useI18n } from "@/lib/i18n";
import {
  defaultRoot,
  detectCells,
  loadSettings,
  openSlideFile,
  saveExport,
  saveSettings,
  saveTextExport,
  type CellDetectResult,
  type Settings,
  type SlideInfo,
  type SlideMeta,
} from "@/lib/ipc";
import {
  fitScale,
  formatUm,
  niceScaleBar,
  screenToLayer0,
  visibleLayer0,
  type Rect,
  type Viewport,
} from "@/lib/coords";
import {
  COUNT_CATEGORIES,
  DEFAULT_ADJUSTMENTS,
  colorForCategory,
  type Annotation,
  type CountCategory,
  type ImageAdjustments,
  type Pt,
  type Tool,
} from "@/lib/types";
import { annotationBounds, annotationMetrics, countSummary } from "@/lib/geometry";
import { annotationsToCsv, annotationsToGeoJson, geoJsonToAnnotations } from "@/lib/annotationIO";
import { cn } from "@/lib/utils";

/** Annotation ink that stays readable on the current theme's canvas. */
const ACCENT_INK = { light: "#8f7214", dark: "#c9a227" } as const;

/** Upper zoom limit: 8 screen px per layer-0 px. */
const MAX_SCALE = 8;

/** Extensions the backend can open through open_slide_file. */
const SLIDE_EXTENSIONS = ["mrxs", "svs", "ndpi", "scn", "bif", "vms", "vmu", "tif", "tiff", "svslide"];
const SLIDE_EXT_RE = /\.(mrxs|svs|ndpi|scn|bif|vms|vmu|tif|tiff|svslide)$/i;
const RECENT_KEY = "tt-slideviewer:recent";

function isSlideFile(path: string): boolean {
  return SLIDE_EXT_RE.test(path);
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function readRecent(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === "string").slice(0, 8);
  } catch {
    return [];
  }
}

type Side = "L" | "R";

interface Registration {
  dx: number;
  dy: number;
  scaleRatio: number;
  angleDelta: number;
}

const noop = () => undefined;

const DEFAULT_AUTO_COUNT_PARAMS: AutoCountParams = {
  stain: "he",
  sensitivity: 0.5,
  min_diameter_um: 3.5,
  max_diameter_um: 18.0,
  split_strength: 0.5,
  dab_threshold: 0.35,
};

interface AutoCountState {
  side: Side;
  slideId: string;
  slideKey: string;
  roiId: string;
  roiLabel: string;
  polygon: [number, number][];
}

/** ROI outline in layer-0 pixels; rects become 4 corners, polygons pass through. */
function polygonForAnnotation(a: Annotation): [number, number][] | null {
  if (a.type === "rect" && a.points.length >= 2) {
    const [p, q] = a.points;
    const x0 = Math.min(p.x, q.x);
    const x1 = Math.max(p.x, q.x);
    const y0 = Math.min(p.y, q.y);
    const y1 = Math.max(p.y, q.y);
    if (x1 - x0 <= 0 || y1 - y0 <= 0) return null;
    return [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ];
  }
  if (a.type === "polygon" && a.points.length >= 3) {
    return a.points.map((p) => [p.x, p.y]);
  }
  return null;
}

export default function App() {
  const { t, L, langPref, setLangPref } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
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
  /** pane that receives toolbar / keyboard / panel actions while split */
  const [focusedSide, setFocusedSide] = useState<Side>("L");
  /** dual-pane registration link: locked keeps slide-space alignment while moving */
  const [dualLocked, setDualLocked] = useState(false);
  const [registration, setRegistration] = useState<Registration | null>(null);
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
  const [rightStatus, setRightStatus] = useState<ViewerStatus>({ level: 0, scale: 1, x: 0, y: 0 });
  const [view, setView] = useState<{ vp: Viewport; size: { w: number; h: number } }>({
    vp: { scale: 0.01, tx: 0, ty: 0 },
    size: { w: 0, h: 0 },
  });
  const [rightView, setRightView] = useState<{ vp: Viewport; size: { w: number; h: number } }>({
    vp: { scale: 0.01, tx: 0, ty: 0 },
    size: { w: 0, h: 0 },
  });
  const [adjustmentsBySide, setAdjustmentsBySide] = useState<Record<Side, ImageAdjustments>>({
    L: { ...DEFAULT_ADJUSTMENTS },
    R: { ...DEFAULT_ADJUSTMENTS },
  });
  const [cacheStats, setCacheStats] = useState({ rate: 0, bytes: 0 });
  const [toast, setToast] = useState<ToastState | null>(null);
  const [busy, setBusy] = useState(false);
  const [textDlg, setTextDlg] = useState<{ side: Side; id?: string; at?: Pt } | null>(null);
  const [textVal, setTextVal] = useState("");
  const [selectedBySide, setSelectedBySide] = useState<Record<Side, string | null>>({ L: null, R: null });
  const [marqueeMode, setMarqueeMode] = useState(false);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  /** layer-0 rectangle of the last marquee drag (exact, captured when drawn) */
  const [marqueeL0, setMarqueeL0] = useState<Rect | null>(null);
  /** single files opened outside the data root */
  const [extraSlides, setExtraSlides] = useState<SlideMeta[]>([]);
  const [recent, setRecent] = useState<string[]>(() => readRecent());
  const [dragOver, setDragOver] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [allHidden, setAllHidden] = useState(false);
  const [countCategory, setCountCategory] = useState<CountCategory>(COUNT_CATEGORIES[0]);
  const [autoCount, setAutoCount] = useState<AutoCountState | null>(null);
  const [autoCountParams, setAutoCountParams] = useState<AutoCountParams>({
    ...DEFAULT_AUTO_COUNT_PARAMS,
  });
  const [autoCountResult, setAutoCountResult] = useState<CellDetectResult | null>(null);
  const [autoCountLoading, setAutoCountLoading] = useState(false);
  const [autoCountError, setAutoCountError] = useState<string | null>(null);
  const [autoCountDrawMode, setAutoCountDrawMode] = useState(false);
  const autoCountReqRef = useRef(0);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportInitialScope, setExportInitialScope] = useState<"view" | "marquee">("view");
  const importInputRef = useRef<HTMLInputElement>(null);

  /** directory slides plus single-opened files, deduplicated by id (extras first). */
  const allSlides = useMemo(() => {
    const seen = new Set<string>();
    const out: SlideMeta[] = [];
    for (const s of [...extraSlides, ...slides]) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      out.push(s);
    }
    return out;
  }, [extraSlides, slides]);

  const leftRef = useRef<ViewerHandle>(null);
  const rightRef = useRef<ViewerHandle>(null);
  const infoRef = useRef<SlideInfo | null>(null);
  const rightInfoRef = useRef<SlideInfo | null>(null);
  infoRef.current = info;
  rightInfoRef.current = rightInfo;
  const spaceHeld = useRef(false);
  /** per-side timestamp until which echoed onView from a programmatic move is ignored */
  const guardRef = useRef<Record<Side, number>>({ L: 0, R: 0 });
  const dualRef = useRef(dual);
  dualRef.current = dual;
  const lockedRef = useRef(dualLocked);
  lockedRef.current = dualLocked;
  const registrationRef = useRef<Registration | null>(registration);
  registrationRef.current = registration;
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

  const settingsQueueRef = useRef<SaveQueue<Settings> | null>(null);
  if (!settingsQueueRef.current) {
    settingsQueueRef.current = new SaveQueue<Settings>(
      async (settings) => {
        await saveSettings(settings);
      },
      {
        debounceMs: 500,
        onError: (e) => toastError(`${tRef.current("toast.settingsSaveFailed")}${String(e)}`),
      },
    );
  }
  const settingsQueue = settingsQueueRef.current;

  useEffect(() => {
    const onLeave = () => void settingsQueue.flush();
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("beforeunload", onLeave);
      void settingsQueue.flush();
    };
  }, [settingsQueue]);

  /* ------------------------------------------------------------ history */

  // Only trust info that belongs to the current active slide (F1).
  const activeKey = info && info.id === activeId ? info.key : null;
  const rightKey = rightInfo && rightInfo.id === rightId ? rightInfo.key : null;
  const annotations = useAnnotations(activeKey, { onError: toastError, onEdit: noop }, rightKey);

  const keyOf = (side: Side) => (side === "L" ? activeKey : rightKey);
  const metaOf = (side: Side): SlideInfo | null =>
    side === "L" ? (info && info.id === activeId ? info : null) : rightInfo && rightInfo.id === rightId ? rightInfo : null;
  const statusOf = (side: Side): ViewerStatus => (side === "L" ? status : rightStatus);
  const viewerFor = (side: Side): ViewerHandle | null => (side === "L" ? leftRef.current : rightRef.current);

  const selectedId = selectedBySide[focusedSide];
  const selectForSide = (side: Side, id: string | null) =>
    setSelectedBySide((prev) => (prev[side] === id ? prev : { ...prev, [side]: id }));
  const setSelectedId = (id: string | null) => selectForSide(focusedSide, id);

  /* ------------------------------------------------------- ROI auto count */

  const closeAutoCount = useCallback(() => {
    autoCountReqRef.current += 1;
    setAutoCount(null);
    setAutoCountResult(null);
    setAutoCountError(null);
    setAutoCountLoading(false);
  }, []);

  const startAutoCountForAnnotation = (side: Side, id: string) => {
    const key = keyOf(side);
    const meta = metaOf(side);
    if (!key || !meta) return;
    const a = annotations.getList(key).find((x) => x.id === id);
    if (!a) return;
    const polygon = polygonForAnnotation(a);
    if (!polygon) return;
    const label = (a.label || a.text || "").trim();
    autoCountReqRef.current += 1;
    setAutoCountDrawMode(false);
    setAutoCountResult(null);
    setAutoCountError(null);
    setAutoCount({
      side,
      slideId: meta.id,
      slideKey: key,
      roiId: a.id,
      roiLabel: label || (a.type === "rect" ? L("矩形 ROI", "Rectangle ROI") : L("多边形 ROI", "Polygon ROI")),
      polygon,
    });
    setTool("pan");
  };

  const startAutoCountRoiDraw = () => {
    autoCountReqRef.current += 1;
    setAutoCount(null);
    setAutoCountResult(null);
    setAutoCountError(null);
    setAutoCountLoading(false);
    setAutoCountDrawMode(true);
    setTool("rect");
    selectForSide(focusedSide, null);
    toastMsg({ title: t("toast.autoCountRoiPrompt"), variant: "info", duration: 3000 });
  };

  const addAnnotationFor = (side: Side, a: Omit<Annotation, "id">): Annotation | undefined => {
    const key = keyOf(side);
    const meta = metaOf(side);
    const made = annotations.addFor(key, a);
    if (made && autoCountDrawMode && a.type === "rect" && key && meta) {
      const polygon = polygonForAnnotation(made);
      setAutoCountDrawMode(false);
      setTool("pan");
      if (polygon) {
        autoCountReqRef.current += 1;
        setAutoCountResult(null);
        setAutoCountError(null);
        setAutoCount({
          side,
          slideId: meta.id,
          slideKey: key,
          roiId: made.id,
          roiLabel: L("框选 ROI", "Marquee ROI"),
          polygon,
        });
      }
    }
    return made;
  };

  const applyAutoCount = () => {
    if (!autoCount || !autoCountResult || autoCountResult.cells.length === 0) return;
    const items: Omit<Annotation, "id">[] = autoCountResult.cells.map((c) => ({
      type: "count",
      points: [{ x: c.x, y: c.y }],
      category: c.category,
      color: colorForCategory(c.category),
      slide: autoCount.slideId,
      level: autoCountResult.level_used,
    }));
    annotations.addManyFor(autoCount.slideKey, items);
    toastMsg({
      title: t("toast.autoCountApplied", {
        n: items.length,
        density: Math.round(autoCountResult.density_per_mm2),
      }),
      variant: "success",
      duration: 6000,
    });
    closeAutoCount();
    setTool("pan");
  };

  const focusedInfo = focusedSide === "L" ? info : rightInfo;
  const focusedStatus = statusOf(focusedSide);
  const focusedView = focusedSide === "L" ? view : rightView;
  const focusedKey = keyOf(focusedSide);
  const focusedList = annotations.getList(focusedKey);
  const focusedViewer = () => viewerFor(focusedSide);

  const undo = () => {
    const side = focusedSide;
    if (annotations.undoFor(keyOf(side))) selectForSide(side, null);
  };

  const redo = () => {
    annotations.redoFor(keyOf(focusedSide));
  };

  const toggleDual = () => {
    if (dual) {
      setDual(false);
      setFocusedSide("L");
      setDualLocked(false);
      setRegistration(null);
      registrationRef.current = null;
    } else {
      setDual(true);
    }
  };

  // Reset the link when the right-hand slide changes.
  useEffect(() => {
    setDualLocked(false);
    setRegistration(null);
    registrationRef.current = null;
    setSelectedBySide((prev) => (prev.R === null ? prev : { ...prev, R: null }));
  }, [rightId]);

  // Live preview: debounce detector calls while sliders move; ignore stale responses.
  useEffect(() => {
    const reqId = ++autoCountReqRef.current;
    if (!autoCount) {
      setAutoCountResult(null);
      setAutoCountError(null);
      setAutoCountLoading(false);
      return;
    }
    setAutoCountLoading(true);
    setAutoCountError(null);
    const timer = window.setTimeout(() => {
      detectCells(autoCount.slideId, { ...autoCountParams, polygon: autoCount.polygon })
        .then((res) => {
          if (reqId !== autoCountReqRef.current) return;
          setAutoCountResult(res);
          setAutoCountLoading(false);
        })
        .catch((e) => {
          if (reqId !== autoCountReqRef.current) return;
          setAutoCountResult(null);
          setAutoCountError(String(e));
          setAutoCountLoading(false);
        });
    }, 160);
    return () => window.clearTimeout(timer);
  }, [autoCount, autoCountParams]);

  // Close the panel if its ROI's slide leaves the pane.
  useEffect(() => {
    if (!autoCount) return;
    const stillThere =
      autoCount.side === "L" ? autoCount.slideKey === activeKey : autoCount.slideKey === rightKey;
    if (!stillThere) {
      closeAutoCount();
      setAutoCountDrawMode(false);
    }
  }, [activeKey, rightKey, autoCount, closeAutoCount]);

  // The one-click ROI draw mode is tightly coupled to the rect tool.
  useEffect(() => {
    if (autoCountDrawMode && tool !== "rect") setAutoCountDrawMode(false);
  }, [tool, autoCountDrawMode]);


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
        if (s.lang === "system" || s.lang === "zh" || s.lang === "en") setLangPref(s.lang);
        if (r.recovered_from) {
          toastError(tRef.current("toast.settingsCorrupt", { path: r.recovered_from }));
        }
      })
      .catch((e) => toastError(`${tRef.current("toast.settingsReadFailed")}${String(e)}`))
      .finally(() => setBooted(true));
  }, [setTheme, setLangPref, toastError]);

  useEffect(() => {
    if (!booted) return;
    settingsQueue.schedule({
      root,
      cache_mb: cacheMb,
      default_zoom: defaultZoom,
      theme: choice,
      quality,
      show_status: showStatus,
      show_cache: showCache,
      lang: langPref,
    });
  }, [booted, root, cacheMb, defaultZoom, choice, quality, showStatus, showCache, langPref, settingsQueue]);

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
    if (allSlides.length === 0) {
      setActiveId(null);
      return;
    }
    if (!activeId || !allSlides.some((s) => s.id === activeId)) {
      setActiveId(allSlides[0].id);
      setRightId(allSlides[1]?.id ?? allSlides[0].id);
    }
  }, [allSlides, loaded, activeId]);

  // Move data stored under legacy path-based keys onto the stable slide key.
  useEffect(() => {
    if (!info || info.id !== activeId) return;
    const legacy = legacyIdsForSlide(info);
    views.migrateKey(info.key, legacy);
    if (annotations.loaded) annotations.migrateKey(info.key, legacy);
  }, [info, activeId, views.ready, views.migrateKey, annotations.loaded, annotations.migrateKey]);

  useEffect(() => {
    setTool("pan");
    setSelectedBySide({ L: null, R: null });
    setAllHidden(false);
    closeAutoCount();
    setAutoCountDrawMode(false);
    if (!info || info.id !== activeId) return;
    // With "last", wait until views.json has loaded so a slow load doesn't
    // overwrite the remembered position with a fit view.
    if (defaultZoom === "last" && !views.ready) return;
    const mem = defaultZoom === "last" ? views.get(info.key) : undefined;
    const t = window.setTimeout(() => {
      const v = leftRef.current;
      if (!v) return;
      if (mem && Number.isFinite(mem.cx) && Number.isFinite(mem.cy) && mem.scale > 0) {
        v.setCenter({ x: mem.cx, y: mem.cy }, Math.min(mem.scale, MAX_SCALE));
      } else if (defaultZoom === "actual") v.actualSize();
      else v.fit();
    }, 40);
    return () => window.clearTimeout(t);
    // runs when the slide, the default-zoom mode, or the view store readiness changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info?.id, info?.key, activeId, defaultZoom, views.ready]);

  /** Tile batches could not be read - typically the data folder went away. */
  const onTileError = useCallback(
    (message: string) => {
      const now = performance.now();
      if (now - tileErrorAt.current < 10000) return;
      tileErrorAt.current = now;
      toastError(tRef.current("toast.tileReadFailed", { msg: message }));
    },
    [toastError],
  );

  /* --------------------------------------------------------------- view */

  const handleView = useCallback(
    (side: Side, vp: Viewport, size: { w: number; h: number }) => {
      if (side === "L") {
        setView({ vp, size });
        const v = leftRef.current;
        const key = infoRef.current?.key;
        if (v && key && vp.scale > 0.001) {
          const c = v.getCenter();
          views.remember(key, { cx: c.x, cy: c.y, scale: vp.scale });
        }
      } else {
        setRightView({ vp, size });
      }
      const now = performance.now();
      if (now < guardRef.current[side]) return;
      if (!dualRef.current || !lockedRef.current) return;
      const reg = registrationRef.current;
      if (!reg) return;
      const srcInfo = side === "L" ? infoRef.current : rightInfoRef.current;
      const dstInfo = side === "L" ? rightInfoRef.current : infoRef.current;
      const dst = side === "L" ? rightRef.current : leftRef.current;
      if (!srcInfo || !dstInfo || !dst) return;
      // Slide-space registration: the right pane's centre/scale/angle are a
      // fixed affine relation of the left pane's viewport, and vice versa.
      const c = screenToLayer0(vp, size.w / 2, size.h / 2);
      const angle = vp.angle ?? 0;
      const dstCenter: Pt =
        side === "L" ? { x: c.x + reg.dx, y: c.y + reg.dy } : { x: c.x - reg.dx, y: c.y - reg.dy };
      const dstScale = side === "L" ? vp.scale * reg.scaleRatio : vp.scale / reg.scaleRatio;
      const dstAngle = side === "L" ? angle + reg.angleDelta : angle - reg.angleDelta;
      // Latch the target pane: onView can be throttled by up to 90ms.
      guardRef.current[side === "L" ? "R" : "L"] = now + 150;
      dst.setCenter(dstCenter, dstScale, dstAngle);
    },
    [views.remember],
  );

  const toggleDualLock = () => {
    if (dualLocked) {
      setDualLocked(false);
      lockedRef.current = false;
      return;
    }
    const lv = leftRef.current;
    const rv = rightRef.current;
    if (!lv || !rv) return;
    const lvp = lv.getViewport();
    const rvp = rv.getViewport();
    const lc = lv.getCenter();
    const rc = rv.getCenter();
    const reg: Registration = {
      dx: rc.x - lc.x,
      dy: rc.y - lc.y,
      scaleRatio: rvp.scale / (lvp.scale || 1),
      angleDelta: (rvp.angle ?? 0) - (lvp.angle ?? 0),
    };
    registrationRef.current = reg;
    setRegistration(reg);
    lockedRef.current = true;
    setDualLocked(true);
  };

  const resetDualAlignment = () => {
    const li = infoRef.current;
    const ri = rightInfoRef.current;
    const lv = leftRef.current;
    const rv = rightRef.current;
    if (!li || !ri || !lv || !rv) return;
    const ls = lv.getSize();
    const rs = rv.getSize();
    if (!(ls.w > 0 && ls.h > 0 && rs.w > 0 && rs.h > 0)) return;
    const lbox: Rect = { x: li.bbox[0], y: li.bbox[1], w: li.bbox[2], h: li.bbox[3] };
    const rbox: Rect = { x: ri.bbox[0], y: ri.bbox[1], w: ri.bbox[2], h: ri.bbox[3] };
    const common = Math.min(fitScale(ls.w, ls.h, lbox, 24), fitScale(rs.w, rs.h, rbox, 24));
    const lc: Pt = { x: lbox.x + lbox.w / 2, y: lbox.y + lbox.h / 2 };
    const rc: Pt = { x: rbox.x + rbox.w / 2, y: rbox.y + rbox.h / 2 };
    const now = performance.now();
    guardRef.current.L = now + 150;
    guardRef.current.R = now + 150;
    lv.resetTransform();
    rv.resetTransform();
    lv.setCenter(lc, common, 0);
    rv.setCenter(rc, common, 0);
    const reg: Registration = { dx: rc.x - lc.x, dy: rc.y - lc.y, scaleRatio: 1, angleDelta: 0 };
    registrationRef.current = reg;
    setRegistration(reg);
  };

  const jumpTo = (x: number, y: number) => {
    const v = viewerFor(focusedSide);
    if (!v) return;
    const vp = v.getViewport();
    v.setCenter({ x, y }, vp.scale);
  };

  /* ------------------------------------------------------------- export */

  const openExportDialog = useCallback(() => {
    setMarqueeMode(false);
    setExportInitialScope(marqueeL0 ? "marquee" : "view");
    setExportOpen(true);
  }, [marqueeL0]);

  const onShot = useCallback(
    (mode: "view" | "rect") => {
      if (mode === "view") openExportDialog();
      else {
        setExportInitialScope("view");
        setMarqueeMode(true);
        setMarquee(null);
      }
    },
    [openExportDialog],
  );

  const handleExportDialog = useCallback(
    async (options: ExportDialogOptions) => {
      const side = focusedSide;
      const v = side === "L" ? leftRef.current : rightRef.current;
      const meta = side === "L" ? infoRef.current : rightInfoRef.current;
      if (!v || !meta) return;
      setBusy(true);
      try {
        const rect = options.scope === "marquee" ? marqueeL0 : null;
        if (options.scope === "marquee" && !rect) {
          toastError(tRef.current("toast.noMarquee"));
          return;
        }
        const blob = await v.exportImage({
          rect,
          targetLevel: options.targetLevel,
          format: options.format,
          includeOverlays: options.includeOverlays,
          includeScaleBar: options.includeScaleBar,
        });
        if (!blob) {
          toastError(tRef.current("toast.exportNoImage"));
          return;
        }
        if (options.action === "clipboard") {
          try {
            await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
            toastMsg({ title: tRef.current("toast.copiedClipboard"), variant: "success" });
          } catch (e) {
            toastError(`${tRef.current("toast.copyFailed")}${String(e)}`);
          }
          return;
        }
        const ext = options.format === "jpeg" ? "jpg" : "png";
        const dental = [meta.case_no, meta.tooth, meta.site].filter((s) => !!s).join("-");
        const origin = rect
          ? { x: Math.round(rect.x), y: Math.round(rect.y) }
          : (() => {
              const c = v.getCenter();
              return { x: Math.max(0, Math.round(c.x)), y: Math.max(0, Math.round(c.y)) };
            })();
        const base = `${dental || meta.name || "slide"}_L${options.targetLevel}_${origin.x}_${origin.y}`;
        const path = await save({
          defaultPath: `${base}.${ext}`,
          filters: [
            {
              name: options.format === "jpeg" ? tRef.current("export.fileJpeg") : tRef.current("export.filePng"),
              extensions: [ext],
            },
          ],
        });
        if (!path) return;
        // Ship bytes as base64: a JSON number array for a multi-MB image
        // would stall the IPC for seconds.
        const dataUrl = await new Promise<string>((res, rej) => {
          const fr = new FileReader();
          fr.onload = () => res(fr.result as string);
          fr.onerror = () => rej(fr.error);
          fr.readAsDataURL(blob);
        });
        const saved = await saveExport(path, dataUrl.slice(dataUrl.indexOf(",") + 1));
        toastMsg({ title: tRef.current("toast.exported"), desc: saved, variant: "success" });
        setExportOpen(false);
      } catch (e) {
        toastError(`${tRef.current("toast.exportFailed")}${String(e)}`);
      } finally {
        setBusy(false);
      }
    },
    [focusedSide, marqueeL0, toastError, toastMsg],
  );

  /* ------------------------------------------------------- files & recents */

  const pushRecent = useCallback((path: string) => {
    setRecent((prev) => {
      const next = [path, ...prev.filter((p) => p !== path)].slice(0, 8);
      try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      } catch {
        /* storage full or unavailable: recents are only a convenience */
      }
      return next;
    });
  }, []);

  const openSlidePath = useCallback(
    async (path: string) => {
      try {
        const meta = await openSlideFile(path);
        setExtraSlides((prev) => [meta, ...prev.filter((s) => s.id !== meta.id)]);
        setActiveId(meta.id);
        pushRecent(path);
        return meta;
      } catch (e) {
        toastError(`${tRef.current("toast.openSlideFailed")}${String(e)}`);
        return null;
      }
    },
    [pushRecent, toastError],
  );

  const pickSlideFile = useCallback(async () => {
    try {
      const path = await open({
        multiple: false,
        title: tRef.current("toast.openFileTitle"),
        filters: [{ name: tRef.current("toast.filterSlide"), extensions: SLIDE_EXTENSIONS }],
      });
      if (typeof path === "string" && path) void openSlidePath(path);
    } catch (e) {
      toastError(`${tRef.current("toast.openDialogFailed")}${String(e)}`);
    }
  }, [openSlidePath, toastError]);

  const handleDropPaths = useCallback(
    async (paths: string[]) => {
      if (!paths.length) return;
      for (const p of paths) {
        if (isSlideFile(p)) {
          await openSlidePath(p);
          return;
        }
      }
      // Not a supported slide file: treat it as a data directory.
      setRoot(paths[0]);
      setActiveId(null);
      setExtraSlides([]);
    },
    [openSlidePath],
  );

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    try {
      void getCurrentWebview()
        .onDragDropEvent((event) => {
          const p = event.payload;
          if (p.type === "enter" || p.type === "over") setDragOver(true);
          else if (p.type === "leave") setDragOver(false);
          else if (p.type === "drop") {
            setDragOver(false);
            void handleDropPaths(p.paths ?? []);
          }
        })
        .then((un) => {
          if (disposed) un();
          else unlisten = un;
        })
        .catch(() => undefined);
    } catch {
      /* not running inside Tauri */
    }
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [handleDropPaths]);

  /* ---------------------------------------------------------- annotate */

  const editTextFor = (side: Side, id: string) => {
    setTextDlg({ side, id });
    const target = annotations.getList(keyOf(side)).find((a) => a.id === id);
    if (target && target.type === "count") setTextVal(target.label ?? "");
    else setTextVal(target?.text ?? "");
  };

  const requestTextFor = (side: Side, p: Pt) => {
    setTextDlg({ side, at: p });
    setTextVal("");
  };

  const submitText = () => {
    const val = textVal.trim();
    const side = textDlg?.side ?? "L";
    const key = keyOf(side);
    const meta = metaOf(side);
    if (key && meta) {
      if (textDlg?.id) {
        const target = annotations.getList(key).find((a) => a.id === textDlg.id);
        if (target && target.type === "count") {
          annotations.patchFor(key, target.id, { label: val || undefined });
        } else if (target && target.type !== "text") {
          // a shape's caption is optional: an empty one clears it
          annotations.patchFor(key, target.id, { text: val || undefined });
        } else if (val) {
          annotations.patchFor(key, textDlg.id, { text: val });
        }
      } else if (val && textDlg?.at) {
        const made = annotations.addFor(key, {
          type: "text",
          points: [textDlg.at],
          text: val,
          color: accentInk,
          size: 15,
          slide: meta.id,
          level: statusOf(side).level,
        });
        if (made) selectForSide(side, made.id);
      }
    }
    setTextDlg(null);
    setTextVal("");
    setTool("pan");
  };

  const confirmClearAnnotations = () => {
    const side = focusedSide;
    const meta = metaOf(side);
    const key = keyOf(side);
    if (!meta || !key) {
      setConfirmClear(false);
      return;
    }
    const n = annotations.getList(key).length;
    annotations.clearFor(key);
    setConfirmClear(false);
    selectForSide(side, null);
    toastMsg({
      title: t("toast.cleared", { n }),
      desc: t("toast.clearedDesc"),
      variant: "info",
    });
  };

  /* ------------------------------------------------------------ hotkeys */

  /**
   * One dispatcher for every shortcut, re-bound on each render through a ref
   * so it always sees the current callbacks without re-subscribing.
   */
  const onKey = useRef<(e: KeyboardEvent, down: boolean) => void>(() => undefined);
  onKey.current = (e, down) => {
    // IME composition sends keys that belong to the candidate window, not shortcuts.
    if (e.isComposing || e.keyCode === 229) return;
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
          focusedViewer()?.fit();
          return;
        case "=":
        case "+":
          e.preventDefault();
          focusedViewer()?.zoomBy(1.35);
          return;
        case "-":
        case "_":
          e.preventDefault();
          focusedViewer()?.zoomBy(1 / 1.35);
          return;
        default:
          return;
      }
    }

    // Shift+0 clears rotation and flips on the focused pane.
    if ((e.code === "Digit0" && e.shiftKey) || e.key === ")") {
      e.preventDefault();
      focusedViewer()?.resetTransform();
      return;
    }

    switch (e.key) {
      case "+":
      case "=":
        focusedViewer()?.zoomBy(1.35);
        break;
      case "-":
      case "_":
        focusedViewer()?.zoomBy(1 / 1.35);
        break;
      case "0":
        focusedViewer()?.fit();
        break;
      case "[":
        e.preventDefault();
        focusedViewer()?.rotateBy(-90);
        break;
      case "]":
        e.preventDefault();
        focusedViewer()?.rotateBy(90);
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
        if (!((metaOf(focusedSide)?.mpp ?? 0) > 0)) {
          toastMsg({ title: tRef.current("toast.noMeasureScale"), variant: "info" });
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
      case "g":
      case "G":
        setTool((cur) => (cur === "polygon" ? "pan" : "polygon"));
        break;
      case "o":
      case "O":
        setTool((cur) => (cur === "ellipse" ? "pan" : "ellipse"));
        break;
      case "l":
      case "L":
        setTool((cur) => (cur === "polyline" ? "pan" : "polyline"));
        break;
      case "n":
      case "N":
        setTool((cur) => (cur === "angle" ? "pan" : "angle"));
        break;
      case "c":
      case "C":
        setTool((cur) => (cur === "count" ? "pan" : "count"));
        break;
      case "i":
      case "I":
        if (metaOf(focusedSide)) setInfoOpen((v) => !v);
        break;
      case "h":
      case "H":
        setTool("pan");
        break;
      case "v":
      case "V":
        toggleDual();
        break;
      /* panning with the arrow keys */
      case "ArrowLeft":
      case "ArrowRight":
      case "ArrowUp":
      case "ArrowDown": {
        e.preventDefault();
        const v = focusedViewer();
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
        if (autoCountDrawMode) {
          setAutoCountDrawMode(false);
          setTool("pan");
        } else if (autoCount) {
          closeAutoCount();
        } else if (textDlg) {
          setTextDlg(null);
          setTextVal("");
          setTool("pan");
        } else if (confirmClear) setConfirmClear(false);
        else if (helpOpen) setHelpOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
        else if (infoOpen) setInfoOpen(false);
        else if (exportOpen) setExportOpen(false);
        else {
          setMarqueeMode(false);
          setMarquee(null);
          setMarqueeL0(null);
          selectForSide(focusedSide, null);
          setTool("pan");
          focusedViewer()?.cancel();
        }
        break;
      case "Delete":
      case "Backspace":
        // Delete only touches an explicitly selected annotation; never the last one by default.
        if (selectedId) {
          annotations.removeFor(keyOf(focusedSide), selectedId);
          selectForSide(focusedSide, null);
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
    const dir = await open({ directory: true, multiple: false, title: tRef.current("toast.pickDataDirTitle") });
    if (typeof dir === "string") {
      setRoot(dir);
      setActiveId(null);
      setExtraSlides([]);
    }
  };

  const bar = useMemo(
    () =>
      // without a recorded scale there is no honest length to show
      focusedInfo && focusedInfo.mpp > 0 && focusedView.size.w > 0
        ? niceScaleBar(focusedView.vp.scale, focusedInfo.mpp)
        : null,
    [focusedInfo, focusedView],
  );
  const viewRegionL0 = useMemo(() => {
    if (focusedView.size.w <= 0 || focusedView.size.h <= 0) return null;
    const r = visibleLayer0(focusedView.vp, focusedView.size.w, focusedView.size.h);
    return { w: r.w, h: r.h };
  }, [focusedView]);
  const marqueeRegionL0 = useMemo(
    () => (marqueeL0 ? { w: marqueeL0.w, h: marqueeL0.h } : null),
    [marqueeL0],
  );
  const rightOptions = allSlides.map((s) => {
    const dental = [s.case_no, s.tooth, s.site].filter((x) => !!x).join(" · ");
    return { value: s.id, label: dental ? `${s.name} · ${dental}` : s.name };
  });
  const levelBias = quality === "ultra" ? 8 : quality === "high" ? 1 : 0;

  /* --------------------------------------------------------- annotations */

  const activeMpp = focusedInfo?.mpp ?? 0;
  const panelItems = useMemo(
    () =>
      focusedList.map((a) => ({
        id: a.id,
        type: a.type,
        label: a.label,
        text: a.text,
        category: a.category,
        color: a.color,
        hidden: a.hidden,
        summary: annotationMetrics(a, activeMpp).summary,
      })),
    [focusedList, activeMpp],
  );
  const panelCounts = useMemo(() => countSummary(focusedList), [focusedList]);
  const textDlgTarget = textDlg?.id
    ? annotations.getList(keyOf(textDlg.side)).find((a) => a.id === textDlg.id)
    : undefined;

  const jumpToAnnotation = useCallback(
    (id: string) => {
      const a = annotations.getList(keyOf(focusedSide)).find((x) => x.id === id);
      const v = viewerFor(focusedSide);
      if (!a || !v) return;
      const b = annotationBounds(a);
      const vp = v.getViewport();
      v.setCenter({ x: b.cx, y: b.cy }, vp.scale);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [annotations, focusedSide, activeKey, rightKey],
  );

  const exportCsv = useCallback(async () => {
    const side = focusedSide;
    const meta = side === "L" ? infoRef.current : rightInfoRef.current;
    if (!meta) return;
    try {
      const path = await save({
        defaultPath: `${meta.name || "slide"}_measurements.csv`,
        filters: [{ name: tRef.current("toast.csvFilter"), extensions: ["csv"] }],
      });
      if (!path) return;
      const saved = await saveTextExport(
        path,
        annotationsToCsv(annotations.getList(side === "L" ? activeKey : rightKey), meta.name || "slide", meta.mpp ?? 0),
      );
      toastMsg({ title: tRef.current("toast.csvExported"), desc: saved, variant: "success" });
    } catch (e) {
      toastError(`${tRef.current("toast.csvFailed")}${String(e)}`);
    }
  }, [activeKey, annotations, focusedSide, rightKey, toastError, toastMsg]);

  const exportGeoJson = useCallback(async () => {
    const side = focusedSide;
    const meta = side === "L" ? infoRef.current : rightInfoRef.current;
    if (!meta) return;
    try {
      const path = await save({
        defaultPath: `${meta.name || "slide"}_annotations.geojson`,
        filters: [{ name: "GeoJSON", extensions: ["geojson", "json"] }],
      });
      if (!path) return;
      const json = annotationsToGeoJson(annotations.getList(side === "L" ? activeKey : rightKey), {
        slideName: meta.name || "slide",
        slideKey: meta.key,
        mpp: meta.mpp ?? 0,
      });
      const saved = await saveTextExport(path, json);
      toastMsg({ title: tRef.current("toast.geojsonExported"), desc: saved, variant: "success" });
    } catch (e) {
      toastError(`${tRef.current("toast.geojsonFailed")}${String(e)}`);
    }
  }, [activeKey, annotations, focusedSide, rightKey, toastError, toastMsg]);

  const importGeoJsonFile = useCallback(
    async (file: File) => {
      const key = focusedSide === "L" ? activeKey : rightKey;
      if (!key) {
        toastError(tRef.current("toast.importNeedSlide"));
        return;
      }
      try {
        const text = await file.text();
        const { annotations: imported, warnings } = geoJsonToAnnotations(text, key);
        if (imported.length) annotations.addManyFor(key, imported);
        if (imported.length > 0) {
          toastMsg({
            title: tRef.current("toast.imported", { n: imported.length }),
            desc: warnings.length
              ? tRef.current("toast.importWarnings", {
                  n: warnings.length,
                  warnings: warnings.slice(0, 2).join("; "),
                })
              : undefined,
            variant: warnings.length ? "default" : "success",
            duration: warnings.length ? 8000 : 4200,
          });
        } else {
          toastError(
            warnings[0]
              ? `${tRef.current("toast.importFailed")}${warnings[0]}`
              : tRef.current("toast.importEmpty"),
          );
        }
      } catch (e) {
        toastError(`${tRef.current("toast.importFailed")}${String(e)}`);
      }
    },
    [activeKey, annotations, focusedSide, rightKey, toastError, toastMsg],
  );

  const renameAnnotation = useCallback(
    (id: string, label: string) => {
      const side = focusedSide;
      const key = side === "L" ? activeKey : rightKey;
      const target = annotations.getList(key).find((a) => a.id === id);
      if (!target || !key) return;
      if (target.type === "text") annotations.patchFor(key, id, { text: label || undefined });
      else annotations.patchFor(key, id, { label: label || undefined });
    },
    [activeKey, annotations, focusedSide, rightKey],
  );

  /* --------------------------------------------------------------- view */

  const viewer = (side: Side) => {
    // Never render stale info while the newly selected slide is still loading (F1).
    const meta = side === "L" ? (info && info.id === activeId ? info : null) : rightInfo;
    if (!meta) {
      if (side === "R") return <Opening label={t("app.openingSlide")} />;
      if (infoError) {
        return (
          <MessageCard
            title={t("app.openFailed")}
            message={infoError}
            action={{
              label: t("app.changeDataDir"),
              onClick: () => void pickRoot(),
            }}
          />
        );
      }
      // nothing to open at all: the welcome card takes over
      if (booted && loaded && allSlides.length === 0) return null;
      return (
        <Opening
          label={!booted || loading ? t("app.openingLibrary") : t("app.openingSlide")}
        />
      );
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
      levelBias,
      forcePan: spacePan,
      onTileError,
      color: accentInk,
    } as const;
    if (side === "R") {
      return (
        <ViewerCanvas
          key={`R-${meta.id}`}
          ref={rightRef}
          slideId={meta.id}
          levels={meta.levels}
          {...common}
          tool={tool}
          annotations={annotations.getList(rightKey)}
          selectedId={selectedBySide.R}
          allHidden={allHidden}
          activeColor={accentInk}
          countCategory={countCategory}
          adjustments={adjustmentsBySide.R}
          onStatus={setRightStatus}
          onView={(vp, size) => handleView("R", vp, size)}
          onAddAnnotation={(a) => addAnnotationFor("R", a)}
          onUpdateAnnotation={(id, p) => annotations.patchFor(rightKey, id, p)}
          onRemoveAnnotation={(id) => annotations.removeFor(rightKey, id)}
          onSelect={(id) => selectForSide("R", id)}
          onTextRequest={(p) => requestTextFor("R", p)}
          onEditText={(id) => editTextFor("R", id)}
          previewCells={autoCount?.side === "R" ? autoCountResult?.cells ?? null : null}
          onAutoCountAnnotation={(id) => startAutoCountForAnnotation("R", id)}
        />
      );
    }
    return (
      <ViewerCanvas
        key={meta.id}
        ref={leftRef}
        slideId={meta.id}
        levels={meta.levels}
        {...common}
        tool={tool}
        annotations={annotations.getList(activeKey)}
        selectedId={selectedBySide.L}
        allHidden={allHidden}
        activeColor={accentInk}
        countCategory={countCategory}
        adjustments={adjustmentsBySide.L}
        onStatus={setStatus}
        onView={(vp, size) => handleView("L", vp, size)}
        onAddAnnotation={(a) => addAnnotationFor("L", a)}
        onUpdateAnnotation={(id, p) => annotations.patchFor(activeKey, id, p)}
        onRemoveAnnotation={(id) => annotations.removeFor(activeKey, id)}
        onSelect={(id) => selectForSide("L", id)}
        onTextRequest={(p) => requestTextFor("L", p)}
        onEditText={(id) => editTextFor("L", id)}
        previewCells={autoCount?.side === "L" ? autoCountResult?.cells ?? null : null}
        onAutoCountAnnotation={(id) => startAutoCountForAnnotation("L", id)}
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
          onOpenInfo={() => setInfoOpen(true)}
          onToggleAnnotations={() => setPanelOpen((v) => !v)}
          annotationsOpen={panelOpen}
          annotationCount={focusedList.length}
        />

        <div className="flex min-h-0 flex-1">
          <SlideList
            slides={allSlides}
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
            onOpenFile={() => void pickSlideFile()}
            recent={recent}
            onOpenRecent={(p) => void openSlidePath(p)}
          />

          <main className="relative flex min-w-0 flex-1 flex-col">
            <div className="relative min-h-0 flex-1 overflow-hidden bg-background">
              {dual ? (
                <>
                  <SplitPane
                    left={
                      <div
                        className="relative h-full w-full"
                        onPointerDownCapture={() => setFocusedSide("L")}
                      >
                        {viewer("L")}
                        <div className="pointer-events-none absolute left-2 top-2 z-20 flex max-w-[45%] items-center gap-1.5 rounded-md border border-border bg-[color-mix(in_srgb,var(--bg-panel)_86%,transparent)] px-2 py-1 text-[11px] text-muted-foreground backdrop-blur-[12px]">
                          <span
                            className={
                              "h-1.5 w-1.5 shrink-0 rounded-full " +
                              (focusedSide === "L" ? "bg-primary" : "bg-tertiary/50")
                            }
                          />
                          <span className="truncate text-foreground">{info?.name ?? t("app.left")}</span>
                        </div>
                      </div>
                    }
                    right={
                      <div
                        className="relative h-full w-full border-l border-border"
                        onPointerDownCapture={() => setFocusedSide("R")}
                      >
                        {viewer("R")}
                        <div className="absolute left-2 top-2 z-20 flex items-center gap-1.5">
                          <div className="w-[190px]">
                            <SpringSelect
                              options={rightOptions}
                              value={rightId ?? undefined}
                              onChange={(id) => {
                                setRightId(id);
                                setFocusedSide("R");
                              }}
                              label=""
                            />
                          </div>
                          <span
                            title={focusedSide === "R" ? t("app.focused") : undefined}
                            className={
                              "h-2 w-2 rounded-full border border-border " +
                              (focusedSide === "R" ? "bg-primary" : "bg-transparent")
                            }
                          />
                        </div>
                      </div>
                    }
                  />
                  <div className="absolute left-1/2 top-3 z-30 flex -translate-x-1/2 items-center gap-1 rounded-full border border-border bg-[color-mix(in_srgb,var(--bg-panel)_92%,transparent)] p-1 text-[11px] shadow-sm backdrop-blur-[12px]">
                    <button
                      type="button"
                      onClick={toggleDualLock}
                      aria-pressed={dualLocked}
                      title={dualLocked ? t("app.lockedTitle") : t("app.freeAlignTitle")}
                      className={
                        "flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 transition-colors focus-ring " +
                        (dualLocked
                          ? "bg-accent-dim font-medium text-primary"
                          : "text-muted-foreground hover:bg-surface-raised hover:text-foreground")
                      }
                    >
                      {dualLocked ? (
                        <Lock size={12} strokeWidth={1.8} />
                      ) : (
                        <Unlock size={12} strokeWidth={1.8} />
                      )}
                      {dualLocked ? t("app.locked") : t("app.freeAlign")}
                    </button>
                    <button
                      type="button"
                      onClick={resetDualAlignment}
                      title={t("app.resetAlignTitle")}
                      className="flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-muted-foreground transition-colors hover:bg-surface-raised hover:text-foreground focus-ring"
                    >
                      <RefreshCw size={12} strokeWidth={1.8} />
                      {t("app.resetAlign")}
                    </button>
                  </div>
                </>
              ) : (
                <div className="relative h-full w-full">
                  {viewer("L")}
                  {!info && !infoError && booted && loaded && allSlides.length === 0 && (
                    <Welcome
                      error={error}
                      hasRoot={!!root}
                      onPickRoot={pickRoot}
                      onRetry={() => void reload()}
                      onOpenFile={() => void pickSlideFile()}
                      recent={recent}
                      onOpenRecent={(p) => void openSlidePath(p)}
                    />
                  )}
                </div>
              )}

              {marqueeMode && (
                <MarqueeOverlay
                  onDone={(r) => {
                    setMarqueeMode(false);
                    setMarquee(null);
                    if (!r) return;
                    const v = viewerFor(focusedSide);
                    if (!v || !metaOf(focusedSide)) return;
                    // Marquee coordinates are viewport pixels; use them directly
                    // against the focused viewer's layer-0 transform.
                    const vp = v.getViewport();
                    const a = screenToLayer0(vp, r.x, r.y);
                    const b = screenToLayer0(vp, r.x + r.w, r.y + r.h);
                    setMarqueeL0({ x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y });
                    setExportInitialScope("marquee");
                    setExportOpen(true);
                  }}
                  onRect={setMarquee}
                  rect={marquee}
                />
              )}

              {focusedInfo && (
                <>
                  <ToolBar
                    tool={tool}
                    onTool={setTool}
                    onZoom={(f) => focusedViewer()?.zoomBy(f)}
                    onFit={() => focusedViewer()?.fit()}
                    onActual={() => focusedViewer()?.actualSize()}
                    onShot={onShot}
                    dual={dual}
                    onDual={toggleDual}
                    busy={busy}
                    canMeasure={focusedInfo.mpp > 0}
                    countCategory={countCategory}
                    onCountCategory={setCountCategory}
                    onStartAutoCountRoi={startAutoCountRoiDraw}
                  />
                  <div className={"absolute left-3 z-20 " + (dual ? "top-12" : "top-3")}>
                    <MagPresetBar
                      objectivePower={focusedInfo.objective_power}
                      scale={focusedStatus.scale}
                      onZoomToScale={(s) => focusedViewer()?.zoomToScale(s)}
                      onFit={() => focusedViewer()?.fit()}
                      onActual={() => focusedViewer()?.actualSize()}
                      onZoom={(f) => focusedViewer()?.zoomBy(f)}
                    />
                  </div>
                  {!dual && info && (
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
                  <div className="absolute right-3 top-3 z-30 flex items-center gap-2">
                    {focusedList.length > 0 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-10 gap-1.5 px-2 text-[11px] backdrop-blur-[12px]"
                        leftIcon={<Trash2 size={12} strokeWidth={1.5} />}
                        onClick={() => setConfirmClear(true)}
                      >
                        {t("app.clearAnnotations", { n: focusedList.length })}
                      </Button>
                    )}
                    <AdjustmentsPopover
                      adjustments={adjustmentsBySide[focusedSide]}
                      onChange={(adj) =>
                        setAdjustmentsBySide((prev) => ({ ...prev, [focusedSide]: adj }))
                      }
                      angle={focusedView.vp.angle ?? 0}
                      flipX={!!focusedView.vp.flipX}
                      flipY={!!focusedView.vp.flipY}
                      onRotateBy={(d) => focusedViewer()?.rotateBy(d)}
                      onSetAngle={(d) => focusedViewer()?.setAngle(d)}
                      onFlip={(axis) => focusedViewer()?.flip(axis)}
                      onResetTransform={() => focusedViewer()?.resetTransform()}
                      onResetAll={() => {
                        setAdjustmentsBySide((prev) => ({
                          ...prev,
                          [focusedSide]: { ...DEFAULT_ADJUSTMENTS },
                        }));
                        focusedViewer()?.resetTransform();
                      }}
                    />
                  </div>
                </>
              )}
              <AutoCountPanel
                open={!!autoCount}
                roiLabel={autoCount?.roiLabel ?? ""}
                loading={autoCountLoading}
                error={autoCountError}
                params={autoCountParams}
                result={autoCountResult}
                onChangeParams={setAutoCountParams}
                onResetParams={() => setAutoCountParams({ ...DEFAULT_AUTO_COUNT_PARAMS })}
                onApply={applyAutoCount}
                onClose={closeAutoCount}
              />
            </div>

            <StatusBar
              info={focusedInfo}
              status={focusedStatus}
              cacheRate={cacheStats.rate}
              cacheBytes={cacheStats.bytes}
              visible={showStatus}
              showCache={showCache}
            />
          </main>

          {panelOpen && focusedInfo && (
            <AnnotationPanel
              open={panelOpen}
              onClose={() => setPanelOpen(false)}
              items={panelItems}
              counts={panelCounts}
              selectedId={selectedId}
              allHidden={allHidden}
              onToggleAllHidden={() => setAllHidden((v) => !v)}
              onSelect={(id) => selectForSide(focusedSide, id)}
              onJump={jumpToAnnotation}
              onToggleHidden={(id) => {
                const key = keyOf(focusedSide);
                const a = annotations.getList(key).find((x) => x.id === id);
                if (a) annotations.patchFor(key, id, { hidden: !a.hidden });
              }}
              onRename={renameAnnotation}
              onChangeColor={(id, color) => annotations.patchFor(keyOf(focusedSide), id, { color })}
              onDelete={(id) => {
                annotations.removeFor(keyOf(focusedSide), id);
                if (selectedId === id) selectForSide(focusedSide, null);
              }}
              onClearAll={() => {
                annotations.clearFor(keyOf(focusedSide));
                selectForSide(focusedSide, null);
              }}
              onExportCsv={() => void exportCsv()}
              onExportGeoJson={() => void exportGeoJson()}
              onImportGeoJson={() => importInputRef.current?.click()}
              onStartAutoCountRoi={startAutoCountRoiDraw}
            />
          )}
        </div>
      </div>

      <input
        ref={importInputRef}
        type="file"
        accept=".geojson,.json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void importGeoJsonFile(file);
        }}
      />

      {dragOver && (
        <div className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-6 backdrop-blur-[2px]">
          <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-white/50 bg-black/55 px-8 py-7 text-center text-white shadow-xl">
            <FilePlus size={26} strokeWidth={1.5} />
            <div className="text-sm font-medium">{t("app.dropTitle")}</div>
            <div className="text-[11px] text-white/70">{t("app.dropHint")}</div>
          </div>
        </div>
      )}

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
        annotated={annotations.getList(activeKey).length + annotations.getList(rightKey).length}
        onOpenHelp={openHelp}
      />

      <ShortcutHelp open={helpOpen} onClose={() => setHelpOpen(false)} />

      <MorphingDialog
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        title={t("app.confirmClearTitle")}
        subtitle={t("app.confirmClearSubtitle", { n: focusedList.length })}
        widthClass="max-w-[380px]"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setConfirmClear(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="destructive" size="sm" onClick={confirmClearAnnotations}>
              {t("app.clear")}
            </Button>
          </>
        }
      >
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("app.confirmClearBody")}
        </p>
      </MorphingDialog>

      <MorphingDialog
        open={!!textDlg}
        onClose={() => setTextDlg(null)}
        title={
          textDlg?.id
            ? textDlgTarget?.type === "text"
              ? t("app.textEditTitle")
              : textDlgTarget?.type === "count"
                ? t("app.textCountTitle")
                : t("app.textShapeTitle")
            : textDlg?.side === "R"
              ? t("app.textAddRight")
              : t("app.textAdd")
        }
        subtitle={t("app.textSubtitle")}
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
          placeholder={textDlg?.id ? t("app.textPlaceholderEdit") : t("app.textPlaceholderAdd")}
        />
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => setTextDlg(null)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" size="sm" onClick={submitText}>
            {textDlg?.id ? t("common.save") : t("common.add")}
          </Button>
        </div>
      </MorphingDialog>

      <SlideMetaModal open={infoOpen} onClose={() => setInfoOpen(false)} info={focusedInfo} />

      <ExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        info={focusedInfo}
        currentLevel={focusedStatus.level}
        currentScale={focusedStatus.scale}
        hasMarquee={!!marqueeL0}
        initialScope={exportInitialScope}
        regionL0={
          exportInitialScope === "marquee" && marqueeL0 ? marqueeRegionL0 : viewRegionL0
        }
        viewRegionL0={viewRegionL0}
        marqueeRegionL0={marqueeRegionL0}
        busy={busy}
        onExport={(opts) => void handleExportDialog(opts)}
      />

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
  onOpenFile,
  recent,
  onOpenRecent,
}: {
  error: string | null;
  hasRoot: boolean;
  onPickRoot: () => void;
  onRetry: () => void;
  onOpenFile: () => void;
  recent: string[];
  onOpenRecent: (path: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex h-full items-center justify-center p-10">
      <div className="w-[460px] rounded-xl border border-border bg-surface-raised p-7">
        <div className="mb-1.5 text-xl font-medium">TT SlideViewer</div>
        <div className="text-xs leading-relaxed text-muted-foreground">
          {t("app.welcomeDesc")}
        </div>
        {!hasRoot && !error && (
          <div className="mt-4 text-xs leading-relaxed text-tertiary">
            {t("app.welcomeNoRoot")}
          </div>
        )}
        {hasRoot && !error && (
          <div className="mt-4 text-xs leading-relaxed text-tertiary">
            {t("app.welcomeEmpty")}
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
            {hasRoot ? t("app.changeDataDir") : t("app.pickDataDir")}
          </Button>
          <Button
            variant="secondary"
            size="md"
            className="w-full justify-center text-[13px]"
            leftIcon={<FilePlus size={15} strokeWidth={1.5} />}
            onClick={onOpenFile}
          >
            {t("app.openSlideFile")}
          </Button>
          {hasRoot && (
            <Button variant="secondary" size="md" className="w-full justify-center text-[13px]" onClick={onRetry}>
              {t("app.rescan")}
            </Button>
          )}
        </div>
        {recent.length > 0 && (
          <div className="mt-5 border-t border-border pt-3">
            <div className="mb-1.5 flex items-center gap-1.5 text-[10px] uppercase tracking-[0.08em] text-tertiary">
              <Clock size={11} strokeWidth={1.5} />
              {t("list.recent")}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {recent.map((p) => (
                <button
                  key={p}
                  type="button"
                  title={p}
                  onClick={() => onOpenRecent(p)}
                  className="max-w-full cursor-pointer truncate rounded-md border border-border bg-background px-2 py-1 text-[11px] text-secondary transition-colors hover:border-border-hover hover:text-foreground focus-ring"
                >
                  {baseName(p)}
                </button>
              ))}
            </div>
          </div>
        )}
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
  const { t } = useI18n();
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
        {t("app.marqueeHint")}
      </div>
    </div>
  );
}
