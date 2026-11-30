/** Geometry helpers for the level pyramid. */
import type { SeamMap } from "./seam";

/**
 * Tile size and index grid of the scan this app was developed against.  They
 * are only a fallback: `slide_info` reports the values each slide declares in
 * Slidedat.ini, and the renderer must use those.
 */
export const DEFAULT_TILE_W = 303;
export const DEFAULT_TILE_H = 253;
export const DEFAULT_GRID_W = 296;
export const DEFAULT_GRID_H = 792;

export interface Viewport {
  /** screen pixels per layer-0 pixel */
  scale: number;
  /** screen position of the layer-0 origin */
  tx: number;
  ty: number;
  /**
   * Scanner-overlap correction for the level being drawn.  Absent (or
   * inactive) means the nominal tile grid, which is what every scan without
   * duplicated tile edges needs.
   */
  seam?: SeamMap | null;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const clamp = (v: number, lo: number, hi: number) =>
  v < lo ? lo : v > hi ? hi : v;

/**
 * Finest level that still has at least one sample per screen pixel.
 *
 * `scale` is screen px per layer-0 px, so level `k` is drawn at
 * `scale * 2^k`.  Requiring <= 1 (i.e. never stretching a level) gives
 * `k = floor(-log2(scale))`.  The old rule rounded to the *nearest* level,
 * which allowed 1.41x upscaling: at 62% that picked L1 and stretched it 1.24x,
 * visibly softer than the L0 data the scanner actually stored.
 */
export function pickLevel(levels: number[], scale: number, bias = 0): number {
  const top = levels.length ? Math.max(...levels) : 0;
  // `bias` > 0 asks for a finer level than strictly needed: more samples per
  // screen pixel (sharper, 4x the data).  8 means "as fine as it gets".
  const std = Math.floor(-Math.log2(Math.max(scale, 1e-9)) + 1e-6);
  // Hard stop at 4x supersampling: below that a level pixel covers less than a
  // quarter of a screen pixel and the tile count explodes (the whole slide at
  // fit would be ~200k tiles).
  const floorK = Math.ceil(Math.log2((bias >= 8 ? 0.125 : 0.25) / Math.max(scale, 1e-12)));
  const want = clamp(Math.max(Math.min(std, top) - bias, floorK, 0), 0, top);
  let best = levels[0] ?? 0;
  for (const l of levels) if (l <= want) best = l;
  return best;
}

export function fitScale(vw: number, vh: number, r: Rect, pad = 24) {
  const s = Math.min((vw - pad * 2) / r.w, (vh - pad * 2) / r.h);
  return Math.max(s, 0.00005);
}

export function screenToLayer0(vp: Viewport, sx: number, sy: number) {
  const seam = vp.seam;
  if (seam && seam.active) {
    const k = vp.scale * seam.step; // screen px per corrected level px
    return seam.fromCorrected((sx - vp.tx) / k, (sy - vp.ty) / k);
  }
  return { x: (sx - vp.tx) / vp.scale, y: (sy - vp.ty) / vp.scale };
}

export function layer0ToScreen(vp: Viewport, x: number, y: number) {
  const seam = vp.seam;
  if (seam && seam.active) {
    const k = vp.scale * seam.step;
    const c = seam.toCorrected(x, y);
    return { x: c.x * k + vp.tx, y: c.y * k + vp.ty };
  }
  return { x: x * vp.scale + vp.tx, y: y * vp.scale + vp.ty };
}

/**
 * Length of the segment between two layer-0 points, in layer-0 pixels, as it
 * is displayed.
 *
 * Where the stitch table removes a repeated band, the nominal coordinates on
 * either side of it are `u` apart while the tissue is contiguous.  A length
 * taken from nominal coordinates therefore comes out `u` too long - about
 * 35 um - for every photo boundary the segment crosses.
 */
export function layer0Distance(vp: Viewport, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const seam = vp.seam;
  if (seam && seam.active) {
    const p = seam.toCorrected(a.x, a.y);
    const q = seam.toCorrected(b.x, b.y);
    return Math.hypot(q.x - p.x, q.y - p.y) * seam.step;
  }
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Zoom around a screen anchor, keeping the layer-0 point under it fixed. */
export function zoomAt(vp: Viewport, sx: number, sy: number, factor: number, min: number, max: number): Viewport {
  const next = clamp(vp.scale * factor, min, max);
  const k = next / vp.scale;
  return {
    scale: next,
    tx: sx - (sx - vp.tx) * k,
    ty: sy - (sy - vp.ty) * k,
  };
}

export function visibleLayer0(vp: Viewport, vw: number, vh: number): Rect {
  const a = screenToLayer0(vp, 0, 0);
  const b = screenToLayer0(vp, vw, vh);
  return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
}

/** A tidy scale bar length (1/2/5 × 10^n px) close to `targetPx`. */
export function niceScaleBar(scale: number, mpp0: number, targetPx = 110) {
  const umPerPx = mpp0 / scale;
  const targetUm = umPerPx * targetPx;
  const pow = Math.pow(10, Math.floor(Math.log10(targetUm)));
  const base = targetUm / pow;
  const mult = base >= 5 ? 5 : base >= 2 ? 2 : 1;
  const um = mult * pow;
  return { um, px: um / umPerPx };
}

export function formatUm(um: number) {
  if (um >= 1_000_000) return `${(um / 1_000_000).toFixed(2)} m`;
  if (um >= 1000) return `${(um / 1000).toFixed(um >= 10000 ? 0 : 2)} mm`;
  if (um >= 10) return `${um.toFixed(0)} µm`;
  return `${um.toFixed(1)} µm`;
}
