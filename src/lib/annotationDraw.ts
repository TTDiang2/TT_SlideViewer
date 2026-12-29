/**
 * Canvas drawing for every annotation type, shared by the live overlay and
 * the exported image. All geometry is in layer-0 pixels; callers supply the
 * layer-0 -> canvas transform so the same code works for both.
 */
import { formatUm } from "./coords";
import { annotationMetrics } from "./geometry";
import type { Annotation, Pt } from "./types";

export const LABEL_FONT = "11px Inter, system-ui, sans-serif";
export const TEXT_STACK = 'Inter, "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif';

export interface DrawAnnotationOptions {
  toScreen: (p: Pt) => Pt;
  mpp: number;
  mode: "overlay" | "export";
  selected?: boolean;
  hovered?: boolean;
  /** screen-px multiplier for export canvases; 1 on the overlay */
  lineScale?: number;
  accent?: string;
  /** sequential count index per annotation id */
  countIndex?: Map<string, number>;
  /** total count markers on the slide; used to declutter dense overlays */
  countTotal?: number;
  /** current view scale (overlay) or export lineScale; zoomed-in views show numbers */
  zoom?: number;
  /** canvas size in screen/output pixels, for culling offscreen markers */
  viewport?: { w: number; h: number };
}

export function rectCorners(a: Pt, b: Pt): Pt[] {
  const x0 = Math.min(a.x, b.x);
  const x1 = Math.max(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const y1 = Math.max(a.y, b.y);
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

/** Control-handle positions in layer-0 pixels, or null for handle-less types. */
export function annotationHandlePoints(a: Annotation): Pt[] | null {
  switch (a.type) {
    case "rect":
    case "ellipse": {
      if (a.points.length < 2) return null;
      return rectCorners(a.points[0], a.points[1]);
    }
    case "polygon":
    case "polyline":
    case "angle":
    case "arrow":
    case "measure":
      return a.points.length ? a.points : null;
    default:
      return null;
  }
}

/** Sequential index of every count marker within its category. */
export function countIndices(annotations: Annotation[]): Map<string, number> {
  const seen = new Map<string, number>();
  const out = new Map<string, number>();
  for (const a of annotations) {
    if (a.type !== "count") continue;
    const key = a.category?.trim() || "默认";
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    out.set(a.id, n);
  }
  return out;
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

export interface BadgeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Small dark metric plate. `(x, y)` is the top-left (align "left") or the
 * top-centre (align "center"). Returns the drawn rect.
 */
export function drawBadge(
  c: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  ink: string,
  scale = 1,
  align: "left" | "center" = "left",
): BadgeRect {
  const font = `${Math.max(11, Math.round(11 * scale))}px Inter, system-ui, sans-serif`;
  c.save();
  c.font = font;
  const tw = Math.ceil(c.measureText(text).width);
  const w = tw + 12 * scale;
  const h = 18 * scale;
  const bx = align === "center" ? x - w / 2 : x;
  c.fillStyle = "rgba(14,14,16,.86)";
  roundRect(c, bx, y, w, h, 4 * scale);
  c.fill();
  c.strokeStyle = "rgba(255,255,255,.12)";
  c.lineWidth = 1;
  roundRect(c, bx + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, h - 1), 4 * scale);
  c.stroke();
  c.fillStyle = ink;
  c.font = font;
  c.textAlign = "left";
  c.textBaseline = "middle";
  c.fillText(text, bx + 6 * scale, y + h / 2 + 0.5);
  c.textBaseline = "alphabetic";
  c.restore();
  return { x: bx, y, w, h };
}

function drawDot(c: CanvasRenderingContext2D, p: Pt, ink: string, r = 2.8) {
  c.beginPath();
  c.arc(p.x, p.y, r, 0, Math.PI * 2);
  c.fillStyle = "#ffffff";
  c.fill();
  c.strokeStyle = ink;
  c.lineWidth = 1.3;
  c.stroke();
}

function drawCaption(
  c: CanvasRenderingContext2D,
  text: string | undefined,
  x: number,
  y: number,
  ink: string,
  font: string,
) {
  const t = (text ?? "").trim();
  if (!t) return;
  c.save();
  c.font = font;
  c.fillStyle = ink;
  c.textAlign = "left";
  c.textBaseline = "alphabetic";
  c.fillText(t, x, y);
  c.restore();
}

function drawEndpoint(c: CanvasRenderingContext2D, p: Pt, ink: string, scale: number) {
  c.beginPath();
  c.arc(p.x, p.y, 4.6 * scale, 0, Math.PI * 2);
  c.fillStyle = "rgba(255,255,255,0.95)";
  c.fill();
  c.beginPath();
  c.arc(p.x, p.y, 3.2 * scale, 0, Math.PI * 2);
  c.fillStyle = ink;
  c.fill();
}

function bboxOf(pts: Pt[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function normalizeRad(a: number): number {
  let d = a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Draw one annotation. Leaves the context state untouched (save/restore). */
export function drawAnnotation(
  c: CanvasRenderingContext2D,
  a: Annotation,
  opts: DrawAnnotationOptions,
): void {
  const { toScreen, mpp, mode } = opts;
  const isExport = mode === "export";
  const ls = opts.lineScale ?? 1;
  const selected = !!opts.selected;
  const hovered = !!opts.hovered;
  const ink = a.color || opts.accent || "#c9a227";
  const font = isExport
    ? `${Math.max(11, Math.round(11 * ls))}px Inter, system-ui, sans-serif`
    : LABEL_FONT;
  const caption = (a.label || a.text || "").trim();
  const pts = a.points.map(toScreen);
  const lw = (base: number) => base * ls;

  // Cull offscreen count markers before any canvas state or path work.
  if (a.type === "count") {
    if (!pts.length) return;
    const viewport = opts.viewport;
    if (viewport) {
      const p = pts[0];
      const pad = 24;
      if (p.x < -pad || p.x > viewport.w + pad || p.y < -pad || p.y > viewport.h + pad) {
        return;
      }
    }
  }

  c.save();
  c.lineCap = "round";
  c.lineJoin = "round";
  c.strokeStyle = ink;
  c.fillStyle = ink;
  c.lineWidth = lw(1.5);

  const halo = () => {
    c.save();
    c.strokeStyle = "rgba(0,0,0,0.28)";
    c.lineWidth = lw(6);
    c.stroke();
    c.restore();
  };

  switch (a.type) {
    case "measure": {
      if (pts.length < 2) break;
      const [p0, p1] = pts;
      c.strokeStyle = "rgba(255,255,255,0.55)";
      c.lineWidth = lw(3.6);
      c.beginPath();
      c.moveTo(p0.x, p0.y);
      c.lineTo(p1.x, p1.y);
      c.stroke();
      c.strokeStyle = ink;
      c.lineWidth = lw(1.6);
      c.beginPath();
      c.moveTo(p0.x, p0.y);
      c.lineTo(p1.x, p1.y);
      c.stroke();
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      for (let i = 0; i < (a.marks?.length ?? 0); i++) {
        const t = a.marks![i].t;
        const px = p0.x + dx * t;
        const py = p0.y + dy * t;
        c.strokeStyle = ink;
        c.lineWidth = lw(1.4);
        c.beginPath();
        c.moveTo(px - nx * 6 * ls, py - ny * 6 * ls);
        c.lineTo(px + nx * 6 * ls, py + ny * 6 * ls);
        c.stroke();
      }
      for (const p of [p0, p1]) drawEndpoint(c, p, ink, ls);
      if (mpp > 0) {
        const um = Math.hypot(
          a.points[1].x - a.points[0].x,
          a.points[1].y - a.points[0].y,
        ) * mpp;
        const text = formatUm(um);
        c.save();
        c.font = font;
        const tw = Math.ceil(c.measureText(text).width);
        const offX = (a.labelOff?.[0] ?? 0) * ls;
        const offY = (a.labelOff?.[1] ?? 0) * ls;
        let lx = (p0.x + p1.x) / 2 + nx * 16 * ls + offX;
        let ly = (p0.y + p1.y) / 2 + ny * 16 * ls + offY;
        drawBadge(c, text, lx - tw / 2 - 6, ly - 9 * ls, ink, ls);
        c.restore();
      }
      break;
    }

    case "text": {
      const text = (a.text ?? "").trim();
      if (!text || !pts.length) break;
      const size = isExport ? Math.max(10, Math.round((a.size ?? 15) * ls)) : (a.size ?? 15);
      const p = pts[0];
      c.font = `${size}px ${TEXT_STACK}`;
      c.textBaseline = "top";
      c.fillStyle = ink;
      c.fillText(text, p.x, p.y);
      if (selected && !isExport) {
        c.save();
        c.font = `${size}px ${TEXT_STACK}`;
        const w = Math.ceil(c.measureText(text).width);
        c.setLineDash([4, 3]);
        c.lineWidth = 1;
        c.strokeStyle = ink;
        c.strokeRect(p.x - 4, p.y - 3, w + 8, Math.round(size * 1.22) + 6);
        c.restore();
      }
      if (a.label) {
        drawCaption(c, a.label, p.x, p.y + size * 1.45 + 4 * ls, ink, font);
      }
      c.textBaseline = "alphabetic";
      break;
    }

    case "rect": {
      if (pts.length < 2) break;
      const p = pts[0];
      const q = pts[1];
      const bx = Math.min(p.x, q.x);
      const by = Math.min(p.y, q.y);
      const bw = Math.abs(q.x - p.x);
      const bh = Math.abs(q.y - p.y);
      c.strokeStyle = ink;
      c.lineWidth = lw(1.5);
      c.strokeRect(bx, by, bw, bh);
      if (selected && !isExport) {
        c.save();
        c.setLineDash([4, 3]);
        c.strokeRect(bx - 3, by - 3, bw + 6, bh + 6);
        c.restore();
      }
      const showBadge = isExport || selected || hovered || mpp > 0;
      if (showBadge) {
        const text = annotationMetrics(a, mpp).summary;
        if (text) drawBadge(c, text, bx, by - 24 * ls, ink, ls);
      }
      if (caption) {
        drawCaption(c, caption, bx, by + bh + 14 * ls, ink, font);
      }
      break;
    }

    case "polygon": {
      if (pts.length < 3) break;
      c.beginPath();
      c.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) c.lineTo(pts[i].x, pts[i].y);
      c.closePath();
      c.save();
      c.globalAlpha = 0.12;
      c.fillStyle = ink;
      c.fill();
      c.restore();
      if (selected) halo();
      c.strokeStyle = ink;
      c.lineWidth = lw(1.5);
      c.stroke();
      const { minX, minY, maxY } = bboxOf(pts);
      const text = annotationMetrics(a, mpp).summary;
      if (text) drawBadge(c, text, minX, minY - 24 * ls, ink, ls);
      if (selected && !isExport) {
        for (const p of pts) drawDot(c, p, ink);
      }
      if (caption) drawCaption(c, caption, minX, maxY + 14 * ls, ink, font);
      break;
    }

    case "ellipse": {
      if (pts.length < 2) break;
      const [p, q] = pts;
      const bx = Math.min(p.x, q.x);
      const by = Math.min(p.y, q.y);
      const bw = Math.abs(q.x - p.x);
      const bh = Math.abs(q.y - p.y);
      const cx = bx + bw / 2;
      const cy = by + bh / 2;
      c.beginPath();
      c.ellipse(cx, cy, Math.max(0, bw / 2), Math.max(0, bh / 2), 0, 0, Math.PI * 2);
      c.save();
      c.globalAlpha = 0.12;
      c.fillStyle = ink;
      c.fill();
      c.restore();
      if (selected) halo();
      c.strokeStyle = ink;
      c.lineWidth = lw(1.5);
      c.stroke();
      if (selected && !isExport) {
        c.save();
        c.setLineDash([4, 3]);
        c.strokeRect(bx - 3, by - 3, bw + 6, bh + 6);
        c.restore();
      }
      const text = annotationMetrics(a, mpp).summary;
      if (text) drawBadge(c, text, bx, by - 24 * ls, ink, ls);
      if (caption) drawCaption(c, caption, bx, by + bh + 14 * ls, ink, font);
      break;
    }

    case "polyline": {
      if (pts.length < 2) break;
      c.beginPath();
      c.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) c.lineTo(pts[i].x, pts[i].y);
      if (selected) halo();
      c.strokeStyle = ink;
      c.lineWidth = lw(1.6);
      c.stroke();
      const { minX, minY, maxY } = bboxOf(pts);
      const text = annotationMetrics(a, mpp).summary;
      if (text) drawBadge(c, text, minX, minY - 24 * ls, ink, ls);
      if (selected && !isExport) {
        for (const p of pts) drawDot(c, p, ink);
      }
      if (caption) drawCaption(c, caption, minX, maxY + 14 * ls, ink, font);
      break;
    }

    case "angle": {
      if (pts.length < 3) break;
      const [pa, pv, pc] = pts;
      c.beginPath();
      c.moveTo(pa.x, pa.y);
      c.lineTo(pv.x, pv.y);
      c.lineTo(pc.x, pc.y);
      if (selected) halo();
      c.strokeStyle = ink;
      c.lineWidth = lw(1.6);
      c.stroke();
      // angle arc at the vertex
      const a1 = Math.atan2(pa.y - pv.y, pa.x - pv.x);
      const a2 = Math.atan2(pc.y - pv.y, pc.x - pv.x);
      const d = normalizeRad(a2 - a1);
      const r = Math.min(28 * ls, Math.max(12 * ls, Math.hypot(pc.x - pv.x, pc.y - pv.y) * 0.35));
      if (Math.abs(d) > 1e-4) {
        c.beginPath();
        c.moveTo(pv.x, pv.y);
        c.arc(pv.x, pv.y, r, a1, a1 + d, d < 0);
        c.closePath();
        c.save();
        c.globalAlpha = 0.14;
        c.fillStyle = ink;
        c.fill();
        c.restore();
        c.beginPath();
        c.arc(pv.x, pv.y, r, a1, a1 + d, d < 0);
        c.strokeStyle = ink;
        c.lineWidth = lw(1.4);
        c.stroke();
      }
      const text = annotationMetrics(a, mpp).summary;
      if (text) {
        const mid = a1 + d / 2;
        const bx = pv.x + Math.cos(mid) * (r + 24 * ls);
        const by = pv.y + Math.sin(mid) * (r + 24 * ls);
        drawBadge(c, text, bx, by - 9 * ls, ink, ls, "center");
      }
      if (selected && !isExport) {
        for (const p of [pa, pv, pc]) drawDot(c, p, ink);
      }
      if (caption) {
        const { minY, maxY } = bboxOf(pts);
        drawCaption(c, caption, Math.min(pa.x, pc.x), maxY + 14 * ls, ink, font);
        void minY;
      }
      break;
    }

    case "count": {
      if (!pts.length) break;
      const p = pts[0];
      const zoom = opts.zoom ?? 1;
      const compact = (opts.countTotal ?? 0) > 100 && !selected && zoom < 1.5;
      if (compact) {
        const cr = 6 * (isExport ? ls : 1);
        c.beginPath();
        c.arc(p.x, p.y, cr + 1.5, 0, Math.PI * 2);
        c.fillStyle = "#ffffff";
        c.fill();
        c.beginPath();
        c.arc(p.x, p.y, cr, 0, Math.PI * 2);
        c.fillStyle = ink;
        c.fill();
        c.strokeStyle = "rgba(0,0,0,0.35)";
        c.lineWidth = 1;
        c.stroke();
        break;
      }
      const r = 9 * (isExport ? ls : 1);
      c.beginPath();
      c.arc(p.x, p.y, r + 2.5, 0, Math.PI * 2);
      c.fillStyle = "#ffffff";
      c.fill();
      c.beginPath();
      c.arc(p.x, p.y, r, 0, Math.PI * 2);
      c.fillStyle = ink;
      c.fill();
      c.strokeStyle = "rgba(0,0,0,0.35)";
      c.lineWidth = 1;
      c.stroke();
      const idx = opts.countIndex?.get(a.id) ?? 1;
      c.fillStyle = "#ffffff";
      c.font = `600 ${Math.max(9, Math.round(10 * (isExport ? ls : 1)))}px Inter, system-ui, sans-serif`;
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText(String(idx), p.x, p.y + 0.5);
      c.textAlign = "left";
      c.textBaseline = "alphabetic";
      const label = (a.label ?? "").trim();
      if (label) {
        c.save();
        c.font = font;
        c.fillStyle = "rgba(14,14,16,.86)";
        const tw = Math.ceil(c.measureText(label).width);
        const lx = p.x + r + 7;
        const ly = p.y - r - 6;
        roundRect(c, lx, ly, tw + 10, 18, 4);
        c.fill();
        c.fillStyle = ink;
        c.textBaseline = "middle";
        c.fillText(label, lx + 5, ly + 9.5);
        c.textBaseline = "alphabetic";
        c.restore();
      }
      break;
    }

    case "arrow": {
      if (pts.length < 2) break;
      const [p, q] = pts;
      const ang = Math.atan2(q.y - p.y, q.x - p.x);
      const hl = 9 * ls;
      c.beginPath();
      c.moveTo(p.x, p.y);
      c.lineTo(q.x, q.y);
      c.moveTo(q.x, q.y);
      c.lineTo(q.x - hl * Math.cos(ang - 0.4), q.y - hl * Math.sin(ang - 0.4));
      c.moveTo(q.x, q.y);
      c.lineTo(q.x - hl * Math.cos(ang + 0.4), q.y - hl * Math.sin(ang + 0.4));
      if (selected) halo();
      c.strokeStyle = ink;
      c.lineWidth = lw(1.6);
      c.stroke();
      if (a.text) drawCaption(c, a.text, q.x + 6 * ls, q.y - 6 * ls, ink, font);
      if (a.label) {
        const mx = (p.x + q.x) / 2;
        const my = (p.y + q.y) / 2;
        drawBadge(c, a.label, mx, my - 26 * ls, ink, ls, "center");
      }
      break;
    }

    case "freehand": {
      if (pts.length < 2) break;
      c.beginPath();
      c.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) c.lineTo(pts[i].x, pts[i].y);
      if (selected) halo();
      c.strokeStyle = ink;
      c.lineWidth = lw(1.6);
      c.stroke();
      if (a.label) {
        const { minX, minY } = bboxOf(pts);
        drawBadge(c, a.label, minX, minY - 24 * ls, ink, ls);
      }
      break;
    }
  }

  // Control handles on the selected shape (overlay only).
  if (!isExport && selected) {
    const hp = annotationHandlePoints(a);
    if (hp && hp.length) {
      for (const p of hp) {
        const s = toScreen(p);
        c.fillStyle = "#ffffff";
        c.strokeStyle = ink;
        c.lineWidth = 1.5;
        c.beginPath();
        c.rect(s.x - 4.5, s.y - 4.5, 9, 9);
        c.fill();
        c.stroke();
      }
    }
  }

  c.restore();
}
