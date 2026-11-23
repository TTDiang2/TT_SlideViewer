/**
 * Scanner-overlap geometry.
 *
 * The table names photo boundaries in layer-0 tiles.  A boundary is converted
 * to an exact, fractional position in the level being drawn; no rounding to a
 * tile row is involved.  This matters at L4 and coarser, where one stored tile
 * contains several photo boundaries and therefore needs several cropped
 * segments, not one crop at its trailing edge.
 */

import { TILE_W, TILE_H } from "./coords";

export { TILE_W, TILE_H };

export interface SeamTable {
  rows0: Record<string, number>;
  cols0: Record<string, number>;
  suspect_rows0?: Record<string, number>;
  suspect_cols0?: Record<string, number>;
  manual_rows0?: number[];
  manual_cols0?: number[];
  checked_rows?: number;
  checked_cols?: number;
  tested: number;
  hits: number;
  u_row: number;
  u_col: number;
  level: number;
  divisions?: number;
  /** Legacy v3 fields. Deliberately not rendered: translating individual
   * tiles opens gaps on the perpendicular tile grid. */
  dx_rows0?: Record<string, number>;
  dy_cols0?: Record<string, number>;
  v?: number;
}

export const EMPTY_TABLE: SeamTable = {
  rows0: {},
  cols0: {},
  tested: 0,
  hits: 0,
  u_row: 0,
  u_col: 0,
  level: 0,
};

export function tableIsEmpty(t: SeamTable | null | undefined) {
  if (!t) return true;
  return Object.keys(t.rows0 ?? {}).length === 0 && Object.keys(t.cols0 ?? {}).length === 0;
}

type Entry = [number, number];
type Cut = { b: number; u: number };
export type SeamSegment = { s0: number; s1: number; d0: number; d1: number };

/** Layer-0 tile-boundary table -> exact cuts in this level's pixels. */
function cutsAtLevel(
  entries: Record<string, number> | undefined,
  step: number,
  tileSize: number,
): Cut[] {
  const out: Cut[] = [];
  for (const [key, value] of Object.entries(entries ?? {})) {
    const k0 = Number(key);
    const u0 = Number(value);
    if (!Number.isFinite(k0) || !Number.isFinite(u0) || u0 <= 0) continue;
    const b = ((k0 + 1) * tileSize) / step;
    const u = u0 / step;
    if (b > 0 && u > 0) out.push({ b, u });
  }
  return out.sort((a, b) => a.b - b.b);
}

