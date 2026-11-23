/**
 * Per-tile exposure alignment.
 *
 * The scanner captures each tile with its own brightness bias (flat-field
 * correction is off), so a plain grid render shows a faint lattice of
 * brightness steps. The Rust side solves one bias per tile from the steps
 * between neighbours; here we only have to subtract it when a tile is decoded.
 *
 * Offsets are stored per layer-0 tile, so coarser levels average the block they
 * cover - one calibration, every zoom level.
 */
export interface ShadeTable {
  /** level the offsets were measured at (0 = layer 0) */
  level: number;
  w: number;
  h: number;
  /** row-major, hundredths of a grey level to ADD to the tile */
  off: number[];
  tiles: number;
  edges: number;
  /** p95 |step| across seams before / after correction, grey levels */
  spread_before: number;
  spread_after: number;
}

export const EMPTY_SHADE: ShadeTable | null = null;

/** Offset to apply to tile (gx, gy) at pyramid level `level`, in grey levels. */
export function shadeOffsetAt(t: ShadeTable | null, level: number, gx: number, gy: number): number {
  if (!t || !t.off || t.off.length === 0) return 0;
  const f = 1 << Math.max(0, level - t.level);
  if (f === 1) {
    if (gx < 0 || gy < 0 || gx >= t.w || gy >= t.h) return 0;
    return (t.off[gy * t.w + gx] ?? 0) / 100;
  }
  const x0 = gx * f;
  const y0 = gy * f;
  let sum = 0;
  let n = 0;
  for (let y = y0; y < y0 + f && y < t.h; y++) {
    for (let x = x0; x < x0 + f && x < t.w; x++) {
      sum += t.off[y * t.w + x] ?? 0;
      n++;
    }
  }
  return n > 0 ? sum / n / 100 : 0;
}
