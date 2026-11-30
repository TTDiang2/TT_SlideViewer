import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Plus, Trash2, Type } from "lucide-react";
import { getTiles } from "@/lib/ipc";
import { TileCache, tileCache } from "@/lib/tileCache";
import { SeamMap, type SeamTable } from "@/lib/seam";
import {
  clamp,
  DEFAULT_GRID_H,
  DEFAULT_GRID_W,
  DEFAULT_TILE_H,
  DEFAULT_TILE_W,
  fitScale,
  formatUm,
  layer0Distance,
  layer0ToScreen,
  pickLevel,
  screenToLayer0,
  visibleLayer0,
  zoomAt,
  type Rect,
  type Viewport,
} from "@/lib/coords";
import type { Annotation, Pt, Tool } from "@/lib/types";

export interface ViewerStatus {
  level: number;
  scale: number;
  x: number;
  y: number;
}

export interface ViewerHandle {
  fit: () => void;
  actualSize: () => void;
  zoomBy: (factor: number) => void;
  setViewport: (vp: Viewport) => void;
  getViewport: () => Viewport;
  getSize: () => { w: number; h: number };
  /** layer-0 point currently at the centre of the viewport */
  getCenter: () => Pt;
  /** show `scale` screen px per layer-0 px, with layer-0 point `p` at the centre */
  setCenter: (p: Pt, scale: number) => void;
  cancel: () => void;
  exportImage: (rect: Rect | null, targetLevel?: number) => Promise<Blob | null>;
}

interface Props {
  slideId: string;
  levels: number[];
  mpp: number;
  bbox: [number, number, number, number];
  canvasW: number;
  canvasH: number;
  /** per-level scanner-overlap table; null = nominal tile grid */
  seamTable?: SeamTable | null;
  /** 0 = standard, 1 = one level finer, 8 = always layer 0 */
  levelBias?: number;
  /**
   * Tile size and index grid of this slide, as reported by slide_info from
   * Slidedat.ini. They differ between scanners, so nothing here may assume
   * the defaults.
   */
  tileW?: number;
  tileH?: number;
  gridW?: number;
  gridH?: number;
  /** hold-Space panning: a drag pans whatever tool is active */
  forcePan?: boolean;
  /** click-to-mark mode: hover snaps to the nearest tile boundary */
  seamPick?: boolean;
  onSeamPick?: (axis: "row" | "col", index: number, level: number, at: { x: number; y: number }) => void;
  tool: Tool;
  annotations: Annotation[];
  color: string;
  selectedId: string | null;
  onStatus: (s: ViewerStatus) => void;
  onView: (vp: Viewport, size: { w: number; h: number }) => void;
  onAddAnnotation: (a: Omit<Annotation, "id">) => Annotation | void;
  onUpdateAnnotation: (id: string, patch: Partial<Annotation>) => void;
  onRemoveAnnotation: (id: string) => void;
  onSelect: (id: string | null) => void;
  onTextRequest: (p: Pt) => void;
  onEditText: (id: string) => void;
  /** a tile batch could not be read (for example the data folder went away) */
  onTileError?: (message: string) => void;
}

/** Read a theme token as a canvas-usable color; falls back if missing. */
function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/* ------------------------------------------------------------------ maths */

const LABEL_FONT = "11px Inter, system-ui, sans-serif";
const TEXT_STACK = 'Inter, "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif';
/** Ink choices offered when a text annotation is selected. */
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

function isShape(t: Annotation["type"]) {
  return t === "rect" || t === "arrow" || t === "freehand";
}

/**
 * Does the pointer touch a shape?  An unselected shape answers only on its
 * outline, so the area it encloses stays free for panning; once selected it
 * answers anywhere inside as well, which is what makes it draggable.
 */
