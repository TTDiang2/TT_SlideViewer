/** Pure geometry, measurement and annotation-metric helpers. */
import { formatUm } from "./coords";
import type { Annotation, Pt } from "./types";
import { COUNT_CATEGORIES } from "./types";

const isCalibrated = (mpp: number): boolean => Number.isFinite(mpp) && mpp > 0;

const dist = (a: Pt, b: Pt): number => Math.hypot(b.x - a.x, b.y - a.y);

/** Format an area in µm², switching to mm² at 1,000,000 µm². */
export function formatArea(um2: number): string {
  const v = Number.isFinite(um2) ? Math.abs(um2) : 0;
  if (v >= 1_000_000) {
    const mm2 = v / 1_000_000;
    return `${mm2.toFixed(mm2 >= 10 ? 0 : 2)} mm²`;
  }
  if (v >= 10) return `${v.toFixed(0)} µm²`;
  return `${v.toFixed(1)} µm²`;
}

/** Format an angle in degrees, e.g. `63.4°`. */
export function formatAngle(deg: number): string {
  const v = Number.isFinite(deg) ? deg : 0;
  return `${v.toFixed(1)}°`;
}

function formatPx(v: number): string {
  const n = Number.isFinite(v) ? Math.abs(v) : 0;
  return n >= 10 ? `${n.toFixed(0)} px` : `${n.toFixed(1)} px`;
}

function formatPx2(v: number): string {
  const n = Number.isFinite(v) ? Math.abs(v) : 0;
  return n >= 10 ? `${n.toFixed(0)} px²` : `${n.toFixed(1)} px²`;
}

/** Shoelace area of a polygon in px²; returns 0 for fewer than 3 points. */
export function polygonAreaPx2(points: Pt[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    sum += points[j].x * points[i].y - points[i].x * points[j].y;
  }
  return Math.abs(sum) / 2;
}

/** Closed-loop length of a polygon in px. */
export function polygonPerimeterPx(points: Pt[]): number {
  if (points.length < 2) return 0;
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    total += dist(points[i], points[(i + 1) % points.length]);
  }
  return total;
}

/** Open path length of a polyline in px. */
export function polylineLengthPx(points: Pt[]): number {
  if (points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i++) total += dist(points[i - 1], points[i]);
  return total;
}

export interface RectMetrics {
  wPx: number;
  hPx: number;
  areaPx2: number;
  perimeterPx: number;
  wUm?: number;
  hUm?: number;
  areaUm2?: number;
  perimeterUm?: number;
}

/** Metrics of the axis-aligned rectangle defined by two opposite corners. */
export function rectMetrics(p0: Pt, p1: Pt, mpp: number): RectMetrics {
  const wPx = Math.abs(p1.x - p0.x);
  const hPx = Math.abs(p1.y - p0.y);
  const areaPx2 = wPx * hPx;
  const perimeterPx = 2 * (wPx + hPx);
  const base: RectMetrics = { wPx, hPx, areaPx2, perimeterPx };
  if (!isCalibrated(mpp)) return base;
  return {
    ...base,
    wUm: wPx * mpp,
    hUm: hPx * mpp,
    areaUm2: areaPx2 * mpp * mpp,
    perimeterUm: perimeterPx * mpp,
  };
}

export interface EllipseMetrics {
  rxPx: number;
  ryPx: number;
  areaPx2: number;
  perimeterPx: number;
  areaUm2?: number;
  perimeterUm?: number;
}

/** Metrics of the ellipse inscribed in the bounding box `[p0, p1]`. */
export function ellipseMetrics(p0: Pt, p1: Pt, mpp: number): EllipseMetrics {
  const rxPx = Math.abs(p1.x - p0.x) / 2;
  const ryPx = Math.abs(p1.y - p0.y) / 2;
  const areaPx2 = Math.PI * rxPx * ryPx;
  // Ramanujan's second approximation.
  const a = rxPx;
  const b = ryPx;
  const s = a + b;
  const h = s > 0 ? ((a - b) / s) ** 2 : 0;
  const perimeterPx = s > 0 ? Math.PI * s * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h))) : 0;
  const base: EllipseMetrics = { rxPx, ryPx, areaPx2, perimeterPx };
  if (!isCalibrated(mpp)) return base;
  return {
    ...base,
    areaUm2: areaPx2 * mpp * mpp,
    perimeterUm: perimeterPx * mpp,
  };
}