/** Kept for callers that only need the old tile-index representation. */
export function seamAtLevel(
  entries: Record<string, number> | undefined,
  step: number,
  _divisions = 0,
): Entry[] {
  const out: Entry[] = [];
  for (const [key, value] of Object.entries(entries ?? {})) {
    const k0 = Number(key);
    const u0 = Number(value);
    if (!Number.isFinite(k0) || !Number.isFinite(u0) || u0 <= 0) continue;
    const idx = Math.round((k0 + 1) / step) - 1;
    const u = Math.round(u0 / step);
    if (idx >= 0 && u >= 1) out.push([idx, u]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

export class SeamMap {
  readonly step: number;
  readonly nCols: number;
  readonly nRows: number;
  readonly uniformCol: number;
  readonly uniformRow: number;
  private readonly xCuts: Cut[];
  private readonly yCuts: Cut[];

  constructor(
    table: SeamTable | null | undefined,
    step: number,
    nCols: number,
    nRows: number,
    uniform?: { row: number; col: number } | null,
  ) {
    this.step = step;
    this.nCols = nCols;
    this.nRows = nRows;
    this.uniformCol = Math.max(0, (uniform?.col ?? 0) / step);
    this.uniformRow = Math.max(0, (uniform?.row ?? 0) / step);
    this.xCuts = this.uniformCol > 0 ? [] : cutsAtLevel(table?.cols0, step, TILE_W);
    this.yCuts = this.uniformRow > 0 ? [] : cutsAtLevel(table?.rows0, step, TILE_H);
  }

  get active() {
    return this.xCuts.length > 0 || this.yCuts.length > 0 || this.uniformCol > 0 || this.uniformRow > 0;
  }

  private static before(cuts: Cut[], at: number) {
    let cut = 0;
    for (const c of cuts) {
      if (c.b <= at + 1e-7) cut += c.u;
      else break;
    }
    return cut;
  }

  /** Original level coordinate -> corrected level coordinate. */
  private mapCoord(v: number, cuts: Cut[], uniform: number, tileSize: number) {
    if (uniform > 0) return (v / tileSize) * (tileSize - uniform);
    return v - SeamMap.before(cuts, v);
  }

  /**
   * Source/destination runs for one tile.  The duplicated band immediately
   * before each photo boundary is omitted.  Adjacent runs share exactly the
   * same destination coordinate, including when several boundaries fall
   * inside one coarse-level tile.
   */
  private static segments(
    index: number,
    tileSize: number,
    cuts: Cut[],
    uniform: number,
  ): SeamSegment[] {
    const start = index * tileSize;
    const end = start + tileSize;
    if (uniform > 0) {
      const pitch = tileSize - uniform;
      return [{ s0: start, s1: end - uniform, d0: index * pitch, d1: (index + 1) * pitch }];
    }
    const out: SeamSegment[] = [];
    let source = start;
    let dest = start - SeamMap.before(cuts, start);
    for (const cut of cuts) {
      if (cut.b <= start + 1e-7) continue;
      if (cut.b > end + 1e-7) break;
      const keepEnd = Math.max(source, cut.b - cut.u);
      if (keepEnd > source + 1e-7) {
        const d1 = dest + keepEnd - source;
        out.push({ s0: source, s1: keepEnd, d0: dest, d1 });
        dest = d1;
      }
      // Skip the repeated source band.  The next run starts at the same
      // destination edge, so there is neither a gap nor a double-drawn band.
      source = cut.b;
    }
    if (end > source + 1e-7) {
      out.push({ s0: source, s1: end, d0: dest, d1: dest + end - source });
    }
    if (out.length === 0) {
      const d = start - SeamMap.before(cuts, start);
      out.push({ s0: start, s1: start, d0: d, d1: d });
    }
    return out;
  }

  segmentsX(i: number) {
    return SeamMap.segments(i, TILE_W, this.xCuts, this.uniformCol);
  }

  segmentsY(i: number) {
    return SeamMap.segments(i, TILE_H, this.yCuts, this.uniformRow);
  }

  offX(i: number) {
    return this.mapCoord(i * TILE_W, this.xCuts, this.uniformCol, TILE_W);
  }

  offY(i: number) {
    return this.mapCoord(i * TILE_H, this.yCuts, this.uniformRow, TILE_H);
  }

  keepW(i: number) {
    return this.segmentsX(i).reduce((n, s) => n + s.s1 - s.s0, 0);
  }

  keepH(i: number) {
    return this.segmentsY(i).reduce((n, s) => n + s.s1 - s.s0, 0);
  }

  indexAtX(cx: number) {
    let i = Math.max(0, Math.floor(cx / TILE_W));
    while (i > 0 && this.offX(i) > cx) i -= 1;
    while (i < this.nCols && this.offX(i + 1) <= cx) i += 1;
    return Math.max(0, i);
  }

  indexAtY(cy: number) {
    let i = Math.max(0, Math.floor(cy / TILE_H));
    while (i > 0 && this.offY(i) > cy) i -= 1;
    while (i < this.nRows && this.offY(i + 1) <= cy) i += 1;
    return Math.max(0, i);
  }

  private inverse(c: number, tileSize: number, xAxis: boolean) {
    const index = xAxis ? this.indexAtX(c) : this.indexAtY(c);
    const runs = xAxis ? this.segmentsX(index) : this.segmentsY(index);
    for (const r of runs) {
      if (c >= r.d0 - 1e-7 && c <= r.d1 + 1e-7 && r.d1 > r.d0) {
        return r.s0 + Math.max(0, Math.min(r.d1 - r.d0, c - r.d0));
      }
    }
    const last = runs[runs.length - 1];
    return c < runs[0].d0 ? runs[0].s0 : last.s1;
  }

  /** layer-0 point -> corrected level px */
  toCorrected(x: number, y: number) {
    return {
      x: this.mapCoord(x / this.step, this.xCuts, this.uniformCol, TILE_W),
      y: this.mapCoord(y / this.step, this.yCuts, this.uniformRow, TILE_H),
    };
  }

  /** corrected level px -> layer-0 point */
  fromCorrected(cx: number, cy: number) {
    return {
      x: this.inverse(cx, TILE_W, true) * this.step,
      y: this.inverse(cy, TILE_H, false) * this.step,
    };
  }
}

export function identityMap(step: number, nCols = 4096, nRows = 4096) {
  return new SeamMap(null, step, nCols, nRows);
}
