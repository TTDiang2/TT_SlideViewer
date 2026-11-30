import { describe, expect, it } from "vitest";
import { DEFAULT_TILE_H, DEFAULT_TILE_W } from "./coords";
import { TABLE_VERSION, SeamMap, type SeamTable } from "./seam";

const table = (rows0: Record<string, number>, cols0: Record<string, number> = {}): SeamTable => ({
  rows0,
  cols0,
  tested: 0,
  hits: 0,
  u_row: 0,
  u_col: 0,
  level: 0,
  divisions: 8,
  v: TABLE_VERSION,
});

/** Boundaries every 8 tiles, the way a real scan has them, all with the same overlap. */
const scanTable = (rowTiles: number, colTiles: number, uRow = 133, uCol = 127): SeamTable => {
  const rows0: Record<string, number> = {};
  const cols0: Record<string, number> = {};
  for (let k = 7; k < rowTiles; k += 8) rows0[String(k)] = uRow;
  for (let k = 7; k < colTiles; k += 8) cols0[String(k)] = uCol;
  return table(rows0, cols0);
};

describe("SeamMap", () => {
  it("is the nominal grid when there is no table", () => {
    const m = new SeamMap(null, 1, 40, 60);
    expect(m.active).toBe(false);
    expect(m.offX(7)).toBe(7 * DEFAULT_TILE_W);
    expect(m.offY(3)).toBe(3 * DEFAULT_TILE_H);
    expect(m.segmentsX(7)).toEqual([
      { s0: 7 * DEFAULT_TILE_W, s1: 8 * DEFAULT_TILE_W, d0: 7 * DEFAULT_TILE_W, d1: 8 * DEFAULT_TILE_W },
    ]);
  });

  it("takes the repeated band off the tile before a boundary, and pulls the next tile up", () => {
    const m = new SeamMap(table({}, { 7: 132 }), 1, 40, 60);
    expect(m.active).toBe(true);
    expect(m.offX(7)).toBe(7 * DEFAULT_TILE_W);
    expect(m.offX(8)).toBe(8 * DEFAULT_TILE_W - 132);
    // the last 132 source columns of tile 7 repeat the first 132 of tile 8: they are dropped
    expect(m.segmentsX(7)).toEqual([
      { s0: 7 * DEFAULT_TILE_W, s1: 8 * DEFAULT_TILE_W - 132, d0: 7 * DEFAULT_TILE_W, d1: 8 * DEFAULT_TILE_W - 132 },
    ]);
    expect(m.segmentsX(8)[0]).toEqual({
      s0: 8 * DEFAULT_TILE_W,
      s1: 9 * DEFAULT_TILE_W,
      d0: 8 * DEFAULT_TILE_W - 132,
      d1: 9 * DEFAULT_TILE_W - 132,
    });
  });

  it("tiles every level's corrected pitch exactly, losing nothing but the repeated bands", () => {
    // enough boundaries that even an L8 tile (256 layer-0 tiles) is fully covered
    const t = scanTable(600, 600);
    const piecesPerTile: number[] = [];
    for (let level = 0; level <= 8; level++) {
      const step = 1 << level;
      const m = new SeamMap(t, step, 400, 800);
      for (const axis of ["x", "y"] as const) {
        const tile = axis === "x" ? DEFAULT_TILE_W : DEFAULT_TILE_H;
        const entries = axis === "x" ? t.cols0 : t.rows0;
        const overlaps = Object.values(entries).map((u) => u / step);
        const segments = (i: number) => (axis === "x" ? m.segmentsX(i) : m.segmentsY(i));
        const offset = (i: number) => (axis === "x" ? m.offX(i) : m.offY(i));
        const cutsIn = (i: number) =>
          Object.keys(entries).filter((k) => {
            const b = (Number(k) + 1) * (axis === "x" ? DEFAULT_TILE_W : DEFAULT_TILE_H) / step;
            return b > i * tile + 1e-7 && b <= (i + 1) * tile + 1e-7;
          }).length;

        for (let i = 0; i < 6; i++) {
          const s = segments(i);
          // the runs cover the tile's corrected extent and butt together
          expect(s[0].d0).toBeCloseTo(offset(i), 6);
          expect(s[s.length - 1].d1).toBeCloseTo(offset(i + 1), 6);
          for (let j = 1; j < s.length; j++) {
            expect(s[j].d0).toBeCloseTo(s[j - 1].d1, 6);
            expect(s[j].s0).toBeGreaterThanOrEqual(s[j - 1].s1 - 1e-6);
          }
          for (const r of s) {
            expect(r.s0).toBeGreaterThanOrEqual(i * tile - 1e-6);
            expect(r.s1).toBeLessThanOrEqual((i + 1) * tile + 1e-6);
            expect(r.d1 - r.d0).toBeCloseTo(r.s1 - r.s0, 6);
          }
          // kept + removed = the whole tile
          const kept = s.reduce((n, r) => n + (r.s1 - r.s0), 0);
          expect(kept + cutsIn(i) * overlaps[0]).toBeCloseTo(tile, 5);
          if (axis === "x" && i === 0) piecesPerTile[level] = s.length;
        }
      }
    }
    // one photo spans 8 tiles: 1 boundary per tile up to L3, 2 at L4, 4 at L5, ...
    expect(piecesPerTile).toEqual([1, 1, 1, 1, 2, 4, 8, 16, 32]);
  });

  it("keeps a boundary that falls mid-tile at its exact fractional position", () => {
    // at L4 one tile holds 16 layer-0 tiles: the photo edge sits at 151.5 px, not on a pixel
    const m = new SeamMap(scanTable(64, 64), 16, 20, 20);
    const [first, second] = m.segmentsX(0);
    const u = 127 / 16; // columns carry the column overlap
    expect(first.s1).toBeCloseTo(151.5 - u, 9);
    expect(second.s0).toBeCloseTo(151.5, 9);
    expect(second.d0).toBeCloseTo(first.d1, 9);
  });

  it("finds the tile a corrected coordinate falls in", () => {
    // the grid bounds are the slide's tile counts, as the renderer passes them
    const m = new SeamMap(scanTable(64, 64), 1, 100, 100);
    for (let i = 0; i < 12; i++) {
      expect(m.indexAtX(m.offX(i) + 0.5)).toBe(i);
      expect(m.indexAtX(m.offX(i + 1) - 0.5)).toBe(i);
      expect(m.indexAtY(m.offY(i) + 0.5)).toBe(i);
    }
    expect(m.indexAtX(-10)).toBe(0);
  });

  it("converts between layer-0 and corrected coordinates both ways", () => {
    const m = new SeamMap(scanTable(64, 64), 1, 100, 100);
    // points outside the repeated bands, which are the only ones shown
    for (const x of [0, 100, 2121 + 50, 2450, 5000, 9000]) {
      const c = m.toCorrected(x, 1000);
      expect(m.fromCorrected(c.x, c.y).x).toBeCloseTo(x, 6);
    }
    // content moves up by exactly the bands removed before it
    expect(m.toCorrected(9 * DEFAULT_TILE_W, 0).x).toBeCloseTo(9 * DEFAULT_TILE_W - 127, 6);
  });

  it("maps a position inside a removed band to the pixels that are shown there", () => {
    const m = new SeamMap(table({}, { 7: 132 }), 1, 40, 60);
    // tile 7's tail is not drawn; tile 8's head is, and it holds the same tissue
    expect(m.fromCorrected(2300, 0).x).toBe(2300 + 132);
    const c = m.toCorrected(2429, 10);
    expect(m.fromCorrected(c.x, c.y).x).toBeCloseTo(2429, 6);
  });

  it("uses the tile size of the slide, not a constant", () => {
    const square = new SeamMap(null, 1, 10, 10, 256, 256);
    expect(square.offX(3)).toBe(768);
    expect(square.offY(5)).toBe(1280);
    const cut = new SeamMap(table({}, { 7: 64 }), 1, 10, 10, 256, 256);
    expect(cut.offX(8)).toBe(8 * 256 - 64);
    expect(cut.offY(8)).toBe(8 * 256);
  });

  it("ignores entries that make no sense", () => {
    const m = new SeamMap(table({}, { abc: 10, 7: 0, 9: -5, 11: NaN }), 1, 10, 10);
    expect(m.active).toBe(false);
    expect(m.offX(8)).toBe(8 * DEFAULT_TILE_W);
  });
});
