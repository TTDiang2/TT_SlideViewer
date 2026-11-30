/**
 * Scanner-overlap geometry.
 *
 * The table names photo boundaries in layer-0 tiles.  A boundary is converted
 * to an exact, fractional position in the level being drawn; no rounding to a
 * tile row is involved.  This matters at L4 and coarser, where one stored tile
 * contains several photo boundaries and therefore needs several cropped
 * segments, not one crop at its trailing edge.
 */

import { DEFAULT_TILE_H, DEFAULT_TILE_W } from "./coords";

export interface SeamTable {
  rows0: Record<string, number>;
  cols0: Record<string, number>;
  manual_rows0?: number[];
  manual_cols0?: number[];
  tested: number;
  hits: number;
  u_row: number;
  u_col: number;
  level: number;
  divisions?: number;
  /** the user cleared the correction for this slide */
  cleared?: boolean;
  v?: number;
}

/** Tables written by this version of the app; older ones are re-measured. */
export const TABLE_VERSION = 3;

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

export class SeamMap {
  readonly step: number;
  readonly nCols: number;
  readonly nRows: number;
  readonly tileW: number;
  readonly tileH: number;
  private readonly xCuts: Cut[];
  private readonly yCuts: Cut[];

  constructor(
    table: SeamTable | null | undefined,
    step: number,
    nCols: number,
    nRows: number,
    tileW: number = DEFAULT_TILE_W,
    tileH: number = DEFAULT_TILE_H,
  ) {
    this.step = step;
    this.nCols = nCols;
    this.nRows = nRows;
    this.tileW = tileW;
    this.tileH = tileH;
    this.xCuts = cutsAtLevel(table?.cols0, step, tileW);
    this.yCuts = cutsAtLevel(table?.rows0, step, tileH);
  }

  /** True when the table removes anything, i.e. coordinates are remapped. */
  get active() {
    return this.xCuts.length > 0 || this.yCuts.length > 0;
  }

  /** Total width removed by the cuts at or before `at`. */
  private static before(cuts: Cut[], at: number) {
    let cut = 0;
    for (const c of cuts) {
      if (c.b <= at + 1e-7) cut += c.u;
      else break;
    }
    return cut;
  }

  /** Original level coordinate -> corrected level coordinate. */
  private mapCoord(v: number, cuts: Cut[]) {
    return v - SeamMap.before(cuts, v);
  }

  /**
   * Source/destination runs for one tile.  The duplicated band immediately
   * before each photo boundary is omitted.  Adjacent runs share exactly the
   * same destination coordinate, including when several boundaries fall
   * inside one coarse-level tile.
   */
  private static segments(index: number, tileSize: number, cuts: Cut[]): SeamSegment[] {
    const start = index * tileSize;
    const end = start + tileSize;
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
    return SeamMap.segments(i, this.tileW, this.xCuts);
  }

  segmentsY(j: number) {
    return SeamMap.segments(j, this.tileH, this.yCuts);
  }

  /** Corrected position of the leading edge of tile column `i` / row `j`. */
  offX(i: number) {
    return this.mapCoord(i * this.tileW, this.xCuts);
  }

  offY(j: number) {
    return this.mapCoord(j * this.tileH, this.yCuts);
  }

  indexAtX(cx: number) {
    let i = Math.max(0, Math.floor(cx / this.tileW));
    while (i > 0 && this.offX(i) > cx) i -= 1;
    while (i < this.nCols && this.offX(i + 1) <= cx) i += 1;
    return Math.max(0, i);
  }

  indexAtY(cy: number) {
    let i = Math.max(0, Math.floor(cy / this.tileH));
    while (i > 0 && this.offY(i) > cy) i -= 1;
    while (i < this.nRows && this.offY(i + 1) <= cy) i += 1;
    return Math.max(0, i);
  }

  private inverse(c: number, xAxis: boolean) {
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
      x: this.mapCoord(x / this.step, this.xCuts),
      y: this.mapCoord(y / this.step, this.yCuts),
    };
  }

  /** corrected level px -> layer-0 point */
  fromCorrected(cx: number, cy: number) {
    return {
      x: this.inverse(cx, true) * this.step,
      y: this.inverse(cy, false) * this.step,
    };
  }
}
