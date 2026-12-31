import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Plus, ScanSearch, Trash2, Type } from "lucide-react";
import { getTiles, readRegion, type DetectedCell, type LevelInfo } from "@/lib/ipc";
import { TileCache, tileCache } from "@/lib/tileCache";
import {
  clamp,
  DEFAULT_GRID_H,
  DEFAULT_GRID_W,
  DEFAULT_TILE_H,
  DEFAULT_TILE_W,
  fitScale,
  flipAround,
  formatUm,
  layer0Distance,
  layer0ToScreen,
  niceScaleBar,
  normalizeAngle,
  pickLevelForScale,
  rotateAround,
  screenToLayer0,
  visibleLayer0,
  zoomAt,
  type Rect,
  type Viewport,
} from "@/lib/coords";
import { DEFAULT_ADJUSTMENTS, type Annotation, type ImageAdjustments, type Pt, type Tool } from "@/lib/types";
import { applyAdjustmentsToImageData, isNeutralAdjustments } from "@/lib/imageAdjust";
import { useI18n } from "@/lib/i18n";
import {
  annotationHandlePoints,
  countIndices,
  drawAnnotation,
  drawBadge,
  rectCorners,
  LABEL_FONT,
  TEXT_STACK,
} from "@/lib/annotationDraw";
import {
  angleDegrees,
  annotationMetrics,
  formatAngle,
  pointInEllipse,
  pointInPolygon,
} from "@/lib/geometry";

export interface ViewerStatus {
  level: number;
  scale: number;
  x: number;
  y: number;
}

export interface ExportOptions {
  rect?: Rect | null;
  targetLevel?: number;
  includeOverlays?: boolean;
  includeScaleBar?: boolean;
  format?: "png" | "jpeg";
}

export interface ViewerHandle {
  fit: () => void;
  actualSize: () => void;
  zoomBy: (factor: number) => void;
  /** set an absolute scale around the viewport centre */
  zoomToScale: (scale: number) => void;
  setViewport: (vp: Viewport) => void;
  getViewport: () => Viewport;
  getSize: () => { w: number; h: number };
  /** layer-0 point currently at the centre of the viewport */
  getCenter: () => Pt;
  /** show `scale` screen px per layer-0 px, with layer-0 point `p` at the centre */
  setCenter: (p: Pt, scale: number, angle?: number) => void;
  /** rotate clockwise around the viewport centre */
  rotateBy: (deg: number) => void;
  /** set absolute clockwise rotation in degrees around the viewport centre */
  setAngle: (deg: number) => void;
  /** mirror across the viewport axis through the centre */
  flip: (axis: "x" | "y") => void;
  /** clear rotation and flips, keeping the current centre and scale */
  resetTransform: () => void;
  cancel: () => void;
  exportImage: (options?: ExportOptions) => Promise<Blob | null>;
}

interface Props {
  slideId: string;
  levels: LevelInfo[];
  mpp: number;
  bbox: [number, number, number, number];
  canvasW: number;
  canvasH: number;
  /** 0 = standard, 1 = one level finer, 8 = always layer 0 */
  levelBias?: number;
  /** Tile size and index grid reported by slide_info. */
  tileW?: number;
  tileH?: number;
  gridW?: number;
  gridH?: number;
  /** hold-Space panning: a drag pans whatever tool is active */
  forcePan?: boolean;
  tool: Tool;
  annotations: Annotation[];
  color: string;
  selectedId: string | null;
  /** hide every annotation on this canvas (panel-level visibility toggle) */
  allHidden?: boolean;
  /** ink for newly created marks; defaults to `color` */
  activeColor?: string;
  /** category used when the count tool drops a marker */
  countCategory?: { name: string; color: string };
  /** live display adjustments (screen preview + exported pixels) */
  adjustments?: ImageAdjustments;
  onStatus: (s: ViewerStatus) => void;
  onView: (vp: Viewport, size: { w: number; h: number }) => void;
  onAddAnnotation: (a: Omit<Annotation, "id">) => Annotation | void;
  onUpdateAnnotation: (id: string, patch: Partial<Annotation>) => void;
  onRemoveAnnotation: (id: string) => void;
  onSelect: (id: string | null) => void;
  onTextRequest: (p: Pt) => void;
  onEditText: (id: string) => void;
  /** live auto-count preview markers, in layer-0 pixels */
  previewCells?: DetectedCell[] | null;
  /** selection toolbar shortcut for rect / polygon ROIs */
  onAutoCountAnnotation?: (id: string) => void;
  /** a tile batch could not be read (for example the data folder went away) */
  onTileError?: (message: string) => void;
}

/** Read a theme token as a canvas-usable color; falls back if missing. */
function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/* ------------------------------------------------------------------ maths */

/** Ink choices offered when an annotation is selected. */
const TEXT_COLORS = ["#f2f2f2", "#c9a227", "#e24b4a", "#3b82f6", "#22c55e", "#1b1b1e"];

function dist(a: Pt, b: Pt) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function segT(p: Pt, a: Pt, b: Pt) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return 0;
  return clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1);
}

function closestOnSeg(p: Pt, a: Pt, b: Pt): Pt {
  const t = segT(p, a, b);
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function inRect(p: Pt, r: Rect, pad = 0) {
  return (
    p.x >= r.x - pad &&
    p.x <= r.x + r.w + pad &&
    p.y >= r.y - pad &&
    p.y <= r.y + r.h + pad
  );
}

function normRect(a: Pt, b: Pt): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

/** Translation placing layer-0 point `p` at the centre of a w×h viewport. */
function centerOn(vp: Viewport, p: Pt, w: number, h: number) {
  const q = layer0ToScreen({ ...vp, tx: 0, ty: 0 }, p.x, p.y);
  return { tx: w / 2 - q.x, ty: h / 2 - q.y };
}

/** Distance from the pointer to the outline of rectangle `r` (positive inside as well). */
function distToRectOutline(p: Pt, r: Rect) {
  const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.w));
  const dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.h));
  if (dx > 0 || dy > 0) return Math.hypot(dx, dy);
  return Math.min(p.x - r.x, r.x + r.w - p.x, p.y - r.y, r.y + r.h - p.y);
}

function distToPolyline(p: Pt, pts: Pt[]) {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    best = Math.min(best, dist(p, closestOnSeg(p, pts[i], pts[i + 1])));
  }
  return best;
}

/**
 * Does the pointer touch an annotation body? Rectangles keep the old rule
 * (outline only until selected) so their interior stays free for panning;
 * filled polygons / ellipses answer inside as well. All other types use a
 * segment-distance test, counts a radius around their dot.
 */
function shapeHit(p: Pt, a: Annotation, vp: Viewport, selected: boolean): boolean {
  const pts = a.points.map((q) => layer0ToScreen(vp, q.x, q.y));
  if (!pts.length) return false;
  const pad = selected ? 9 : 6;
  switch (a.type) {
    case "rect": {
      if (pts.length < 2) return false;
      const r = normRect(pts[0], pts[1]);
      return selected ? inRect(p, r, 6) : distToRectOutline(p, r) <= 6;
    }
    case "ellipse": {
      if (pts.length < 2) return false;
      const r = normRect(pts[0], pts[1]);
      return pointInEllipse(p, pts[0], pts[1]) || distToRectOutline(p, r) <= 8;
    }
    case "polygon": {
      if (pts.length < 3) return false;
      return pointInPolygon(p, pts) || distToPolyline(p, [...pts, pts[0]]) <= pad;
    }
    case "polyline":
      return pts.length >= 2 && distToPolyline(p, pts) <= pad;
    case "angle":
      return pts.length >= 2 && distToPolyline(p, pts) <= pad + 2;
    case "count":
      return dist(p, pts[0]) <= 12;
    default:
      return pts.length >= 2 && distToPolyline(p, pts) <= pad;
  }
}

/** Stroke the current path with a wide translucent band: the selected state of a line. */
function selectionHalo(c: CanvasRenderingContext2D) {
  c.save();
  c.strokeStyle = "rgba(0,0,0,0.28)";
  c.lineWidth = 6;
  c.stroke();
  c.restore();
}

function roundRect(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rr = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + rr, y);
  c.arcTo(x + w, y, x + w, y + h, rr);
  c.arcTo(x + w, y + h, x, y + h, rr);
  c.arcTo(x, y + h, x, y, rr);
  c.arcTo(x, y, x + w, y, rr);
  c.closePath();
}

/**
 * Screen position of a numbered tick's badge. Must match the geometry used
 * by `drawMeasure`, otherwise the badge and its hit area drift apart.
 */
function markBadge(p0: Pt, p1: Pt, t: number): Pt {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  return { x: p0.x + dx * t + nx * 14, y: p0.y + dy * t + ny * 14 };
}

interface Box {
  anchor: Pt;
  rect: Rect;
  text: string;
}

/**
 * Where the length label sits: perpendicular to the segment, above it by
 * default. `labelOff` is a screen-pixel nudge that survives zooming.
 */