function shapeHit(p: Pt, a: Annotation, vp: Viewport, selected: boolean): boolean {
  const pts = a.points.map((q) => layer0ToScreen(vp, q.x, q.y));
  if (a.type === "rect" && pts.length >= 2) {
    const r = normRect(pts[0], pts[1]);
    return selected ? inRect(p, r, 6) : distToRectOutline(p, r) <= 6;
  }
  return pts.length >= 2 && distToPolyline(p, pts) <= (selected ? 9 : 6);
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
  | { kind: "mark"; id: string; index: number };

type Gesture =
  | { kind: "pan"; x: number; y: number; vx: number; vy: number }
  | { kind: "draft"; a: Pt; b: Pt }
  | { kind: "draw"; pts: Pt[] }
  | { kind: "label"; id: string; x: number; y: number; off: [number, number] }
  | { kind: "move"; id: string; x: number; y: number; from: Pt }
  | { kind: "moveshape"; id: string; x: number; y: number; from: Pt[] }
  | { kind: "end"; id: string; which: 0 | 1; other: Pt };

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
    seamTable,
    levelBias = 0,
    tileW = DEFAULT_TILE_W,
    tileH = DEFAULT_TILE_H,
    gridW = DEFAULT_GRID_W,
    gridH = DEFAULT_GRID_H,
    forcePan = false,
    seamPick,
    onTileError,
    onSeamPick,
    tool,
    annotations,
    color,
    selectedId,
    onStatus,
    onView,
    onAddAnnotation,
    onUpdateAnnotation,
    onRemoveAnnotation,
    onSelect,
    onTextRequest,
    onEditText,
  } = props;

  /** index of the deepest pyramid level this slide has */
  const topLevel = levels.length ? Math.max(...levels) : 0;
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
  /** seam map cache keyed by "level|rev" so the draw loop does not re-sort */
  const seamRef = useRef(new Map<string, SeamMap>());
  const seamRevRef = useRef(0);
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const onViewRef = useRef(onView);
  onViewRef.current = onView;
  const onTileErrorRef = useRef(onTileError);
  onTileErrorRef.current = onTileError;
  /** boundary the pointer is currently snapped to (seam-pick mode) */
  const seamHoverRef = useRef<{ axis: "row" | "col"; index: number; at: number } | null>(null);
  /** in-flight seam-pick gesture: a press may become a strike along the seam */
  const seamDragRef = useRef<{ axis: "row" | "col"; index: number; x: number; y: number; moved: boolean } | null>(null);
  const [markArm, setMarkArm] = useState(false);

  const markDirty = useCallback(() => {
    dirtyRef.current = true;
  }, []);

  useEffect(() => {
    // The correction changes the tile pitch, so keeping tx/ty would make the
    // image jump when a measurement lands.  Anchor the content point at the
    // middle of the viewport instead.
    const vp = vpRef.current;
    const { w, h } = sizeRef.current;
    const k = levelRef.current;
    const step = 1 << k;
    const s = vp.scale * step;
    let centre: { x: number; y: number } | null = null;
    if (s > 0 && w > 0 && h > 0) {
      const old = seamRef.current.get(`${k}|${seamRevRef.current}`);
      centre = old
        ? old.fromCorrected((w / 2 - vp.tx) / s, (h / 2 - vp.ty) / s)
        : { x: ((w / 2 - vp.tx) / s) * step, y: ((h / 2 - vp.ty) / s) * step };
    }
    seamRevRef.current += 1;
    seamRef.current.clear();
    if (centre && s > 0 && w > 0 && h > 0) {
      const c = seamMapFor(k).toCorrected(centre.x, centre.y);
      vpRef.current = { ...vp, tx: w / 2 - c.x * s, ty: h / 2 - c.y * s };
      onViewRef.current(vpRef.current, sizeRef.current);
    }
    dirtyRef.current = true;
    // seamMapFor closes over this table; it is re-read on every change of it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seamTable]);

  const effective = useCallback((a: Annotation): Annotation => {
    const live = liveRef.current;
    return live && live.id === a.id ? { ...a, ...live.patch } : a;
  }, []);

  /* ---------------------------------------------------------------- render */

  /** Seam map for a level, cached until the table or the canvas size changes. */
  const seamMapFor = useCallback(
    (k: number) => {
      const step = 1 << k;
      const nCols = Math.ceil(canvasW / (tileW * step)) + 2;
      const nRows = Math.ceil(canvasH / (tileH * step)) + 2;
      const key = `${k}|${seamRevRef.current}`;
      let m = seamRef.current.get(key);
      if (!m) {
        m = new SeamMap(seamTable ?? null, step, nCols, nRows, tileW, tileH);
        seamRef.current.set(key, m);
      }
      return m;
    },
    [canvasW, canvasH, seamTable, tileH, tileW],
  );

  /** Nearest tile boundary to a screen point, within `pad` px. */
  const nearestBoundary = useCallback(
    (px: number, py: number, pad = 26) => {
      const vp = vpDraw.current;
      const seam = vp.seam;
      const step = 1 << levelRef.current;
      const s = vp.scale * step;
      if (!(s > 0)) return null;
      const cx = (px - vp.tx) / s;
      const cy = (py - vp.ty) / s;
      const gx = seam ? seam.indexAtX(cx) : Math.floor(cx / tileW);
      const gy = seam ? seam.indexAtY(cy) : Math.floor(cy / tileH);
      const offX = (i: number) => (seam ? seam.offX(i) : i * tileW);
      const offY = (i: number) => (seam ? seam.offY(i) : i * tileH);
      const best = { d: pad + 1, hit: null as null | { axis: "row" | "col"; index: number; at: number } };
      for (const [i, key] of [
        [gx, gx - 1],
        [gx + 1, gx],
      ] as const) {
        if (key < 0) continue;
        const x = vp.tx + offX(i) * s;
        const d = Math.abs(x - px);
        if (d < best.d) best.d = d, (best.hit = { axis: "col", index: key, at: x });
      }
      for (const [i, key] of [
        [gy, gy - 1],
        [gy + 1, gy],
      ] as const) {
        if (key < 0) continue;
        const y = vp.ty + offY(i) * s;
        const d = Math.abs(y - py);
        if (d < best.d) best.d = d, (best.hit = { axis: "row", index: key, at: y });
      }
      return best.hit;
    },
    [],
  );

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

    const k = pickLevel(levels, vpRaw.scale, levelBias);
    levelRef.current = k;
    const step = 1 << k;
    const s = vpRaw.scale * step; // screen px per level-k px
    const ox = Math.round(vpRaw.tx * dpr) / dpr;
    const oy = Math.round(vpRaw.ty * dpr) / dpr;
    // Tile positions come from the scan's own content pitch: normally
    // 303x253, but where the scanner duplicated content the row/column is
    // shorter, and drawing it at the nominal pitch would show that band
    // twice.  Boundaries are snapped to whole device pixels, so neighbouring
    // tiles share an edge exactly - no gaps, no cumulative drift.
    const seam = seamMapFor(k);
    // Overlay and hit testing go through the very same transform, so
    // annotations stay glued to the pixels they annotate.
    const vp: Viewport = { scale: vpRaw.scale, tx: ox, ty: oy, seam };
    vpDraw.current = vp;
    const bx = (i: number) => Math.round((ox + seam.offX(i) * s) * dpr) / dpr;
    const by = (j: number) => Math.round((oy + seam.offY(j) * s) * dpr) / dpr;

    ctx.imageSmoothingEnabled = s * dpr < 1;
    ctx.imageSmoothingQuality = "high";

    const gx0 = Math.max(0, seam.indexAtX((0 - ox) / s) - 1);
    const gy0 = Math.max(0, seam.indexAtY((0 - oy) / s) - 1);
    const gx1 = seam.indexAtX((w - ox) / s) + 1;
    const gy1 = seam.indexAtY((h - oy) / s) + 1;

    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        if (gx < 0 || gy < 0) continue;
        const xs = seam.segmentsX(gx);
        const ys = seam.segmentsY(gy);
        if (xs.length === 0 || ys.length === 0) continue;
        const dx = bx(gx);
        const dy = by(gy);
        const dw = Math.max(1 / dpr, bx(gx + 1) - dx);
        const dh = Math.max(1 / dpr, by(gy + 1) - dy);
        if (dx > w || dy > h || dx + dw < 0 || dy + dh < 0) continue;
        const bmp = tileCache.get(TileCache.key(slideId, k, gx, gy));
        if (bmp) {
          // A coarse tile can contain several camera-photo boundaries. Draw
          // every kept run separately; one trailing crop cannot remove the
          // duplicated bands inside the tile.
          for (const xr of xs) {
            const x0 = Math.round((ox + xr.d0 * s) * dpr) / dpr;
            const x1 = Math.round((ox + xr.d1 * s) * dpr) / dpr;
            if (x1 <= x0 || xr.s1 <= xr.s0) continue;
            for (const yr of ys) {
              const y0 = Math.round((oy + yr.d0 * s) * dpr) / dpr;
              const y1 = Math.round((oy + yr.d1 * s) * dpr) / dpr;
              if (y1 <= y0 || yr.s1 <= yr.s0) continue;
              ctx.drawImage(
                bmp,
                xr.s0 - gx * tileW,
                yr.s0 - gy * tileH,
                xr.s1 - xr.s0,
                yr.s1 - yr.s0,
                x0,
                y0,
                x1 - x0,
                y1 - y0,
              );
            }
          }
          continue;
        }
        // A coarse cached ancestor is only a transient loading fallback. The
        // final pixels above always use the exact multi-segment geometry.
        let drawn = false;
        for (let d = 1; k + d <= topLevel; d++) {
          const pk = k + d;
          const px = gx >> d;
          const py = gy >> d;
          const pb = tileCache.peek(TileCache.key(slideId, pk, px, py));
          if (pb) {
            const qw = tileW / (1 << d);
            const qh = tileH / (1 << d);
            ctx.imageSmoothingEnabled = true;
            ctx.drawImage(
              pb,
              (gx & ((1 << d) - 1)) * qw,
              (gy & ((1 << d) - 1)) * qh,
              qw,
              qh,
              dx,
              dy,
              dw,
              dh,
            );
            drawn = true;
            break;
          }
        }
        if (!drawn) {
          ctx.fillStyle = missingColor;
          ctx.fillRect(dx, dy, dw + 1, dh + 1);
        }
      }
    }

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
      oc.restore();
    };

    oc.save();
    oc.lineCap = "round";
    oc.lineJoin = "round";

    for (const raw of annotations) {
      const a = effective(raw);
      const isSel = a.id === selectedId;
      if (a.type === "measure") {
        drawMeasure(a, isSel);
        continue;
      }
      if (a.type === "text") {
        drawText(a, isSel);
        continue;
      }
      const pts = a.points.map(toScreen);
      oc.strokeStyle = a.color || accent;
      oc.fillStyle = a.color || accent;
      oc.lineWidth = 1.5;
      if (a.type === "rect" && pts.length >= 2) {
        const [p, q] = pts;
        oc.strokeRect(
          Math.min(p.x, q.x),
          Math.min(p.y, q.y),
          Math.abs(q.x - p.x),
          Math.abs(q.y - p.y),
        );
        if (isSel) {
          oc.setLineDash([4, 3]);
          oc.strokeRect(
            Math.min(p.x, q.x) - 3,
            Math.min(p.y, q.y) - 3,
            Math.abs(q.x - p.x) + 6,
            Math.abs(q.y - p.y) + 6,
          );
          oc.setLineDash([]);
        }
        oc.font = LABEL_FONT;
        if (a.text) oc.fillText(a.text, Math.min(p.x, q.x), Math.min(p.y, q.y) - 5);
      } else if (a.type === "arrow" && pts.length >= 2) {
        const [p, q] = pts;
        const ang = Math.atan2(q.y - p.y, q.x - p.x);
        const hl = 9;
        oc.beginPath();
        oc.moveTo(p.x, p.y);
        oc.lineTo(q.x, q.y);
        oc.moveTo(q.x, q.y);
        oc.lineTo(q.x - hl * Math.cos(ang - 0.4), q.y - hl * Math.sin(ang - 0.4));
        oc.moveTo(q.x, q.y);
        oc.lineTo(q.x - hl * Math.cos(ang + 0.4), q.y - hl * Math.sin(ang + 0.4));
        if (isSel) selectionHalo(oc);
        oc.stroke();
        oc.font = LABEL_FONT;
        if (a.text) oc.fillText(a.text, q.x + 6, q.y - 6);
      } else if (a.type === "freehand" && pts.length > 1) {
        oc.beginPath();
        oc.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) oc.lineTo(pts[i].x, pts[i].y);
        if (isSel) selectionHalo(oc);
        oc.stroke();
      }
      if (isSel && (a.type === "arrow" || a.type === "freehand")) {
        // handles on the end points: the visible sign that the shape is selected
        for (const q of [pts[0], pts[pts.length - 1]]) {
          oc.fillStyle = "#ffffff";
          oc.strokeStyle = a.color || accent;
          oc.lineWidth = 1.5;
          oc.beginPath();
          oc.rect(q.x - 4.5, q.y - 4.5, 9, 9);
          oc.fill();
          oc.stroke();
        }
      }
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
    // live preview for rect / arrow / freehand — the shape has to be visible
    // while the mouse is down, not only after it is released
    if (g?.kind === "draw" && g.pts.length) {
      const pts = g.pts.map(toScreen);
      const ink = color || accent;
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
    }

    /* ------------------------- floating toolbar anchored to the selection */
    const tb = toolbarRef.current;
    if (tb) {
      const target = selectedId ? annotations.find((a) => a.id === selectedId) : null;
      let box: Rect | null = null;
      if (target) {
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
    // seam-pick: show which boundary the pointer has snapped to
    const sh = seamPick ? seamHoverRef.current : null;
    if (sh) {
      oc.save();
      oc.strokeStyle = accent;
      oc.lineWidth = 2;
      oc.setLineDash([7, 5]);
      oc.beginPath();
      if (sh.axis === "col") {
        const x = Math.round(sh.at) + 0.5;
        oc.moveTo(x, -1);
        oc.lineTo(x, h + 1);
      } else {
        const y = Math.round(sh.at) + 0.5;
        oc.moveTo(-1, y);
        oc.lineTo(w + 1, y);
      }
      oc.stroke();
      oc.restore();
    }

    oc.restore();
  }, [annotations, color, effective, levelBias, levels, mpp, seamMapFor, seamPick, selectedId, slideId, tileH, tileW, tool]);

  /* --------------------------------------------------------------- fetching */

  const ensure = useCallback(
    (k: number, gx0: number, gy0: number, gx1: number, gy1: number): Promise<void> => {
      if (!levels.includes(k)) return Promise.resolve();
      // Coarse overview levels legitimately extend past the level-0 canvas
      // (they carry the slide background), so only clamp to the grid and to
      // non-negative coordinates.
      const a = Math.max(0, Math.min(gx0, gridW - 1));
      const b = Math.max(0, Math.min(gy0, gridH - 1));
      const c = Math.max(0, Math.min(gx1, gridW - 1));
      const d = Math.max(0, Math.min(gy1, gridH - 1));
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
      // One batch returns at most 600 tiles (backend cap). A large viewport
      // that is finely supersampled asks for more than that, so sweep it in
      // strips that cannot reach the cap: everything past the cap would
      // otherwise be taken for "no such tile" and never be requested again.
      const rowsPerBatch = Math.max(1, Math.floor(400 / (c - a + 1)));
      const run = async () => {
        for (let y0 = b; y0 <= d; y0 += rowsPerBatch) {
          const y1 = Math.min(y0 + rowsPerBatch - 1, d);
          const list = await getTiles(slideId, k, a, y0, c, y1);
          await Promise.all(
            list.map((t) => tileCache.put(TileCache.key(slideId, k, t.x, t.y), t.data)),
          );
          // Anything this strip asked for and did not get back does not exist
          // at this level; remember it so the loop stops polling an empty region.
          const got = new Set(list.map((t) => `${t.x},${t.y}`));
          for (let y = y0; y <= y1; y++) {
            for (let x = a; x <= c; x++) {
              const cell = `${x},${y}`;
              if (!got.has(cell)) knownCells.add(cell);
            }
          }
          if (list.length) markDirty();
        }
      };
      return run()
        .catch((e) => onTileErrorRef.current?.(String(e)))
        .finally(() => inflight.current.delete(tag));
    },
    [gridH, gridW, levels, markDirty, slideId],
  );

  const scheduleFetch = useCallback(() => {
    const now = performance.now();
    if (now - lastFetch.current < 40) return;
    lastFetch.current = now;
    const { w, h } = sizeRef.current;
    const vp = vpRef.current;
    const k = pickLevel(levels, vp.scale, levelBias);
    const step = 1 << k;
    const s = vp.scale * step;
    const gx0 = Math.floor((0 - vp.tx) / (tileW * s)) - 2;
    const gy0 = Math.floor((0 - vp.ty) / (tileH * s)) - 2;
    const gx1 = Math.ceil((w - vp.tx) / (tileW * s)) + 2;
    const gy1 = Math.ceil((h - vp.ty) / (tileH * s)) + 2;
    ensure(k, gx0, gy0, gx1, gy1);
    // keep a coarser level hot: it is the fallback while zooming
    if (k < topLevel) ensure(Math.min(k + 2, topLevel), gx0 >> 2, gy0 >> 2, gx1 >> 2, gy1 >> 2);
  }, [ensure, levelBias, levels, tileH, tileW, topLevel]);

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
        // coarse pass first: whole slide at the lowest resolution
        const deep = 1 << topLevel;
        ensure(topLevel, 0, 0, Math.ceil(canvasW / (tileW * deep)), Math.ceil(canvasH / (tileH * deep)));
      }
      markDirty();
    });
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasW, canvasH, ensure, tileH, tileW, topLevel]);

  const fitNow = useCallback(() => {
    const { w, h } = sizeRef.current;
    if (!w || !h) return;
    const r: Rect = { x: bbox[0], y: bbox[1], w: bbox[2], h: bbox[3] };
    const sc = fitScale(w, h, r, 24);
    vpRef.current = {
      scale: sc,
      tx: w / 2 - (r.x + r.w / 2) * sc,
      ty: h / 2 - (r.y + r.h / 2) * sc,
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
        const cx = (w / 2 - vpRef.current.tx) / vpRef.current.scale;
        const cy = (h / 2 - vpRef.current.ty) / vpRef.current.scale;
        const sc = 1;
        vpRef.current = { scale: sc, tx: w / 2 - cx * sc, ty: h / 2 - cy * sc };
        markDirty();
      },
      zoomBy: (factor: number) => {
        const { w, h } = sizeRef.current;
        vpRef.current = zoomAt(vpRef.current, w / 2, h / 2, factor, minScale(), 8);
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
      setCenter: (p, scale) => {
        const { w, h } = sizeRef.current;
        // Place a layer-0 point through the geometry of the level this scale
        // is drawn at, so the content point stays put when the stitch table
        // arrives and the grid is remapped.
        const probe = seamMapFor(pickLevel(levels, scale, levelBias));
        const c = layer0ToScreen({ scale, tx: 0, ty: 0, seam: probe }, p.x, p.y);
        vpRef.current = { scale, tx: w / 2 - c.x, ty: h / 2 - c.y };
        markDirty();
      },
      cancel: () => {
        gestureRef.current = null;
        liveRef.current = null;
        setMarkArm(false);
        markDirty();
      },
      exportImage: async (rect, targetLevel) => {
        const vp = vpRef.current;
        const size = sizeRef.current;
        const k = targetLevel ?? pickLevel(levels, vp.scale, levelBias);
        const r = rect ?? visibleLayer0(vp, size.w, size.h);
        const step = 1 << k;
        // export in the same (corrected) geometry the screen uses
        const seam = seamMapFor(k);
        const c0 = seam.toCorrected(r.x, r.y);
        const c1 = seam.toCorrected(r.x + r.w, r.y + r.h);
        const w = Math.max(1, Math.round(c1.x - c0.x));
        const h = Math.max(1, Math.round(c1.y - c0.y));
        const gx0 = Math.max(0, seam.indexAtX(c0.x));
        const gy0 = Math.max(0, seam.indexAtY(c0.y));
        const gx1 = seam.indexAtX(c1.x);
        const gy1 = seam.indexAtY(c1.y);
        // get_tiles caps a batch at 600 tiles, so sweep the region in chunks
        // that stay under it; ensure() resolves once its batch has landed.
        const CHUNK_ROWS = 400;
        for (let by = gy0; by <= gy1; by += CHUNK_ROWS) {
          const yEnd = Math.min(by + CHUNK_ROWS - 1, gy1);
          const rows = yEnd - by + 1;
          const perBatch = Math.max(1, Math.floor(580 / rows));
          for (let bx = gx0; bx <= gx1; bx += perBatch) {
            await ensure(k, bx, by, Math.min(bx + perBatch - 1, gx1), yEnd);
          }
        }
        // Wait until every tile is cached (or give up after 8 s) so the
        // export never ships white gaps.
        const deadline = performance.now() + 8000;
        const knownExport = absentRef.current.get(`${slideId}|${k}`) ?? new Set<string>();
        for (;;) {
          let missing = 0;
          for (let gy = gy0; gy <= gy1 && missing === 0; gy++) {
            for (let gx = gx0; gx <= gx1; gx++) {
              if (knownExport.has(`${gx},${gy}`)) continue;
              if (!tileCache.peek(TileCache.key(slideId, k, gx, gy))) {
                missing++;
                break;
              }
            }
          }
          if (missing === 0 || performance.now() > deadline) break;
          await new Promise((res) => setTimeout(res, 120));
        }
        const cv = document.createElement("canvas");
        cv.width = w;
        cv.height = h;
        const cx = cv.getContext("2d")!;
        cx.fillStyle = "#ffffff";
        cx.fillRect(0, 0, w, h);
        cx.imageSmoothingEnabled = false;
        for (let gy = gy0; gy <= gy1; gy++) {
          for (let gx = gx0; gx <= gx1; gx++) {
            const bmp = tileCache.peek(TileCache.key(slideId, k, gx, gy));
            if (!bmp) continue;
            for (const xr of seam.segmentsX(gx)) {
              for (const yr of seam.segmentsY(gy)) {
                const sw = xr.s1 - xr.s0;
                const sh = yr.s1 - yr.s0;
                if (sw <= 0 || sh <= 0) continue;
                cx.drawImage(
                  bmp,
                  xr.s0 - gx * tileW,
                  yr.s0 - gy * tileH,
                  sw,
                  sh,
                  xr.d0 - c0.x,
                  yr.d0 - c0.y,
                  sw,
                  sh,
                );
              }
            }
          }
        }
        return new Promise((res) => cv.toBlob((b) => res(b), "image/png"));
      },
    }),
    [ensure, fitNow, levelBias, levels, markDirty, minScale, scheduleFetch, seamMapFor, slideId, tileH, tileW],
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
      const sel = selectedId ? annotations.find((a) => a.id === selectedId) : null;
      // the selection exposes extra affordances: label drag + endpoint handles
      if (sel) {
        const a = effective(sel);
        if (a.type === "measure" && a.points.length >= 2) {
          const box = measureLabel(oc, vp, a.points, mpp, a.labelOff);
          if (inRect(p, box.rect, 4)) return { kind: "label", id: a.id };
          const p0 = layer0ToScreen(vp, a.points[0].x, a.points[0].y);
          const p1 = layer0ToScreen(vp, a.points[1].x, a.points[1].y);
          if (dist(p, p0) <= 8) return { kind: "end", id: a.id, which: 0 };
          if (dist(p, p1) <= 8) return { kind: "end", id: a.id, which: 1 };
        }
        if (isShape(a.type) && shapeHit(p, a, vp, true)) return { kind: "shape", id: a.id };
      }
      for (let i = annotations.length - 1; i >= 0; i--) {
        const a = effective(annotations[i]);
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
        } else if (isShape(a.type) && shapeHit(p, a, vp, false)) {
          return { kind: "shape", id: a.id };
        } else if (a.type === "text" && a.points.length && (a.text ?? "").trim()) {
          const box = textBox(oc, vp, a);
          if (inRect(p, box.rect, 3)) return { kind: "text", id: a.id };
        }
      }
      return null;
    },
    [annotations, effective, mpp, selectedId],
  );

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

  useEffect(() => {
    // the toolbar is sized by the browser; re-place it once it has a layout
    markDirty();
    const id = requestAnimationFrame(() => markDirty());
    return () => cancelAnimationFrame(id);
  }, [selectedId, markDirty]);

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
    if (seamPick && e.button === 0) {
      // A press may be a single click or a stroke along the seam; both end in
      // the same "mark this boundary" call, decided on release.
      const hit = nearestBoundary(p.x, p.y);
      seamDragRef.current = hit ? { axis: hit.axis, index: hit.index, x: p.x, y: p.y, moved: false } : null;
      wrapRef.current?.setPointerCapture(e.pointerId);
      return;
    }
    const w0 = screenToLayer0(vpDraw.current, p.x, p.y);

    // middle / right button always pans, and so does any button while Space is held
    if (e.button === 1 || e.button === 2 || forcePan) {
      startPan(e, p);
      return;
    }

    const hit = hitTest(p);

    if (hit) {
      // Clicking an annotation always selects it; the gesture that follows
      // depends on which part was hit.
      if (hit.id !== selectedId) onSelect(hit.id);
      const a = effective(annotations.find((x) => x.id === hit.id)!);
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
    if (seamPick) {
      const hit = nearestBoundary(p.x, p.y);
      const drag = seamDragRef.current;
      if (drag && Math.hypot(p.x - drag.x, p.y - drag.y) > 6) drag.moved = true;
      const prev = seamHoverRef.current;
      const changed =
        !hit !== !prev || (!!hit && !!prev && (hit.axis !== prev.axis || hit.index !== prev.index));
      seamHoverRef.current = hit;
      if (changed) markDirty();
      const el = wrapRef.current;
      if (el) el.style.cursor = hit ? (hit.axis === "col" ? "col-resize" : "row-resize") : "crosshair";
      return;
    }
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
      // hover feedback: move-able annotations advertise themselves
      const hit = hitTest(p);
      const el = wrapRef.current;
      if (el) {
        el.style.cursor = markArm
          ? "crosshair"
          : hit?.kind === "label" || hit?.kind === "text" || hit?.kind === "end"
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
      const sc = vpDraw.current.scale || 1;
      liveRef.current = {
        id: g.id,
        patch: {
          points: [
            {
              x: g.from.x + (p.x - g.x) / sc,
              y: g.from.y + (p.y - g.y) / sc,
            },
          ],
        },
      };
      markDirty();
      return;
    }
    if (g.kind === "moveshape") {
      const sc = vpDraw.current.scale || 1;
      const dx = (p.x - g.x) / sc;
      const dy = (p.y - g.y) / sc;
      liveRef.current = {
        id: g.id,
        patch: { points: g.from.map((q) => ({ x: q.x + dx, y: q.y + dy })) },
      };
      markDirty();
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (seamDragRef.current) {
      const drag = seamDragRef.current;
      seamDragRef.current = null;
      const p = localPos(e);
      const hit = nearestBoundary(p.x, p.y);
      if (onSeamPick && hit) {
        const same = hit.axis === drag.axis && hit.index === drag.index;
        // a click marks where it landed; a stroke marks the seam it ran along
        if (same || Math.hypot(p.x - drag.x, p.y - drag.y) <= 6) {
          onSeamPick(hit.axis, hit.index, levelRef.current, { x: p.x, y: p.y });
        }
      }
      try {
        wrapRef.current?.releasePointerCapture(e.pointerId);
      } catch {
        /* the capture may already be gone */
      }
      return;
    }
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
          color,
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
        const type = tool === "rect" ? "rect" : tool === "arrow" ? "arrow" : "freehand";
        onAddAnnotation({
          type,
          points: pts,
          color,
          level: levelRef.current,
          slide: slideId,
        });
      }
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

  const sel = selectedId ? annotations.find((a) => a.id === selectedId) ?? null : null;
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
      <canvas ref={tileRef} />
      <canvas ref={overlayRef} style={{ pointerEvents: "none" }} />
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
                title={markArm ? "点击线段放置标记（Esc 取消）" : "在线段上添加标记"}
                onClick={() => setMarkArm((v) => !v)}
              >
                <Plus size={12} strokeWidth={2} />
                标记
              </button>
              <div className="mx-0.5 h-4 w-px bg-[var(--viewer-label-border)]" />
            </>
          )}
          {sel.type === "text" && (
            <>
              <button
                type="button"
                className={tbBtn}
                title="缩小字号"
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
                title="放大字号"
                onClick={() =>
                  onUpdateAnnotation(sel.id, {
                    size: Math.min(72, Math.round((sel.size ?? 15) + 2)),
                  })
                }
              >
                A+
              </button>
              <div className="mx-0.5 h-4 w-px bg-[var(--viewer-label-border)]" />
              {TEXT_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  title="文字颜色"
                  onClick={() => onUpdateAnnotation(sel.id, { color: c })}
                  className="h-4 w-4 rounded-full border border-black/25"
                  style={{
                    background: c,
                    boxShadow:
                      sel.color === c ? "0 0 0 2px var(--viewer-label-ink)" : undefined,
                  }}
                />
              ))}
              <div className="mx-0.5 h-4 w-px bg-[var(--viewer-label-border)]" />
            </>
          )}
          {isShape(sel.type) && (
            <>
              <button
                type="button"
                className={tbBtn}
                title="给这个标注加一段备注"
                onClick={() => onEditText(sel.id)}
              >
                <Type size={12} strokeWidth={1.8} />
                备注
              </button>
              <div className="mx-0.5 h-4 w-px bg-[var(--viewer-label-border)]" />
            </>
          )}
          <button
            type="button"
            className={tbBtn + " text-[var(--danger)]"}
            title="删除 (Delete)"
            onClick={() => {
              onRemoveAnnotation(sel.id);
              onSelect(null);
            }}
          >
            <Trash2 size={12} strokeWidth={1.8} />
            删除
          </button>
        </div>
      )}
    </div>
  );
});