/** Angle at `vertex`, between the rays to `a` and `c`, in degrees (0..180). */
export function angleDegrees(a: Pt, vertex: Pt, c: Pt): number {
  const v1x = a.x - vertex.x;
  const v1y = a.y - vertex.y;
  const v2x = c.x - vertex.x;
  const v2y = c.y - vertex.y;
  const l1 = Math.hypot(v1x, v1y);
  const l2 = Math.hypot(v2x, v2y);
  if (l1 === 0 || l2 === 0) return 0;
  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
  return (Math.acos(cos) * 180) / Math.PI;
}

export interface AnnotationMetrics {
  summary: string;
  lengthUm?: number;
  areaUm2?: number;
  perimeterUm?: number;
  angleDeg?: number;
  widthUm?: number;
  heightUm?: number;
  lengthPx?: number;
  areaPx2?: number;
}

/** Human-readable and numeric metrics for an annotation. */
export function annotationMetrics(a: Annotation, mpp: number): AnnotationMetrics {
  const cal = isCalibrated(mpp);
  const pts = a.points;

  switch (a.type) {
    case "measure":
    case "arrow":
    case "polyline":
    case "freehand": {
      const lengthPx = polylineLengthPx(pts);
      if (cal) {
        const lengthUm = lengthPx * mpp;
        return { summary: formatUm(lengthUm), lengthPx, lengthUm };
      }
      return { summary: formatPx(lengthPx), lengthPx };
    }
    case "rect": {
      const r = pts.length >= 2 ? rectMetrics(pts[0], pts[1], mpp) : null;
      const areaPx2 = r?.areaPx2 ?? 0;
      if (!r) return { summary: formatPx2(0), areaPx2: 0, lengthPx: 0 };
      if (cal && r.wUm !== undefined && r.hUm !== undefined && r.areaUm2 !== undefined && r.perimeterUm !== undefined) {
        return {
          summary: `${formatUm(r.wUm)} × ${formatUm(r.hUm)} · ${formatArea(r.areaUm2)}`,
          widthUm: r.wUm,
          heightUm: r.hUm,
          areaUm2: r.areaUm2,
          perimeterUm: r.perimeterUm,
          areaPx2,
          lengthPx: r.perimeterPx,
        };
      }
      return {
        summary: `${formatPx(r.wPx)} × ${formatPx(r.hPx)} · ${formatPx2(areaPx2)}`,
        areaPx2,
        lengthPx: r.perimeterPx,
      };
    }
    case "ellipse": {
      if (pts.length < 2) return { summary: formatPx2(0), areaPx2: 0, lengthPx: 0 };
      const e = ellipseMetrics(pts[0], pts[1], mpp);
      const widthPx = e.rxPx * 2;
      const heightPx = e.ryPx * 2;
      if (cal && e.areaUm2 !== undefined && e.perimeterUm !== undefined) {
        const widthUm = widthPx * mpp;
        const heightUm = heightPx * mpp;
        return {
          summary: `${formatUm(widthUm)} × ${formatUm(heightUm)} · ${formatArea(e.areaUm2)}`,
          widthUm,
          heightUm,
          areaUm2: e.areaUm2,
          perimeterUm: e.perimeterUm,
          areaPx2: e.areaPx2,
          lengthPx: e.perimeterPx,
        };
      }
      return {
        summary: `${formatPx(widthPx)} × ${formatPx(heightPx)} · ${formatPx2(e.areaPx2)}`,
        areaPx2: e.areaPx2,
        lengthPx: e.perimeterPx,
      };
    }
    case "polygon": {
      const areaPx2 = polygonAreaPx2(pts);
      const perimeterPx = polygonPerimeterPx(pts);
      if (cal) {
        const areaUm2 = areaPx2 * mpp * mpp;
        const perimeterUm = perimeterPx * mpp;
        return {
          summary: `${formatArea(areaUm2)} · ${formatUm(perimeterUm)}`,
          areaUm2,
          perimeterUm,
          areaPx2,
          lengthPx: perimeterPx,
        };
      }
      return {
        summary: `${formatPx2(areaPx2)} · ${formatPx(perimeterPx)}`,
        areaPx2,
        lengthPx: perimeterPx,
      };
    }
    case "angle": {
      const angleDeg = pts.length >= 3 ? angleDegrees(pts[0], pts[1], pts[2]) : 0;
      return { summary: formatAngle(angleDeg), angleDeg };
    }
    case "count": {
      const summary = a.label?.trim() || a.category?.trim() || "计数";
      return { summary };
    }
    case "text": {
      const summary = a.text?.trim() || "文本";
      return { summary };
    }
    default: {
      const lengthPx = polylineLengthPx(pts);
      return { summary: formatPx(lengthPx), lengthPx };
    }
  }
}