function measureLabel(
  oc: CanvasRenderingContext2D,
  vp: Viewport,
  points: Pt[],
  mpp: number,
  labelOff?: [number, number],
): Box {
  const p0 = layer0ToScreen(vp, points[0].x, points[0].y);
  const p1 = layer0ToScreen(vp, points[1].x, points[1].y);
  // measured on the image as displayed, so a line across a photo boundary
  // does not include the band the stitch correction removed
  const um = layer0Distance(vp, points[0], points[1]) * mpp;
  const text = formatUm(um);
  let nx = -(p1.y - p0.y);
  let ny = p1.x - p0.x;
  const nl = Math.hypot(nx, ny) || 1;
  nx /= nl;
  ny /= nl;
  if (ny > 0) {
    nx = -nx;
    ny = -ny;
  }
  const [ox, oy] = labelOff ?? [0, 0];
  const anchor = {
    x: (p0.x + p1.x) / 2 + nx * 16 + ox,
    y: (p0.y + p1.y) / 2 + ny * 16 + oy,
  };
  oc.save();
  oc.font = LABEL_FONT;
  const w = Math.ceil(oc.measureText(text).width) + 12;
  oc.restore();
  return { anchor, rect: { x: anchor.x - w / 2, y: anchor.y - 9, w, h: 18 }, text };
}

function textBox(oc: CanvasRenderingContext2D, vp: Viewport, a: Annotation) {
  const anchor = layer0ToScreen(vp, a.points[0].x, a.points[0].y);
  const size = a.size ?? 15;
  oc.save();
  oc.font = `${size}px ${TEXT_STACK}`;
  const w = Math.ceil(oc.measureText(a.text ?? "").width);
  oc.restore();
  return {
    anchor,
    size,
    rect: { x: anchor.x, y: anchor.y, w, h: Math.round(size * 1.22) },
  };
}

/* ---------------------------------------------------------------- gestures */

type Hit =
  | { kind: "label"; id: string }
  | { kind: "line"; id: string; t: number }
  | { kind: "end"; id: string; which: 0 | 1 }
  | { kind: "text"; id: string }
  | { kind: "shape"; id: string }
  | { kind: "mark"; id: string; index: number }
  | { kind: "handle"; id: string; index: number };

type Gesture =
  | { kind: "pan"; x: number; y: number; vx: number; vy: number }
  | { kind: "draft"; a: Pt; b: Pt }
  | { kind: "draw"; pts: Pt[] }
  | { kind: "label"; id: string; x: number; y: number; off: [number, number] }
  | { kind: "move"; id: string; x: number; y: number; from: Pt }
  | { kind: "moveshape"; id: string; x: number; y: number; from: Pt[] }
  | { kind: "end"; id: string; which: 0 | 1; other: Pt }
  | {
      kind: "handle";
      id: string;
      index: number;
      from: Pt[];
      /** opposite corner for rect / ellipse handles */
      opp: Pt | null;
      moved: boolean;
    };

type MultiDraft = {
  kind: "polygon" | "polyline" | "angle";
  pts: Pt[];
  cursor: Pt;
};

function levelDownsample(l: LevelInfo) {
  return l.downsample > 0 ? l.downsample : 2 ** l.level;
}

/** Tile grid dimensions of one pyramid level. */
function gridOfLevel(
  level: LevelInfo | undefined,
  tileW: number,
  tileH: number,
  gridW: number,
  gridH: number,
) {
  if (!level) return { gw: gridW, gh: gridH };
  return {
    gw: level.width > 0 ? Math.max(1, Math.ceil(level.width / tileW)) : gridW,
    gh: level.height > 0 ? Math.max(1, Math.ceil(level.height / tileH)) : gridH,
  };
}

interface VisibleGrid {
  ox: number;
  oy: number;
  /** screen px per level pixel */
  s: number;
  gw: number;
  gh: number;
  gx0: number;
  gy0: number;
  gx1: number;
  gy1: number;
}

/**
 * The exact grid bounds drawn for the current viewport. Both `draw()` and
 * `scheduleFetch()` call this so the renderer never asks for a different set of
 * tiles than it paints.
 */
function visibleGrid(
  vp: Viewport,
  size: { w: number; h: number },
  level: LevelInfo,
  tileW: number,
  tileH: number,
  gridW: number,
  gridH: number,
  dpr: number,
): VisibleGrid {
  const ds = levelDownsample(level);
  const s = vp.scale * ds;
  const ox = Math.round(vp.tx * dpr) / dpr;
  const oy = Math.round(vp.ty * dpr) / dpr;
  const { gw, gh } = gridOfLevel(level, tileW, tileH, gridW, gridH);
  if (!(s > 0) || size.w <= 0 || size.h <= 0) {
    return { ox, oy, s, gw, gh, gx0: 0, gy0: 0, gx1: -1, gy1: -1 };
  }
  // Visible layer-0 AABB of all four screen corners, so rotated/flipped views
  // fetch and paint every tile that can appear on screen.
  const r = visibleLayer0({ ...vp, tx: ox, ty: oy }, size.w, size.h);
  const tw = tileW * ds;
  const th = tileH * ds;
  const gx0 = Math.max(0, Math.floor(r.x / tw + 1e-9));
  const gy0 = Math.max(0, Math.floor(r.y / th + 1e-9));
  const gx1 = Math.min(gw - 1, Math.ceil((r.x + r.w) / tw - 1e-9) - 1);
  const gy1 = Math.min(gh - 1, Math.ceil((r.y + r.h) / th - 1e-9) - 1);
  return { ox, oy, s, gw, gh, gx0, gy0, gx1, gy1 };
}

