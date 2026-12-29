/** Geometry helpers for the level pyramid. */
import type { LevelInfo } from "./ipc";

/**
 * OpenSlide's default tile size. `slide_info` reports the real values for each
 * slide; these are only fallbacks when an older payload omits them.
 */
export const DEFAULT_TILE_W = 256;
export const DEFAULT_TILE_H = 256;
export const DEFAULT_GRID_W = 296;
export const DEFAULT_GRID_H = 792;

export interface Viewport {
  /** screen pixels per layer-0 pixel */
  scale: number;
  /** screen position of the layer-0 origin */
  tx: number;
  ty: number;
  /** clockwise view rotation in degrees, normalised to [0, 360) */
  angle?: number;
  /** mirror the slide horizontally (screen x axis) */
  flipX?: boolean;
  /** mirror the slide vertically (screen y axis) */
  flipY?: boolean;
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
 * `levels` are pyramid level indices (normally powers of two). `scale` is
 * screen px per layer-0 px, so level `k` is drawn at `scale * 2^k`. Requiring
 * <= 1 (i.e. never stretching a level) gives `k = floor(-log2(scale))`.
 */
export function pickLevel(levels: number[], scale: number, bias = 0): number {
  const top = levels.length ? Math.max(...levels) : 0;
  // `bias` > 0 asks for a finer level than strictly needed: more samples per
  // screen pixel (sharper, 4x the data). 8 means "as fine as it gets".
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

/**
 * Pick the level to draw using the real `downsample` reported by OpenSlide.
 *
 * Unlike MIRAX, arbitrary formats may have non-power-of-two downsamples (or
 * irregular pyramids). We compute the desired downsample with the same rules
 * as `pickLevel` and choose the coarsest level whose downsample is still no
 * larger than that target, i.e. a level with at least one real sample per
 * screen pixel.
 */
export function pickLevelForScale(levels: LevelInfo[], scale: number, bias = 0): LevelInfo {
  if (!levels.length) {
    return { level: 0, tiles: 0, width: 0, height: 0, mpp: 0, downsample: 1 };
  }
  const valid = levels.filter((l) => Number.isFinite(l.downsample) && l.downsample > 0);
  const pool = valid.length ? valid : levels;
  let topDs = 1;
  for (const l of pool) topDs = Math.max(topDs, l.downsample || 1);
  const topLog = Math.log2(topDs);
  const std = Math.floor(-Math.log2(Math.max(scale, 1e-9)) + 1e-6);
  const floorK = Math.ceil(Math.log2((bias >= 8 ? 0.125 : 0.25) / Math.max(scale, 1e-12)));
  const wantLog = clamp(Math.max(Math.min(std, topLog) - bias, floorK, 0), 0, topLog);
  const targetDs = 2 ** wantLog;
  let best: LevelInfo | undefined;
  let finest: LevelInfo = pool[0];
  for (const l of pool) {
    const ds = l.downsample > 0 ? l.downsample : 2 ** l.level;
    if (ds < (finest.downsample > 0 ? finest.downsample : 2 ** finest.level)) finest = l;
    if (ds <= targetDs * (1 + 1e-9)) {
      if (!best) best = l;
      else {
        const bds = best.downsample > 0 ? best.downsample : 2 ** best.level;
        if (ds > bds) best = l;
      }
    }
  }
  return best ?? finest;
}

export function fitScale(vw: number, vh: number, r: Rect, pad = 24) {
  const s = Math.min((vw - pad * 2) / r.w, (vh - pad * 2) / r.h);
  return Math.max(s, 0.00005);
}

export function screenToLayer0(vp: Viewport, sx: number, sy: number) {
  const dx = sx - vp.tx;
  const dy = sy - vp.ty;
  const rad = ((vp.angle ?? 0) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const u = dx * c + dy * s;
  const v = -dx * s + dy * c;
  return { x: u / (vp.scale * (vp.flipX ? -1 : 1)), y: v / (vp.scale * (vp.flipY ? -1 : 1)) };
}

export function layer0ToScreen(vp: Viewport, x: number, y: number) {
  const sx0 = x * vp.scale * (vp.flipX ? -1 : 1);
  const sy0 = y * vp.scale * (vp.flipY ? -1 : 1);
  const rad = ((vp.angle ?? 0) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: vp.tx + sx0 * c - sy0 * s, y: vp.ty + sx0 * s + sy0 * c };
}

/** Normalise an angle in degrees to the range [0, 360). */
export function normalizeAngle(deg: number): number {
  const a = ((deg % 360) + 360) % 360;
  return a === 360 || Object.is(a, -0) ? 0 : a;
}

/** Solve translation so `p` (layer-0) lands on screen position (sx, sy). */
function translationFor(vp: Viewport, p: { x: number; y: number }, sx: number, sy: number) {
  const q = layer0ToScreen({ ...vp, tx: 0, ty: 0 }, p.x, p.y);
  return { tx: sx - q.x, ty: sy - q.y };
}

/** Length of the segment between two layer-0 points, in layer-0 pixels. */
export function layer0Distance(_vp: Viewport, a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Zoom around a screen anchor, keeping the layer-0 point under it fixed. */
export function zoomAt(vp: Viewport, sx: number, sy: number, factor: number, min: number, max: number): Viewport {
  const next = clamp(vp.scale * factor, min, max);
  const k = next / vp.scale;
  return {
    ...vp,
    scale: next,
    tx: sx - (sx - vp.tx) * k,
    ty: sy - (sy - vp.ty) * k,
  };
}

/**
 * Rotate the view by `nextAngle` degrees around screen point (cx, cy),
 * keeping the layer-0 point currently under (cx, cy) fixed on screen.
 */
export function rotateAround(vp: Viewport, cx: number, cy: number, nextAngle: number): Viewport {
  const p = screenToLayer0(vp, cx, cy);
  const angle = normalizeAngle(nextAngle);
  const t = translationFor({ ...vp, angle }, p, cx, cy);
  return { ...vp, angle, tx: t.tx, ty: t.ty };
}

/**
 * Flip the view across the screen axis through (cx, cy), keeping the layer-0
 * point currently under (cx, cy) fixed on screen.
 */
export function flipAround(vp: Viewport, cx: number, cy: number, axis: "x" | "y"): Viewport {
  const p = screenToLayer0(vp, cx, cy);
  const next: Viewport = axis === "x" ? { ...vp, flipX: !vp.flipX } : { ...vp, flipY: !vp.flipY };
  const t = translationFor(next, p, cx, cy);
  return { ...next, tx: t.tx, ty: t.ty };
}

/** Axis-aligned bounding box, in layer-0 px, of everything visible on screen. */
export function visibleLayer0(vp: Viewport, vw: number, vh: number): Rect {
  const corners = [
    screenToLayer0(vp, 0, 0),
    screenToLayer0(vp, vw, 0),
    screenToLayer0(vp, vw, vh),
    screenToLayer0(vp, 0, vh),
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of corners) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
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