export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

/** Axis-aligned bounds of an annotation in layer-0 pixels. */
export function annotationBounds(a: Annotation): Bounds {
  const pts = a.points;
  if (!pts.length) return { x: 0, y: 0, w: 0, h: 0, cx: 0, cy: 0 };
  let minX = pts[0].x;
  let maxX = pts[0].x;
  let minY = pts[0].y;
  let maxY = pts[0].y;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    x: minX,
    y: minY,
    w: maxX - minX,
    h: maxY - minY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

function onSegment(p: Pt, a: Pt, b: Pt): boolean {
  const eps = 1e-9;
  const cross = (p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x);
  if (Math.abs(cross) > eps * Math.max(1, Math.hypot(b.x - a.x, b.y - a.y))) return false;
  return (
    p.x >= Math.min(a.x, b.x) - eps &&
    p.x <= Math.max(a.x, b.x) + eps &&
    p.y >= Math.min(a.y, b.y) - eps &&
    p.y <= Math.max(a.y, b.y) + eps
  );
}

/** Ray-casting point-in-polygon test (boundary counts as inside). */
export function pointInPolygon(pt: Pt, poly: Pt[]): boolean {
  if (poly.length < 3) return false;
  for (let i = 0; i < poly.length; i++) {
    if (onSegment(pt, poly[i], poly[(i + 1) % poly.length])) return true;
  }
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const crosses = yi > pt.y !== yj > pt.y;
    if (crosses) {
      const xAtY = ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi;
      if (pt.x < xAtY) inside = !inside;
    }
  }
  return inside;
}

/** Point-in-ellipse test for the ellipse inscribed in `[p0, p1]`. */
export function pointInEllipse(pt: Pt, p0: Pt, p1: Pt): boolean {
  const cx = (p0.x + p1.x) / 2;
  const cy = (p0.y + p1.y) / 2;
  const rx = Math.abs(p1.x - p0.x) / 2;
  const ry = Math.abs(p1.y - p0.y) / 2;
  if (rx <= 1e-12 && ry <= 1e-12) return Math.abs(pt.x - cx) <= 1e-9 && Math.abs(pt.y - cy) <= 1e-9;
  if (rx <= 1e-12 || ry <= 1e-12) return false;
  const dx = (pt.x - cx) / rx;
  const dy = (pt.y - cy) / ry;
  return dx * dx + dy * dy <= 1 + 1e-9;
}

export interface CountSummaryItem {
  category: string;
  color: string;
  count: number;
}

const DEFAULT_COUNT_CATEGORY = "默认";
const FALLBACK_COUNT_COLOR = "#64748b";

/** Aggregate `count` annotations by category, preserving first-seen order. */
export function countSummary(annotations: Annotation[]): CountSummaryItem[] {
  const byCategory = new Map<string, CountSummaryItem>();
  for (const a of annotations) {
    if (a.type !== "count") continue;
    const category = a.category?.trim() || DEFAULT_COUNT_CATEGORY;
    let item = byCategory.get(category);
    if (!item) {
      const known = COUNT_CATEGORIES.find((c) => c.name === category);
      item = {
        category,
        color: known?.color ?? a.color ?? FALLBACK_COUNT_COLOR,
        count: 0,
      };
      byCategory.set(category, item);
    }
    item.count++;
  }
  return [...byCategory.values()];
}