export const ViewerCanvas = forwardRef<ViewerHandle, Props>(function ViewerCanvas(
  props,
  ref,
) {
  const {
    slideId,
    levels,
    mpp,
    bbox,
    canvasW,
    canvasH,
    levelBias = 0,
    tileW = DEFAULT_TILE_W,
    tileH = DEFAULT_TILE_H,
    gridW = DEFAULT_GRID_W,
    gridH = DEFAULT_GRID_H,
    forcePan = false,
    onTileError,
    tool,
    annotations,
    color,
    selectedId,
    allHidden = false,
    activeColor,
    countCategory,
    adjustments,
    onStatus,
    onView,
    onAddAnnotation,
    onUpdateAnnotation,
    onRemoveAnnotation,
    onSelect,
    onTextRequest,
    onEditText,
    previewCells,
    onAutoCountAnnotation,
  } = props;
  const { t } = useI18n();

  /** index of the deepest pyramid level this slide has */
  const topLevel = levels.length ? Math.max(...levels.map((l) => l.level)) : 0;
  const wrapRef = useRef<HTMLDivElement>(null);
  const tileRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const vpRef = useRef<Viewport>({ scale: 0.01, tx: 0, ty: 0 });
  /**
   * The transform the tiles were actually drawn with.  The render grid is
   * snapped to whole device pixels, so it differs from the requested viewport
   * by a fraction of a pixel; hit testing and pointer maths must use the
   * drawn transform, otherwise clicks land off by that fraction.
   */
  const vpDraw = useRef<Viewport>({ scale: 0.01, tx: 0, ty: 0 });
  const sizeRef = useRef({ w: 0, h: 0 });
  const dirtyRef = useRef(true);
  const initRef = useRef(false);
  const rafRef = useRef(0);
  const gestureRef = useRef<Gesture | null>(null);
  /** Uncommitted edit kept local so dragging never round-trips through React. */
  const liveRef = useRef<{ id: string; patch: Partial<Annotation> } | null>(null);
  /** Multi-click drafting state for polygon / polyline / angle. */
  const multiRef = useRef<MultiDraft | null>(null);
  const hoverIdRef = useRef<string | null>(null);
  const activeInk = activeColor || color;
  const inflight = useRef(new Map<string, number>());
  /**
   * Cells the backend confirmed it does not have, per `slide|level`. Without
   * this the render loop re-requests the same holes every 4 s forever: a
   * missing tile never enters the cache, so `missing` never reaches zero.
   */
  const absentRef = useRef(new Map<string, Set<string>>());
  const lastFetch = useRef(0);
  const hoverRef = useRef({ x: 0, y: 0 });
  const levelRef = useRef(0);
  const lastEmit = useRef(0);
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const onViewRef = useRef(onView);
  onViewRef.current = onView;
  const onTileErrorRef = useRef(onTileError);
  onTileErrorRef.current = onTileError;
  const previewRef = useRef(previewCells);
  previewRef.current = previewCells;
  const [markArm, setMarkArm] = useState(false);

  // Live GPU display adjustments: CSS filters on the tile canvas only, plus an
  // SVG gamma primitive (CSS filter has no gamma()). The id is sanitised so it
  // is always safe inside `url(#...)`.
  const adj = adjustments ?? DEFAULT_ADJUSTMENTS;
  const gammaFilterId = `adj-gamma-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const adjNeutral = isNeutralAdjustments(adj);
  const gammaValue = Number.isFinite(adj.gamma) && adj.gamma > 0 ? adj.gamma : 1;
  const tileFilter = adjNeutral
    ? "none"
    : `brightness(${adj.brightness}%) contrast(${adj.contrast}%) saturate(${adj.saturation}%)${
        Math.abs(gammaValue - 1) > 1e-6 ? ` url(#${gammaFilterId})` : ""
      }`;
  const adjRef = useRef(adj);
  adjRef.current = adj;

  const markDirty = useCallback(() => {
    dirtyRef.current = true;
  }, []);

  const effective = useCallback((a: Annotation): Annotation => {
    const live = liveRef.current;
    return live && live.id === a.id ? { ...a, ...live.patch } : a;
  }, []);

  /* ---------------------------------------------------------------- render */


  const draw = useCallback(() => {
    const tile = tileRef.current;
    const overlay = overlayRef.current;
    const { w, h } = sizeRef.current;
    if (!tile || !overlay || w === 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    for (const c of [tile, overlay]) {
      const bw = Math.round(w * dpr);
      const bh = Math.round(h * dpr);
      if (c.width !== bw || c.height !== bh) {
        c.width = bw;
        c.height = bh;
      }
      const cx = c.getContext("2d");
      if (!cx) return;
      cx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cx.clearRect(0, 0, w, h);
    }
    // canvas void shows the CSS background of .viewer-surface (--viewer-bg)
    const ctx = tile.getContext("2d")!;
    const oc = overlay.getContext("2d")!;
    const vpRaw = vpRef.current;

    const missingColor = cssVar("--viewer-missing", "#1f1f23");
    const accent = cssVar("--accent", "#c9a227");
    const labelBg = cssVar("--viewer-label-bg", "rgba(14,14,16,.86)");
    const labelBorder = cssVar("--viewer-label-border", "rgba(255,255,255,.12)");

    const level = pickLevelForScale(levels, vpRaw.scale, levelBias);
    const k = level.level;
    levelRef.current = k;
    const ds = levelDownsample(level);
    const grid = visibleGrid(vpRaw, { w, h }, level, tileW, tileH, gridW, gridH, dpr);
    const { ox, oy, s, gx0, gy0, gx1, gy1 } = grid;
    // Overlay and hit testing go through the very same snapped transform, so
    // annotations stay glued to the pixels they annotate.
    const vp: Viewport = { ...vpRaw, scale: vpRaw.scale, tx: ox, ty: oy };
    vpDraw.current = vp;

    // Unified affine tile painting: translate -> rotate -> mirror. When the
    // angle is a multiple of 90° edges are snapped to device pixels; otherwise
    // tiles overlap by half a pixel and stay smoothed to avoid hairline cracks.
    const angleDeg = normalizeAngle(vpRaw.angle ?? 0);
    const rad = (angleDeg * Math.PI) / 180;
    const fx = vpRaw.flipX ? -1 : 1;
    const fy = vpRaw.flipY ? -1 : 1;
    const aligned = Math.abs(angleDeg - Math.round(angleDeg / 90) * 90) < 1e-9;
    const fineSmoothing = s * dpr < 1;
    ctx.imageSmoothingEnabled = aligned ? fineSmoothing : true;
    ctx.imageSmoothingQuality = "high";

    const begin = (v: number) => (aligned ? Math.round(v * dpr) / dpr : v);
    const end = (v: number) => (aligned ? Math.round(v * dpr) / dpr : v + 0.5);
    const span = (a: number, b: number) => Math.max(1 / dpr, end(b) - begin(a));

    const coarserLevels = levels
      .filter((l) => levelDownsample(l) > ds * (1 + 1e-9))
      .sort((a, b) => a.level - b.level);

    ctx.save();
    ctx.translate(ox, oy);
    if (rad) ctx.rotate(rad);
    if (fx < 0 || fy < 0) ctx.scale(fx, fy);

    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const lx = gx * tileW * s;
        const ly = gy * tileH * s;
        const tx0 = begin(lx);
        const ty0 = begin(ly);
        const fullW = span(lx, lx + tileW * s);
        const fullH = span(ly, ly + tileH * s);
        const bmp = tileCache.get(TileCache.key(slideId, k, gx, gy));
        if (bmp) {
          // Use the bitmap's real pixel size so partial right/bottom edge
          // tiles are never stretched to a full nominal tile.
          const sourceW = bmp.width > 0 ? bmp.width : tileW;
          const sourceH = bmp.height > 0 ? bmp.height : tileH;
          const dw = span(lx, lx + sourceW * s);
          const dh = span(ly, ly + sourceH * s);
          ctx.drawImage(bmp, 0, 0, sourceW, sourceH, tx0, ty0, dw, dh);
          continue;
        }
        // A coarser cached ancestor is only a transient loading fallback.
        let drawn = false;
        for (const ancestor of coarserLevels) {
          const ads = levelDownsample(ancestor);
          const ratio = ds / ads;
          const px = Math.floor((gx * tileW * ratio) / tileW);
          const py = Math.floor((gy * tileH * ratio) / tileH);
          const pb = tileCache.peek(TileCache.key(slideId, ancestor.level, px, py));
          if (!pb) continue;
          const sx = gx * tileW * ratio - px * tileW;
          const sy = gy * tileH * ratio - py * tileH;
          const sw = Math.min(tileW * ratio, pb.width - sx);
          const sh = Math.min(tileH * ratio, pb.height - sy);
          if (sw <= 0 || sh <= 0) continue;
          const fdw = span(lx, lx + (sw / ratio) * s);
          const fdh = span(ly, ly + (sh / ratio) * s);
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(pb, sx, sy, sw, sh, tx0, ty0, fdw, fdh);
          // never leave smoothing enabled for the next sharp tile
          ctx.imageSmoothingEnabled = aligned ? fineSmoothing : true;
          drawn = true;
          break;
        }
        if (!drawn) {
          ctx.fillStyle = missingColor;
          ctx.fillRect(tx0, ty0, fullW + (aligned ? 1 / dpr : 0), fullH + (aligned ? 1 / dpr : 0));
        }
      }
    }
    ctx.restore();

    /* ----------------------------- overlays (layer-0 coordinates) */
    const toScreen = (p: Pt) => layer0ToScreen(vp, p.x, p.y);

    const drawPlate = (r: Rect) => {
      oc.fillStyle = labelBg;
      roundRect(oc, r.x, r.y, r.w, r.h, 4);
      oc.fill();
      oc.strokeStyle = labelBorder;
      oc.lineWidth = 1;
      roundRect(oc, r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1, 4);
      oc.stroke();
    };

    const drawMeasure = (a: Annotation, selected: boolean, dashed = false) => {
      if (a.points.length < 2) return;
      const p0 = toScreen(a.points[0]);
      const p1 = toScreen(a.points[1]);
      const ink = a.color || accent;
      oc.save();
      oc.lineCap = "round";
      // contrast halo, so the line reads on pale and dark tissue alike
      oc.strokeStyle = selected ? "rgba(0,0,0,0.5)" : "rgba(255,255,255,0.55)";
      oc.lineWidth = selected ? 5 : 3.6;
      oc.beginPath();
      oc.moveTo(p0.x, p0.y);
      oc.lineTo(p1.x, p1.y);
      oc.stroke();

      oc.strokeStyle = ink;
      oc.lineWidth = 1.6;
      if (dashed) oc.setLineDash([5, 4]);
      oc.beginPath();
      oc.moveTo(p0.x, p0.y);
      oc.lineTo(p1.x, p1.y);
      oc.stroke();
      oc.setLineDash([]);

      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;

      // numbered ticks
      for (let i = 0; i < (a.marks?.length ?? 0); i++) {
        const t = a.marks![i].t;
        const px = p0.x + dx * t;
        const py = p0.y + dy * t;
        oc.strokeStyle = ink;
        oc.lineWidth = 1.4;
        oc.beginPath();
        oc.moveTo(px - nx * 6, py - ny * 6);
        oc.lineTo(px + nx * 6, py + ny * 6);
        oc.stroke();
        const badge = markBadge(p0, p1, t);
        const bx = badge.x;
        const by = badge.y;
        oc.fillStyle = "rgba(0,0,0,0.62)";
        oc.beginPath();
        oc.arc(bx, by, 7, 0, Math.PI * 2);
        oc.fill();
        oc.fillStyle = "#f4f4f5";
        oc.font = "10px Inter, system-ui, sans-serif";
        oc.textAlign = "center";
        oc.textBaseline = "middle";
        oc.fillText(String(i + 1), bx, by + 0.5);
        oc.textAlign = "left";
        oc.textBaseline = "alphabetic";
      }

      // endpoints: cyan-free ring keeps them distinct from the tissue
      for (const p of [p0, p1]) {
        oc.beginPath();
        oc.arc(p.x, p.y, 4.6, 0, Math.PI * 2);
        oc.fillStyle = "rgba(255,255,255,0.95)";
        oc.fill();
        oc.beginPath();
        oc.arc(p.x, p.y, 3.2, 0, Math.PI * 2);
        oc.fillStyle = ink;
        oc.fill();
      }

      const box = measureLabel(oc, vp, a.points, mpp, a.labelOff);
      drawPlate(box.rect);
      oc.fillStyle = ink;
      oc.font = LABEL_FONT;
      oc.textBaseline = "middle";
      oc.fillText(box.text, box.rect.x + 6, box.rect.y + box.rect.h / 2 + 0.5);
      oc.textBaseline = "alphabetic";
      if (selected) {
        oc.strokeStyle = ink;
        oc.lineWidth = 1;
        roundRect(oc, box.rect.x + 0.5, box.rect.y + 0.5, box.rect.w - 1, box.rect.h - 1, 4);
        oc.stroke();
        for (const p of [p0, p1]) {
          oc.fillStyle = "#ffffff";
          oc.strokeStyle = ink;
          oc.lineWidth = 1.5;
          oc.beginPath();
          oc.rect(p.x - 4.5, p.y - 4.5, 9, 9);
          oc.fill();
          oc.stroke();
        }
      }
      oc.restore();
    };

    const drawText = (a: Annotation, selected: boolean) => {
      const text = (a.text ?? "").trim();
      if (!text) return;
      const box = textBox(oc, vp, a);
      const ink = a.color || accent;
      oc.save();
      oc.font = `${box.size}px ${TEXT_STACK}`;
      oc.textBaseline = "top";
      // no outline: a heavy stroke makes small text look smeared together
      oc.fillStyle = ink;
      oc.fillText(text, box.anchor.x, box.anchor.y);
      if (selected) {
        oc.setLineDash([4, 3]);
        oc.lineWidth = 1;
        oc.strokeStyle = ink;
        oc.strokeRect(box.rect.x - 4, box.rect.y - 3, box.rect.w + 8, box.rect.h + 6);
        oc.setLineDash([]);
      }
      if (a.label) {
        oc.font = LABEL_FONT;
        oc.textBaseline = "alphabetic";
        oc.fillStyle = ink;
        oc.fillText(a.label, box.anchor.x, box.anchor.y + box.size * 1.45 + 4);
      }
      oc.restore();
    };

    oc.save();
    oc.lineCap = "round";
    oc.lineJoin = "round";

    const countIdx = countIndices(annotations);
    const drawable = allHidden ? [] : annotations.map(effective).filter((a) => !a.hidden);
    for (const a of drawable) {
      const isSel = a.id === selectedId;
      if (a.type === "measure") {
        drawMeasure(a, isSel);
        continue;
      }
      if (a.type === "text") {
        drawText(a, isSel);
        continue;
      }
      drawAnnotation(oc, a, {
        toScreen,
        mpp,
        mode: "overlay",
        selected: isSel,
        hovered: hoverIdRef.current === a.id,
        lineScale: 1,
        accent,
        countIndex: countIdx,
        countTotal: countIdx.size,
        zoom: vp.scale,
        viewport: { w, h },
      });
    }

    // Live auto-count preview: crisp high-contrast markers in screen pixels.
    const preview = previewRef.current;
    if (preview && preview.length) {
      oc.save();
      oc.lineWidth = 1.5;
      oc.strokeStyle = "rgba(255,255,255,0.95)";
      for (const cell of preview) {
        const p = toScreen({ x: cell.x, y: cell.y });
        if (p.x < -12 || p.x > w + 12 || p.y < -12 || p.y > h + 12) continue;
        const fill =
          cell.category === "阳性"
            ? "#ef4444"
            : cell.category === "阴性"
              ? "#3b82f6"
              : "#10b981";
        oc.beginPath();
        oc.arc(p.x, p.y, 4.2, 0, Math.PI * 2);
        oc.fillStyle = fill;
        oc.fill();
        oc.stroke();
      }
      oc.restore();
    }

    // live measurement being dragged out
    const g = gestureRef.current;
    if (g?.kind === "draft") {
      drawMeasure(
        {
          id: "__draft",
          type: "measure",
          points: [g.a, g.b],
          color: accent,
          slide: slideId,
          level: levelRef.current,
        },
        false,
        true,
      );
    }
    // live preview for rect / ellipse / arrow / freehand — the shape has to be
    // visible while the mouse is down, not only after it is released
    if (g?.kind === "draw" && g.pts.length) {
      const pts = g.pts.map(toScreen);
      const ink = activeInk || accent;
      oc.save();
      oc.setLineDash([5, 4]);
      oc.strokeStyle = ink;
      oc.lineWidth = 1.6;
      oc.beginPath();
      if (tool === "rect" && pts.length >= 2) {
        const [p, q] = pts;
        oc.rect(
          Math.min(p.x, q.x),
          Math.min(p.y, q.y),
          Math.abs(q.x - p.x),
          Math.abs(q.y - p.y),
        );
      } else if (tool === "ellipse" && pts.length >= 2) {
        const [p, q] = pts;
        const bx = Math.min(p.x, q.x);
        const by = Math.min(p.y, q.y);
        oc.ellipse(
          bx + Math.abs(q.x - p.x) / 2,
          by + Math.abs(q.y - p.y) / 2,
          Math.abs(q.x - p.x) / 2,
          Math.abs(q.y - p.y) / 2,
          0,
          0,
          Math.PI * 2,
        );
      } else if (tool === "arrow" && pts.length >= 2) {
        const [p, q] = pts;
        oc.moveTo(p.x, p.y);
        oc.lineTo(q.x, q.y);
        const ang = Math.atan2(q.y - p.y, q.x - p.x);
        const hl = 9;
        oc.moveTo(q.x, q.y);
        oc.lineTo(q.x - hl * Math.cos(ang - 0.4), q.y - hl * Math.sin(ang - 0.4));
        oc.moveTo(q.x, q.y);
        oc.lineTo(q.x - hl * Math.cos(ang + 0.4), q.y - hl * Math.sin(ang + 0.4));
      } else {
        oc.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) oc.lineTo(pts[i].x, pts[i].y);
      }
      oc.stroke();
      oc.restore();
      if ((tool === "rect" || tool === "ellipse") && pts.length >= 2) {
        const [p, q] = pts;
        const bx = Math.min(p.x, q.x);
        const by = Math.min(p.y, q.y);
        const summary = annotationMetrics(
          {
            id: "__draft",
            type: tool,
            points: g.pts,
            color: ink,
            slide: slideId,
            level: levelRef.current,
          },
          mpp,
        ).summary;
        if (summary) drawBadge(oc, summary, bx, by - 24, ink, 1);
      }
    }

    // multi-click drafts: polygon / polyline / angle
    const m = multiRef.current;
    if (m && m.pts.length) {
      const sp = m.pts.map(toScreen);
      const cur = toScreen(m.cursor);
      const ink = activeInk || accent;
      oc.save();
      oc.strokeStyle = ink;
      oc.fillStyle = ink;
      oc.lineWidth = 1.6;
      oc.lineCap = "round";
      oc.lineJoin = "round";
      const dot = (p: Pt) => {
        oc.beginPath();
        oc.arc(p.x, p.y, 3.4, 0, Math.PI * 2);
        oc.fillStyle = "#ffffff";
        oc.fill();
        oc.strokeStyle = ink;
        oc.lineWidth = 1.4;
        oc.stroke();
      };
      if (m.kind === "polygon" || m.kind === "polyline") {
        oc.strokeStyle = ink;
        oc.beginPath();
        oc.moveTo(sp[0].x, sp[0].y);
        for (let i = 1; i < sp.length; i++) oc.lineTo(sp[i].x, sp[i].y);
        oc.stroke();
        oc.setLineDash([5, 4]);
        oc.beginPath();
        oc.moveTo(sp[sp.length - 1].x, sp[sp.length - 1].y);
        oc.lineTo(cur.x, cur.y);
        if (m.kind === "polygon" && sp.length >= 2) oc.lineTo(sp[0].x, sp[0].y);
        oc.stroke();
        oc.setLineDash([]);
        for (const p of sp) dot(p);
        if (m.kind === "polygon") {
          if (sp.length >= 2) {
            const summary = annotationMetrics(
              {
                id: "__draft",
                type: "polygon",
                points: [...m.pts, m.cursor],
                color: ink,
                slide: slideId,
                level: levelRef.current,
              },
              mpp,
            ).summary;
            let minX = Infinity;
            let maxY = -Infinity;
            for (const p of sp) {
              if (p.x < minX) minX = p.x;
              if (p.y > maxY) maxY = p.y;
            }
            if (summary) drawBadge(oc, summary, minX, maxY + 14, ink, 1);
          }
        } else {
          const summary = annotationMetrics(
            {
              id: "__draft",
              type: "polyline",
              points: [...m.pts, m.cursor],
              color: ink,
              slide: slideId,
              level: levelRef.current,
            },
            mpp,
          ).summary;
          if (summary) drawBadge(oc, summary, cur.x + 10, cur.y + 10, ink, 1);
        }
        // closing hint on the first vertex
        if (m.kind === "polygon" && sp.length >= 3) {
          oc.beginPath();
          oc.arc(sp[0].x, sp[0].y, 9, 0, Math.PI * 2);
          oc.strokeStyle = ink;
          oc.lineWidth = 1;
          oc.stroke();
        }
      } else if (m.kind === "angle") {
        oc.setLineDash([5, 4]);
        if (sp.length === 1) {
          oc.beginPath();
          oc.moveTo(sp[0].x, sp[0].y);
          oc.lineTo(cur.x, cur.y);
          oc.stroke();
        } else {
          oc.beginPath();
          oc.moveTo(sp[0].x, sp[0].y);
          oc.lineTo(sp[1].x, sp[1].y);
          oc.lineTo(cur.x, cur.y);
          oc.stroke();
        }
        oc.setLineDash([]);
        for (const p of sp) dot(p);
        if (sp.length >= 2) {
          const pv = sp[1];
          const a1 = Math.atan2(sp[0].y - pv.y, sp[0].x - pv.x);
          const a2 = Math.atan2(cur.y - pv.y, cur.x - pv.x);
          let d = a2 - a1;
          while (d > Math.PI) d -= Math.PI * 2;
          while (d < -Math.PI) d += Math.PI * 2;
          const r = 26;
          if (Math.abs(d) > 1e-4) {
            oc.beginPath();
            oc.arc(pv.x, pv.y, r, a1, a1 + d, d < 0);
            oc.strokeStyle = ink;
            oc.lineWidth = 1.4;
            oc.stroke();
          }
          const deg = formatAngle(angleDegrees(m.pts[0], m.pts[1], m.cursor));
          const mid = a1 + d / 2;
          drawBadge(
            oc,
            deg,
            pv.x + Math.cos(mid) * (r + 22),
            pv.y + Math.sin(mid) * (r + 22) - 9,
            ink,
            1,
            "center",
          );
        }
      }
      oc.restore();
    }

    /* ------------------------- floating toolbar anchored to the selection */
    const tb = toolbarRef.current;
    if (tb) {
      const target = selectedId ? annotations.find((a) => a.id === selectedId) : null;
      const targetVisible = !!target && !allHidden && !target.hidden;
      let box: Rect | null = null;
      if (target && targetVisible) {
        const t = effective(target);
        if (t.type === "measure" && t.points.length >= 2) {
          box = measureLabel(oc, vp, t.points, mpp, t.labelOff).rect;
        } else if (t.type === "text" && t.points.length) {
          box = textBox(oc, vp, t).rect;
        } else if (t.points.length) {
          const ps = t.points.map(toScreen);
          const xs = ps.map((p) => p.x);
          const ys = ps.map((p) => p.y);
          box = {
            x: Math.min(...xs),
            y: Math.min(...ys),
            w: Math.max(...xs) - Math.min(...xs),
            h: Math.max(...ys) - Math.min(...ys),
          };
        }
      }
      if (!box) {
        tb.style.visibility = "hidden";
      } else {
        const tw = tb.offsetWidth || 132;
        const th = tb.offsetHeight || 30;
        const x = clamp(box.x + box.w / 2 - tw / 2, 6, Math.max(6, w - tw - 6));
        const maxY = Math.max(6, h - th - 6);
        // Above the shape; but a shape at the top edge of the view must not
        // have its own toolbar sitting on it (it would take the presses meant
        // for the shape and hide its caption), so then it goes underneath.
        const y = box.y - th - 8 >= 6 ? box.y - th - 8 : clamp(box.y + box.h + 8, 6, maxY);
        tb.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
        tb.style.visibility = "visible";
      }
    }
    oc.restore();
  }, [activeInk, allHidden, annotations, color, effective, gridH, gridW, levelBias, levels, mpp, selectedId, slideId, tileH, tileW, tool]);

  /* --------------------------------------------------------------- fetching */

  const ensure = useCallback(
    (k: number, gx0: number, gy0: number, gx1: number, gy1: number): Promise<void> => {
      const level = levels.find((l) => l.level === k);
      if (!level) return Promise.resolve();
      const { gw, gh } = gridOfLevel(level, tileW, tileH, gridW, gridH);
      // Coarse overview levels legitimately extend past the level-0 canvas
      // (they carry the slide background), so only clamp to the grid and to
      // non-negative coordinates.
      const a = Math.max(0, Math.min(gx0, gw - 1));
      const b = Math.max(0, Math.min(gy0, gh - 1));
      const c = Math.max(0, Math.min(gx1, gw - 1));
      const d = Math.max(0, Math.min(gy1, gh - 1));
      if (c < a || d < b) return Promise.resolve();
      const absentKey = `${slideId}|${k}`;
      let known = absentRef.current.get(absentKey);
      if (!known) {
        known = new Set<string>();
        absentRef.current.set(absentKey, known);
      }
      let missing = 0;
      for (let y = b; y <= d; y++) {
        for (let x = a; x <= c; x++) {
          if (tileCache.peek(TileCache.key(slideId, k, x, y))) continue;
          if (known.has(`${x},${y}`)) continue;
          missing++;
        }
      }
      if (missing === 0) return Promise.resolve();
      const tag = `${slideId}|${k}|${a},${b},${c},${d}`;
      const now = performance.now();
      const prev = inflight.current.get(tag);
      if (prev && now - prev < 4000) return Promise.resolve();
      inflight.current.set(tag, now);
      const knownCells = known;
      // Backend caps a single batch at 256 tiles / 12 MiB. Keep each strip
      // well below both caps so a batch is never truncated mid-viewport.
      const MAX_STRIP_TILES = 128;
      const cols = c - a + 1;
      const rowsPerBatch = Math.max(1, Math.floor(MAX_STRIP_TILES / cols));
      const colsPerBatch = cols > MAX_STRIP_TILES ? MAX_STRIP_TILES : cols;
      const run = async () => {
        for (let y0 = b; y0 <= d; y0 += rowsPerBatch) {
          const y1 = Math.min(y0 + rowsPerBatch - 1, d);
          for (let x0 = a; x0 <= c; x0 += colsPerBatch) {
            const x1 = Math.min(x0 + colsPerBatch - 1, c);
            const list = await getTiles(slideId, k, x0, y0, x1, y1);
            await Promise.all(
              list.map((t) => tileCache.put(TileCache.key(slideId, k, t.x, t.y), t.data)),
            );
            // Only mark missing cells absent when the batch was clearly not
            // truncated by the backend cap (256 tiles).
            if (list.length < 256) {
              const got = new Set(list.map((t) => `${t.x},${t.y}`));
              for (let y = y0; y <= y1; y++) {
                for (let x = x0; x <= x1; x++) {
                  const cell = `${x},${y}`;
                  if (!got.has(cell)) knownCells.add(cell);
                }
              }
            }
            if (list.length) markDirty();
          }
        }
      };
      return run()
        .catch((e) => onTileErrorRef.current?.(String(e)))
        .finally(() => inflight.current.delete(tag));
    },
    [gridH, gridW, levels, markDirty, slideId, tileH, tileW],
  );

  const scheduleFetch = useCallback(() => {
    const now = performance.now();
    if (now - lastFetch.current < 40) return;
    lastFetch.current = now;
    const size = sizeRef.current;
    const vp = vpRef.current;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const level = pickLevelForScale(levels, vp.scale, levelBias);
    const grid = visibleGrid(vp, size, level, tileW, tileH, gridW, gridH, dpr);
    ensure(level.level, grid.gx0, grid.gy0, grid.gx1, grid.gy1);
    // keep a coarser level hot: it is the fallback while zooming
    const ds = levelDownsample(level);
    const coarser = levels
      .filter((l) => levelDownsample(l) > ds * (1.5 - 1e-9))
      .sort((a, b) => a.level - b.level);
    const warm = coarser[Math.min(1, coarser.length - 1)];
    if (warm) {
      const warmGrid = visibleGrid(vp, size, warm, tileW, tileH, gridW, gridH, dpr);
      ensure(warm.level, warmGrid.gx0, warmGrid.gy0, warmGrid.gx1, warmGrid.gy1);
    }
  }, [ensure, gridH, gridW, levelBias, levels, tileH, tileW]);

  /* ---------------------------------------------------------------- loop */

  /** Publish the readout for the current view and pointer position. */
  const emitStatus = useCallback(() => {
    onStatusRef.current({
      level: levelRef.current,
      scale: vpRef.current.scale,
      x: hoverRef.current.x,
      y: hoverRef.current.y,
    });
  }, []);

  useEffect(() => {
    let stopped = false;
    let drawErrors = 0;
    const tick = () => {
      if (stopped) return;
      const el = wrapRef.current;
      if (el) {
        const r = el.getBoundingClientRect();
        if (
          r.width > 0 &&
          r.height > 0 &&
          (sizeRef.current.w !== r.width || sizeRef.current.h !== r.height)
        ) {
          sizeRef.current = { w: r.width, h: r.height };
        }
      }
      if (dirtyRef.current) {
        if (!initRef.current && sizeRef.current.w > 0) {
          initRef.current = true;
          fitNow();
        }
        dirtyRef.current = false;
        try {
          draw();
        } catch (e) {
          // A single bad bitmap must never kill the render loop.
          if (drawErrors++ < 5) console.error("draw failed", e);
        }
        const now = performance.now();
        if (now - lastEmit.current > 90) {
          lastEmit.current = now;
          emitStatus();
          onView(vpRef.current, sizeRef.current);
        }
        scheduleFetch();
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(rafRef.current);
    };
  }, [draw, emitStatus, onView, scheduleFetch]);

  /* ------------------------------------------------------------- resizing */

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      sizeRef.current = { w: r.width, h: r.height };
      if (!initRef.current) {
        initRef.current = true;
        fitNow();
        // coarse pass first: the visible part of the coarsest level
        const top = levels.find((l) => l.level === topLevel);
        if (top) {
          const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
          const g = visibleGrid(vpRef.current, sizeRef.current, top, tileW, tileH, gridW, gridH, dpr);
          ensure(top.level, g.gx0, g.gy0, g.gx1, g.gy1);
        }
      }
      markDirty();
    });
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasW, canvasH, ensure, gridH, gridW, levels, tileH, tileW, topLevel]);

  const fitNow = useCallback(() => {
    const { w, h } = sizeRef.current;
    if (!w || !h) return;
    const r: Rect = { x: bbox[0], y: bbox[1], w: bbox[2], h: bbox[3] };
    const sc = fitScale(w, h, r, 24);
    vpRef.current = {
      scale: sc,
      tx: w / 2 - (r.x + r.w / 2) * sc,
      ty: h / 2 - (r.y + r.h / 2) * sc,
      angle: 0,
      flipX: false,
      flipY: false,
    };
    markDirty();
  }, [bbox, markDirty]);

  const minScale = useCallback(() => {
    const { w, h } = sizeRef.current;
    return fitScale(w, h, { x: bbox[0], y: bbox[1], w: bbox[2], h: bbox[3] }, 24) * 0.35;
  }, [bbox]);

  useImperativeHandle(
    ref,
    () => ({
      fit: () => {
        fitNow();
        scheduleFetch();
      },
      actualSize: () => {
        const { w, h } = sizeRef.current;
        const cur = vpRef.current;
        const c = screenToLayer0(cur, w / 2, h / 2);
        const next: Viewport = { ...cur, scale: 1 };
        vpRef.current = { ...next, ...centerOn(next, c, w, h) };
        markDirty();
      },
      zoomBy: (factor: number) => {
        const { w, h } = sizeRef.current;
        vpRef.current = zoomAt(vpRef.current, w / 2, h / 2, factor, minScale(), 8);
        markDirty();
      },
      zoomToScale: (scale: number) => {
        const { w, h } = sizeRef.current;
        const target = clamp(scale, minScale(), 8);
        const cur = vpRef.current;
        if (!(cur.scale > 0)) return;
        vpRef.current = zoomAt(cur, w / 2, h / 2, target / cur.scale, minScale(), 8);
        markDirty();
      },
      setViewport: (vp: Viewport) => {
        vpRef.current = vp;
        markDirty();
      },
      getViewport: () => ({ ...vpRef.current }),
      getSize: () => ({ ...sizeRef.current }),
      getCenter: () => {
        const { w, h } = sizeRef.current;
        return screenToLayer0(vpDraw.current, w / 2, h / 2);
      },
      setCenter: (p, scale, angle) => {
        const { w, h } = sizeRef.current;
        const cur = vpRef.current;
        const next: Viewport = {
          ...cur,
          scale,
          angle: angle !== undefined ? normalizeAngle(angle) : cur.angle,
        };
        vpRef.current = { ...next, ...centerOn(next, p, w, h) };
        markDirty();
      },
      rotateBy: (deg) => {
        const { w, h } = sizeRef.current;
        const cur = vpRef.current;
        vpRef.current = rotateAround(cur, w / 2, h / 2, (cur.angle ?? 0) + deg);
        markDirty();
      },
      setAngle: (deg) => {
        const { w, h } = sizeRef.current;
        vpRef.current = rotateAround(vpRef.current, w / 2, h / 2, deg);
        markDirty();
      },
      flip: (axis) => {
        const { w, h } = sizeRef.current;
        vpRef.current = flipAround(vpRef.current, w / 2, h / 2, axis);
        markDirty();
      },
      resetTransform: () => {
        const { w, h } = sizeRef.current;
        const cur = vpRef.current;
        const c = screenToLayer0(cur, w / 2, h / 2);
        const next: Viewport = { ...cur, angle: 0, flipX: false, flipY: false };
        vpRef.current = { ...next, ...centerOn(next, c, w, h) };
        markDirty();
      },
      cancel: () => {
        gestureRef.current = null;
        liveRef.current = null;
        multiRef.current = null;
        setMarkArm(false);
        markDirty();
      },
      exportImage: async (options) => {
        const vp = vpRef.current;
        const size = sizeRef.current;
        const chosen =
          options?.targetLevel !== undefined
            ? levels.find((l) => l.level === options.targetLevel)
            : undefined;
        const level = chosen ?? pickLevelForScale(levels, vp.scale, levelBias);
        const ds = levelDownsample(level);
        const r = options?.rect ?? visibleLayer0(vp, size.w, size.h);
        if (!(r.w > 0) || !(r.h > 0) || !(ds > 0)) return null;
        let lx = Math.max(0, Math.round(r.x / ds));
        let ly = Math.max(0, Math.round(r.y / ds));
        let reqW = Math.max(1, Math.round(r.w / ds));
        let reqH = Math.max(1, Math.round(r.h / ds));
        if (level.width > 0) {
          lx = Math.min(lx, Math.max(0, level.width - 1));
          reqW = Math.max(1, Math.min(reqW, level.width - lx));
        }
        if (level.height > 0) {
          ly = Math.min(ly, Math.max(0, level.height - 1));
          reqH = Math.max(1, Math.min(reqH, level.height - ly));
        }
        // Keep the backend response comfortably under the 25 megapixel cap.
        if (reqW * reqH > 25_000_000) return null;
        // OpenSlide read_region always expects (x0, y0) in LEVEL-0 coordinates.
        const x0 = Math.round(lx * ds);
        const y0 = Math.round(ly * ds);
        const frame = await readRegion(slideId, level.level, x0, y0, reqW, reqH);
        if (!frame) return null;
        const { w, h, px } = frame;
        const cv = document.createElement("canvas");
        cv.width = w;
        cv.height = h;
        const cx = cv.getContext("2d");
        if (!cx) return null;
        if (options?.format === "jpeg") {
          cx.fillStyle = "#ffffff";
          cx.fillRect(0, 0, w, h);
        }
        let outPx = px;
        if (!isNeutralAdjustments(adjRef.current)) {
          outPx = new Uint8ClampedArray(px);
          applyAdjustmentsToImageData(outPx, adjRef.current);
        }
        cx.putImageData(new ImageData(outPx, w, h), 0, 0);

        const originX = x0;
        const originY = y0;
        const sx = w / (reqW * ds);
        const sy = h / (reqH * ds);
        const toScreen = (p: Pt): Pt => ({
          x: (p.x - originX) * sx,
          y: (p.y - originY) * sy,
        });
        const lineScale = Math.max(1, Math.min(w, h) / 1400);
        const countIdx = countIndices(annotations);

        cx.save();
        cx.lineCap = "round";
        cx.lineJoin = "round";
        if (options?.includeOverlays !== false) {
          for (const a of annotations) {
            if (a.hidden) continue;
            drawAnnotation(cx, a, {
              toScreen,
              mpp,
              mode: "export",
              lineScale,
              accent: "#c9a227",
              countIndex: countIdx,
              countTotal: countIdx.size,
              zoom: lineScale,
              viewport: { w, h },
            });
          }
        }
        if (options?.includeScaleBar !== false && mpp > 0) {
          // Clean, uncluttered scale bar in the lower-left corner.
          const pxPerLayer0 = sx || 1 / ds;
          const bar = niceScaleBar(pxPerLayer0, mpp, Math.min(140, Math.max(70, w * 0.12)));
          const pad = Math.max(14, Math.round(Math.min(w, h) * 0.025));
          const barY = h - pad;
          const barX = pad;
          const barThick = Math.max(4, Math.round(6 * lineScale));
          const text = formatUm(bar.um);
          cx.font = `600 ${Math.max(12, Math.round(13 * lineScale))}px Inter, system-ui, sans-serif`;
          const tw = cx.measureText(text).width;
          const plateW = Math.max(bar.px, tw) + 16;
          cx.fillStyle = "rgba(14,14,16,.72)";
          roundRect(cx, barX - 8, barY - barThick - 24, plateW, barThick + 34, 5);
          cx.fill();
          cx.fillStyle = "#ffffff";
          cx.fillRect(barX, barY - barThick, bar.px, barThick);
          cx.fillStyle = "rgba(0,0,0,.65)";
          cx.fillRect(barX, barY - barThick + barThick / 2, bar.px, Math.max(1, barThick / 2));
          cx.fillStyle = "#ffffff";
          cx.textBaseline = "alphabetic";
          cx.fillText(text, barX, barY - barThick - 7);
        }
        cx.restore();

        const mime = options?.format === "jpeg" ? "image/jpeg" : "image/png";
        return new Promise((res) => cv.toBlob((b) => res(b), mime, 0.92));
      },
    }),
    [adj, annotations, fitNow, levelBias, levels, markDirty, minScale, mpp, scheduleFetch, slideId],
  );

  /* --------------------------------------------------------------- pointer */

  const localPos = (e: React.PointerEvent | React.MouseEvent | React.WheelEvent) => {
    const r = wrapRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  /** Screen-space hit test against the committed annotations. */
  const hitTest = useCallback(
    (p: Pt): Hit | null => {
      const oc = overlayRef.current?.getContext("2d");
      if (!oc) return null;
      const vp = vpDraw.current;
      const visible = (a: Annotation) => !allHidden && !a.hidden;
      const sel = selectedId ? annotations.find((a) => a.id === selectedId) : null;
      // the selection exposes extra affordances: control handles, label drag
      if (sel) {
        const a = effective(sel);
        if (visible(a)) {
          const hp = annotationHandlePoints(a);
          if (hp) {
            for (let i = 0; i < hp.length; i++) {
              const s = layer0ToScreen(vp, hp[i].x, hp[i].y);
              if (dist(p, s) <= 8) return { kind: "handle", id: a.id, index: i };
            }
          }
          if (a.type === "measure" && a.points.length >= 2) {
            const box = measureLabel(oc, vp, a.points, mpp, a.labelOff);
            if (inRect(p, box.rect, 4)) return { kind: "label", id: a.id };
          }
          if (a.type !== "measure" && a.type !== "text" && shapeHit(p, a, vp, true)) {
            return { kind: "shape", id: a.id };
          }
        }
      }
      for (let i = annotations.length - 1; i >= 0; i--) {
        const a = effective(annotations[i]);
        if (!visible(a)) continue;
        if (a.type === "measure" && a.points.length >= 2) {
          const box = measureLabel(oc, vp, a.points, mpp, a.labelOff);
          if (inRect(p, box.rect, 4)) return { kind: "label", id: a.id };
          const p0 = layer0ToScreen(vp, a.points[0].x, a.points[0].y);
          const p1 = layer0ToScreen(vp, a.points[1].x, a.points[1].y);
          // numbered ticks are removable on their own
          for (let mi = 0; mi < (a.marks?.length ?? 0); mi++) {
            const c = markBadge(p0, p1, a.marks![mi].t);
            if (dist(p, c) <= 9) return { kind: "mark", id: a.id, index: mi };
          }
          const near = closestOnSeg(p, p0, p1);
          if (dist(p, near) <= 6) return { kind: "line", id: a.id, t: segT(p, p0, p1) };
        } else if (a.type === "text" && a.points.length && (a.text ?? "").trim()) {
          const box = textBox(oc, vp, a);
          if (inRect(p, box.rect, 3)) return { kind: "text", id: a.id };
        } else if (a.type !== "text" && shapeHit(p, a, vp, a.id === selectedId)) {
          return { kind: "shape", id: a.id };
        }
      }
      return null;
    },
    [allHidden, annotations, effective, mpp, selectedId],
  );

  const finishMulti = useCallback(() => {
    const m = multiRef.current;
    if (!m) return;
    let pts = m.pts;
    if (m.kind !== "angle") {
      // drop a trailing duplicate vertex left by a double click
      while (pts.length >= 2) {
        const a = pts[pts.length - 1];
        const b = pts[pts.length - 2];
        const sa = layer0ToScreen(vpDraw.current, a.x, a.y);
        const sb = layer0ToScreen(vpDraw.current, b.x, b.y);
        if (Math.hypot(sa.x - sb.x, sa.y - sb.y) <= 6) pts = pts.slice(0, -1);
        else break;
      }
    }
    multiRef.current = null;
    if (m.kind === "polygon" && pts.length >= 3) {
      const made = onAddAnnotation({
        type: "polygon",
        points: pts,
        color: activeInk,
        slide: slideId,
        level: levelRef.current,
      });
      if (made) onSelect(made.id);
    } else if (m.kind === "polyline" && pts.length >= 2) {
      const made = onAddAnnotation({
        type: "polyline",
        points: pts,
        color: activeInk,
        slide: slideId,
        level: levelRef.current,
      });
      if (made) onSelect(made.id);
    } else if (m.kind === "angle" && pts.length >= 3) {
      const made = onAddAnnotation({
        type: "angle",
        points: pts.slice(0, 3),
        color: activeInk,
        slide: slideId,
        level: levelRef.current,
      });
      if (made) onSelect(made.id);
    }
    markDirty();
  }, [activeInk, markDirty, onAddAnnotation, onSelect, slideId]);

  // Wheel zoom must be attached natively with { passive: false }: React
  // registers wheel listeners passively at the root, so preventDefault in
  // JSX onWheel is a silent no-op (console warning + page zoom on Ctrl+wheel).
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const handler = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const p = { x: e.clientX - r.left, y: e.clientY - r.top };
      const factor = Math.exp(-e.deltaY * 0.0016);
      vpRef.current = zoomAt(vpRef.current, p.x, p.y, factor, minScale(), 8);
      markDirty();
    };
    el.addEventListener("wheel", handler, { passive: false });
    return () => el.removeEventListener("wheel", handler);
  }, [markDirty, minScale]);

  // Annotation changes (add / clear / undo / redo) have to repaint the
  // overlay: the render loop only redraws while `dirtyRef` is set, so without
  // this the canvas kept the old drawing until the next pointer event.
  useEffect(() => {
    markDirty();
  }, [annotations, selectedId, markDirty]);

  // Live auto-count preview changes must repaint even without touching the view.
  useEffect(() => {
    markDirty();
  }, [previewCells, markDirty]);

  useEffect(() => {
    // the toolbar is sized by the browser; re-place it once it has a layout
    markDirty();
    const id = requestAnimationFrame(() => markDirty());
    return () => cancelAnimationFrame(id);
  }, [selectedId, markDirty]);

  // Switching tools abandons an unfinished multi-click draft.
  useEffect(() => {
    multiRef.current = null;
    markDirty();
  }, [tool, markDirty]);

  // Enter finishes polygon / polyline drafts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (!multiRef.current) return;
      e.preventDefault();
      finishMulti();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [finishMulti, markDirty]);

  const startPan = (e: React.PointerEvent, p: Pt) => {
    gestureRef.current = {
      kind: "pan",
      x: p.x,
      y: p.y,
      vx: vpRef.current.tx,
      vy: vpRef.current.ty,
    };
    wrapRef.current?.setPointerCapture(e.pointerId);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!wrapRef.current) return;
    const p = localPos(e);
    const w0 = screenToLayer0(vpDraw.current, p.x, p.y);

    // middle / right button always pans, and so does any button while Space is held
    if (e.button === 1 || e.button === 2 || forcePan) {
      startPan(e, p);
      return;
    }

    // the count tool drops a marker on every click, even over existing marks;
    // it deliberately does not select the new marker so rapid counting stays unobstructed
    if (tool === "count") {
      if (selectedId) onSelect(null);
      onAddAnnotation({
        type: "count",
        points: [w0],
        color: countCategory?.color || activeInk,
        category: countCategory?.name,
        slide: slideId,
        level: levelRef.current,
      });
      markDirty();
      return;
    }

    // multi-click drafts keep receiving clicks until they finish
    const draft = multiRef.current;
    if (draft && (tool === "polygon" || tool === "polyline" || tool === "angle")) {
      if (e.detail >= 2) return;
      if (draft.kind === "polygon" && draft.pts.length >= 3) {
        const first = layer0ToScreen(vpDraw.current, draft.pts[0].x, draft.pts[0].y);
        if (Math.hypot(p.x - first.x, p.y - first.y) <= 10) {
          finishMulti();
          return;
        }
      }
      draft.pts = [...draft.pts, w0];
      draft.cursor = w0;
      markDirty();
      if (draft.kind === "angle" && draft.pts.length >= 3) finishMulti();
      return;
    }

    const hit = hitTest(p);

    if (hit) {
      // Clicking an annotation always selects it; the gesture that follows
      // depends on which part was hit.
      if (hit.id !== selectedId) onSelect(hit.id);
      const a = effective(annotations.find((x) => x.id === hit.id)!);
      if (hit.kind === "handle") {
        const hp = annotationHandlePoints(a);
        if (!hp || hit.index >= hp.length) return;
        let opp: Pt | null = null;
        if (a.type === "rect" || a.type === "ellipse") {
          if (a.points.length < 2) return;
          const corners = rectCorners(a.points[0], a.points[1]);
          opp = corners[(hit.index + 2) % 4];
        }
        gestureRef.current = {
          kind: "handle",
          id: a.id,
          index: hit.index,
          from: a.points.map((q) => ({ ...q })),
          opp,
          moved: false,
        };
        wrapRef.current.setPointerCapture(e.pointerId);
        return;
      }
      if (hit.kind === "shape") {
        // Dragging a shape moves it; a click without a drag only selects it.
        gestureRef.current = {
          kind: "moveshape",
          id: a.id,
          x: p.x,
          y: p.y,
          from: a.points.map((q) => ({ ...q })),
        };
        wrapRef.current.setPointerCapture(e.pointerId);
        return;
      }
      if (hit.kind === "label" && a.type === "measure") {
        gestureRef.current = {
          kind: "label",
          id: a.id,
          x: p.x,
          y: p.y,
          off: a.labelOff ?? [0, 0],
        };
        wrapRef.current.setPointerCapture(e.pointerId);
        return;
      }
      if (hit.kind === "end" && a.type === "measure" && a.points.length >= 2) {
        const other = a.points[hit.which === 0 ? 1 : 0];
        gestureRef.current = { kind: "end", id: a.id, which: hit.which, other };
        wrapRef.current.setPointerCapture(e.pointerId);
        return;
      }
      if (hit.kind === "text" && a.type === "text" && a.points.length) {
        gestureRef.current = {
          kind: "move",
          id: a.id,
          x: p.x,
          y: p.y,
          from: a.points[0],
        };
        wrapRef.current.setPointerCapture(e.pointerId);
        return;
      }
      if (hit.kind === "mark" && a.type === "measure" && a.marks) {
        onUpdateAnnotation(a.id, {
          marks: a.marks.filter((_, i) => i !== hit.index),
        });
        return;
      }
      if (hit.kind === "line" && a.type === "measure" && a.id === selectedId && markArm) {
        onUpdateAnnotation(a.id, {
          marks: [...(a.marks ?? []), { t: hit.t }],
        });
        setMarkArm(false);
        return;
      }
      if (tool === "pan" || hit.kind === "line" || hit.kind === "label") {
        // empty drag on a selected annotation pans, so the surface stays usable
        if (tool === "pan") {
          startPan(e, p);
        } else {
          markDirty();
        }
        return;
      }
      return;
    }

    // empty canvas: drop any selection and start the active tool
    if (selectedId) onSelect(null);
    if (tool === "polygon" || tool === "polyline" || tool === "angle") {
      multiRef.current = { kind: tool, pts: [w0], cursor: w0 };
      markDirty();
      return;
    }
    if (tool === "measure") {
      gestureRef.current = { kind: "draft", a: w0, b: w0 };
      wrapRef.current.setPointerCapture(e.pointerId);
      markDirty();
      return;
    }
    if (tool === "text") {
      onTextRequest(w0);
      return;
    }
    if (tool === "pan") {
      startPan(e, p);
      return;
    }
    gestureRef.current = { kind: "draw", pts: [w0] };
    wrapRef.current.setPointerCapture(e.pointerId);
    markDirty();
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const p = localPos(e);
    const w0 = screenToLayer0(vpDraw.current, p.x, p.y);
    hoverRef.current = { x: Math.round(w0.x), y: Math.round(w0.y) };
    // The readout follows the pointer on a still image too, which is exactly
    // when nothing redraws and this loop would otherwise stay silent.
    if (!gestureRef.current && performance.now() - lastEmit.current > 50) {
      lastEmit.current = performance.now();
      emitStatus();
    }
    const g = gestureRef.current;

    if (!g) {
      const draft = multiRef.current;
      if (draft) {
        draft.cursor = w0;
        const el = wrapRef.current;
        if (el) el.style.cursor = "crosshair";
        markDirty();
        return;
      }
      // hover feedback: move-able annotations advertise themselves
      const hit = hitTest(p);
      const nextHover = hit?.id ?? null;
      if (hoverIdRef.current !== nextHover) {
        hoverIdRef.current = nextHover;
        markDirty();
      }
      const el = wrapRef.current;
      if (el) {
        el.style.cursor = markArm
          ? "crosshair"
          : hit?.kind === "label" ||
              hit?.kind === "text" ||
              hit?.kind === "end" ||
              hit?.kind === "handle"
            ? "move"
            : hit
              ? "pointer"
              : tool === "pan" || forcePan
                ? "grab"
                : "crosshair";
      }
      return;
    }

    if (g.kind === "pan") {
      vpRef.current = {
        ...vpRef.current,
        tx: g.vx + (p.x - g.x),
        ty: g.vy + (p.y - g.y),
      };
      markDirty();
      return;
    }
    if (g.kind === "draft") {
      g.b = w0;
      markDirty();
      return;
    }
    if (g.kind === "draw") {
      if (tool === "freehand") g.pts.push(w0);
      else g.pts = [g.pts[0], w0];
      markDirty();
      return;
    }
    if (g.kind === "label") {
      liveRef.current = {
        id: g.id,
        patch: { labelOff: [g.off[0] + (p.x - g.x), g.off[1] + (p.y - g.y)] },
      };
      markDirty();
      return;
    }
    if (g.kind === "end") {
      const pts = g.which === 0 ? [w0, g.other] : [g.other, w0];
      liveRef.current = { id: g.id, patch: { points: pts } };
      markDirty();
      return;
    }
    if (g.kind === "move") {
      const start = screenToLayer0(vpDraw.current, g.x, g.y);
      const dx = w0.x - start.x;
      const dy = w0.y - start.y;
      liveRef.current = {
        id: g.id,
        patch: {
          points: [{ x: g.from.x + dx, y: g.from.y + dy }],
        },
      };
      markDirty();
      return;
    }
    if (g.kind === "moveshape") {
      const start = screenToLayer0(vpDraw.current, g.x, g.y);
      const dx = w0.x - start.x;
      const dy = w0.y - start.y;
      liveRef.current = {
        id: g.id,
        patch: { points: g.from.map((q) => ({ x: q.x + dx, y: q.y + dy })) },
      };
      markDirty();
      return;
    }
    if (g.kind === "handle") {
      const pts = g.opp
        ? [g.opp, w0]
        : g.from.map((q, i) => (i === g.index ? w0 : q));
      g.moved = true;
      liveRef.current = { id: g.id, patch: { points: pts } };
      markDirty();
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const g = gestureRef.current;
    gestureRef.current = null;
    if (wrapRef.current?.hasPointerCapture(e.pointerId)) {
      wrapRef.current.releasePointerCapture(e.pointerId);
    }
    if (!g) return;

    if (g.kind === "draft") {
      const a = g.a;
      const b = g.b;
      const span = Math.hypot(
        (b.x - a.x) * vpRef.current.scale,
        (b.y - a.y) * vpRef.current.scale,
      );
      if (span >= 4) {
        const made = onAddAnnotation({
          type: "measure",
          points: [a, b],
          color: activeInk,
          level: levelRef.current,
          slide: slideId,
        });
        if (made) onSelect(made.id);
      }
      markDirty();
      return;
    }

    if (g.kind === "draw") {
      const pts = g.pts;
      if (pts.length >= 2) {
        const type =
          tool === "rect"
            ? "rect"
            : tool === "ellipse"
              ? "ellipse"
              : tool === "arrow"
                ? "arrow"
                : "freehand";
        onAddAnnotation({
          type,
          points: pts,
          color: activeInk,
          level: levelRef.current,
          slide: slideId,
        });
      }
      markDirty();
      return;
    }

    if (g.kind === "handle") {
      const live = liveRef.current;
      liveRef.current = null;
      if (g.moved && live && live.id === g.id) onUpdateAnnotation(live.id, live.patch);
      markDirty();
      return;
    }

    if (g.kind === "moveshape") {
      const at = localPos(e);
      if (Math.hypot(at.x - g.x, at.y - g.y) < 2) {
        // a click without a drag only selects; nothing to commit
        liveRef.current = null;
        markDirty();
        return;
      }
    }

    if (g.kind === "label" || g.kind === "end" || g.kind === "move" || g.kind === "moveshape") {
      const live = liveRef.current;
      liveRef.current = null;
      if (live && live.id === g.id) onUpdateAnnotation(live.id, live.patch);
      markDirty();
    }
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const p = localPos(e);
    if (multiRef.current && (tool === "polygon" || tool === "polyline")) {
      finishMulti();
      return;
    }
    if (multiRef.current && tool === "angle") return;
    const hit = hitTest(p);
    if (hit) {
      const a = annotations.find((x) => x.id === hit.id);
      if (a?.type === "text") {
        onEditText(a.id);
        return;
      }
    }
    vpRef.current = zoomAt(vpRef.current, p.x, p.y, 1.6, minScale(), 8);
    markDirty();
  };

  const selRaw = selectedId ? annotations.find((a) => a.id === selectedId) ?? null : null;
  const sel = selRaw && !allHidden && !selRaw.hidden ? selRaw : null;
  const tbBtn =
    "inline-flex h-6 items-center justify-center gap-1 rounded px-1.5 text-[11px] transition-colors hover:bg-white/10";

  return (
    <div
      ref={wrapRef}
      className="viewer-surface absolute inset-0"
      style={{ cursor: tool === "pan" || forcePan ? "grab" : "crosshair" }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
      onContextMenu={(e) => e.preventDefault()}
    >
      <canvas ref={tileRef} style={{ filter: tileFilter }} />
      <canvas ref={overlayRef} style={{ pointerEvents: "none" }} />
      {adjNeutral ? null : (
        <svg
          aria-hidden="true"
          width="0"
          height="0"
          style={{ position: "absolute", width: 0, height: 0, pointerEvents: "none", overflow: "hidden" }}
        >
          <defs>
            <filter id={gammaFilterId} colorInterpolationFilters="sRGB">
              <feComponentTransfer>
                <feFuncR type="gamma" amplitude={1} exponent={1 / gammaValue} offset={0} />
                <feFuncG type="gamma" amplitude={1} exponent={1 / gammaValue} offset={0} />
                <feFuncB type="gamma" amplitude={1} exponent={1 / gammaValue} offset={0} />
              </feComponentTransfer>
            </filter>
          </defs>
        </svg>
      )}
      {sel && (
        <div
          ref={toolbarRef}
          className="pointer-events-auto absolute left-0 top-0 z-30 flex items-center gap-0.5 rounded-md border border-[var(--viewer-label-border)] bg-[var(--viewer-label-bg)] px-1 py-0.5 text-[var(--viewer-label-ink)] shadow-sm backdrop-blur-[8px]"
          style={{ visibility: "hidden" }}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
        >
          {sel.type === "measure" && (
            <>
              <button
                type="button"
                className={tbBtn + (markArm ? " text-primary" : "")}
                style={markArm ? { color: sel.color } : undefined}
                title={markArm ? t("viewer.markArmTitle") : t("viewer.markTitle")}
                onClick={() => setMarkArm((v) => !v)}
              >
                <Plus size={12} strokeWidth={2} />
                {t("viewer.mark")}
              </button>
              <div className="mx-0.5 h-4 w-px bg-[var(--viewer-label-border)]" />
            </>
          )}
          {sel.type === "text" && (
            <>
              <button
                type="button"
                className={tbBtn}
                title={t("viewer.smaller")}
                onClick={() =>
                  onUpdateAnnotation(sel.id, {
                    size: Math.max(9, Math.round((sel.size ?? 15) - 2)),
                  })
                }
              >
                A−
              </button>
              <button
                type="button"
                className={tbBtn + " text-[13px]"}
                title={t("viewer.larger")}
                onClick={() =>
                  onUpdateAnnotation(sel.id, {
                    size: Math.min(72, Math.round((sel.size ?? 15) + 2)),
                  })
                }
              >
                A+
              </button>
              <div className="mx-0.5 h-4 w-px bg-[var(--viewer-label-border)]" />
            </>
          )}
          {(sel.type === "rect" || sel.type === "polygon") && onAutoCountAnnotation && (
            <>
              <button
                type="button"
                className={tbBtn}
                title={t("viewer.autoCountTitle")}
                onClick={() => onAutoCountAnnotation(sel.id)}
              >
                <ScanSearch size={12} strokeWidth={1.8} />
                {t("viewer.autoCount")}
              </button>
              <div className="mx-0.5 h-4 w-px bg-[var(--viewer-label-border)]" />
            </>
          )}
          <button
            type="button"
            className={tbBtn}
            title={sel.type === "count" ? t("viewer.editLabel") : t("viewer.editLabelNote")}
            onClick={() => onEditText(sel.id)}
          >
            <Type size={12} strokeWidth={1.8} />
            {sel.type === "count" ? t("viewer.label") : t("viewer.note")}
          </button>
          <div className="mx-0.5 h-4 w-px bg-[var(--viewer-label-border)]" />
          {TEXT_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              title={t("viewer.color")}
              onClick={() => onUpdateAnnotation(sel.id, { color: c })}
              className="h-4 w-4 rounded-full border border-black/25"
              style={{
                background: c,
                boxShadow: sel.color === c ? "0 0 0 2px var(--viewer-label-ink)" : undefined,
              }}
            />
          ))}
          <div className="mx-0.5 h-4 w-px bg-[var(--viewer-label-border)]" />
          <button
            type="button"
            className={tbBtn + " text-[var(--danger)]"}
            title={t("viewer.deleteTitle")}
            onClick={() => {
              onRemoveAnnotation(sel.id);
              onSelect(null);
            }}
          >
            <Trash2 size={12} strokeWidth={1.8} />
            {t("viewer.delete")}
          </button>
        </div>
      )}
    </div>
  );
});
