import { describe, expect, it } from "vitest";
import { SeamMap, type SeamTable } from "./seam";
import {
  fitScale,
  formatUm,
  layer0Distance,
  layer0ToScreen,
  niceScaleBar,
  pickLevel,
  screenToLayer0,
  zoomAt,
  type Viewport,
} from "./coords";

const ALL = [0, 1, 2, 3, 4, 5, 6, 7, 8];

describe("pickLevel", () => {
  it("picks the finest level that still has a sample for every screen pixel", () => {
    expect(pickLevel(ALL, 1)).toBe(0);
    expect(pickLevel(ALL, 0.5)).toBe(1);
    expect(pickLevel(ALL, 0.4)).toBe(1);
    expect(pickLevel(ALL, 0.01)).toBe(6);
    expect(pickLevel(ALL, 0.001)).toBe(8);
  });

  it("does not stretch a coarser level to gain a little sharpness", () => {
    // 62% used to round to L1 and stretch it 1.24x, which is visibly softer
    // than the layer-0 data the scanner stored
    expect(pickLevel(ALL, 0.62)).toBe(0);
    expect(pickLevel(ALL, 0.75)).toBe(0);
  });

  it("never upsamples beyond 1:1 below 100%", () => {
    // above 100% there is nothing finer than layer 0, so it is upsampled by design
    for (let e = -9; e <= 0; e += 0.05) {
      const scale = 2 ** e;
      for (const bias of [0, 1, 8]) {
        const k = pickLevel(ALL, scale, bias);
        expect(scale * 2 ** k).toBeLessThanOrEqual(1 + 1e-9);
        expect(scale * 2 ** k).toBeGreaterThanOrEqual(bias >= 8 ? 0.125 : 0.25);
      }
    }
  });

  it("applies the quality presets", () => {
    // "high": one level finer than standard
    expect(pickLevel(ALL, 0.4, 1)).toBe(0);
    // "ultra": always the finest level, but never more than 8x oversampled
    expect(pickLevel(ALL, 0.2, 8)).toBe(0);
    expect(pickLevel(ALL, 0.1, 8)).toBe(1);
  });

  it("stays inside the levels a slide really has", () => {
    expect(pickLevel([0, 1, 2, 3], 0.001)).toBe(3);
    expect(pickLevel([0, 1, 2, 3], 0.001, 8)).toBe(3);
    // a gap in the pyramid: the nearest coarser level there is
    expect(pickLevel([0, 2, 4], 0.1)).toBe(2);
    expect(pickLevel([], 1)).toBe(0);
  });
});

describe("viewport maths", () => {
  it("zooms around the point under the pointer", () => {
    const vp: Viewport = { scale: 0.37, tx: -812.4, ty: 301.7 };
    const anchors = [
      [0, 0],
      [640, 360],
      [1333.5, 711.25],
    ];
    for (const [sx, sy] of anchors) {
      for (const f of [1.35, 1 / 1.35, 5, 0.1]) {
        const next = zoomAt(vp, sx, sy, f, 0.00005, 8);
        expect((sx - next.tx) / next.scale).toBeCloseTo((sx - vp.tx) / vp.scale, 9);
        expect((sy - next.ty) / next.scale).toBeCloseTo((sy - vp.ty) / vp.scale, 9);
      }
    }
  });

  it("clamps the zoom to its limits", () => {
    const vp: Viewport = { scale: 1, tx: 0, ty: 0 };
    expect(zoomAt(vp, 10, 10, 1000, 0.001, 8).scale).toBe(8);
    expect(zoomAt(vp, 10, 10, 0.0001, 0.001, 8).scale).toBe(0.001);
  });

  it("converts screen and layer-0 coordinates into each other", () => {
    const vp: Viewport = { scale: 0.113, tx: 41.5, ty: -900.25 };
    const p = screenToLayer0(vp, 640, 360);
    const back = layer0ToScreen(vp, p.x, p.y);
    expect(back.x).toBeCloseTo(640, 9);
    expect(back.y).toBeCloseTo(360, 9);
  });

  it("fits a rectangle inside the view with a margin, limited by the tighter side", () => {
    // 1000 wide in 1152 is tighter than 500 high in 752
    expect(fitScale(1200, 800, { x: 0, y: 0, w: 1000, h: 500 })).toBeCloseTo(1152 / 1000, 12);
    expect(fitScale(1200, 800, { x: 0, y: 0, w: 400, h: 500 })).toBeCloseTo(752 / 500, 12);
    expect(fitScale(1200, 800, { x: 0, y: 0, w: 2000, h: 100 })).toBeCloseTo(1152 / 2000, 12);
    expect(fitScale(1200, 800, { x: 0, y: 0, w: 0, h: 0 })).toBeGreaterThan(0);
  });
});

describe("layer0Distance", () => {
  const table: SeamTable = {
    rows0: { 15: 133 },
    cols0: { 7: 127 },
    tested: 0,
    hits: 2,
    u_row: 133,
    u_col: 127,
    level: 0,
    divisions: 8,
    v: 3,
  };

  it("is the plain distance when nothing is corrected", () => {
    expect(layer0Distance({ scale: 1, tx: 0, ty: 0 }, { x: 10, y: 10 }, { x: 13, y: 14 })).toBe(5);
    const idle = { scale: 1, tx: 0, ty: 0, seam: new SeamMap(null, 1, 400, 800) };
    expect(layer0Distance(idle, { x: 10, y: 10 }, { x: 13, y: 14 })).toBe(5);
  });

  it("does not count the repeated band a line across a photo boundary crosses", () => {
    const vp: Viewport = { scale: 1, tx: 0, ty: 0, seam: new SeamMap(table, 1, 400, 800) };
    // nominal 2280 and 2447 are 167 apart on paper and 40 apart on screen
    expect(layer0Distance(vp, { x: 2280, y: 500 }, { x: 2447, y: 500 })).toBeCloseTo(40, 9);
    // both ends on the same side of the boundary: nothing to remove
    expect(layer0Distance(vp, { x: 100, y: 500 }, { x: 160, y: 500 })).toBeCloseTo(60, 9);
    expect(layer0Distance(vp, { x: 2447, y: 500 }, { x: 2507, y: 500 })).toBeCloseTo(60, 9);
  });

  it("handles a column and a row boundary at once", () => {
    const vp: Viewport = { scale: 1, tx: 0, ty: 0, seam: new SeamMap(table, 1, 400, 800) };
    // nominal (2280, 4000) -> (2447, 4200): 167 x 200 on paper, 40 x 67 on screen
    expect(layer0Distance(vp, { x: 2280, y: 4000 }, { x: 2447, y: 4200 })).toBeCloseTo(Math.hypot(40, 67), 9);
  });

  it("gives the same length at every pyramid level", () => {
    const a = { x: 2280, y: 4000 };
    const b = { x: 2447, y: 4200 };
    const lengths = [1, 2, 4, 8].map(
      (step) => layer0Distance({ scale: 1 / step, tx: 0, ty: 0, seam: new SeamMap(table, step, 400, 800) }, a, b),
    );
    for (const l of lengths) expect(l).toBeCloseTo(Math.hypot(40, 67), 9);
  });
});

describe("scale bar", () => {
  it("always lands on 1, 2 or 5 times a power of ten", () => {
    for (let e = -4; e <= 0; e += 0.05) {
      const bar = niceScaleBar(2 ** e, 0.2738);
      const mantissa = bar.um / 10 ** Math.floor(Math.log10(bar.um) + 1e-9);
      expect([1, 2, 5]).toContain(Math.round(mantissa));
      // never longer than the target, and not absurdly shorter
      expect(bar.px).toBeLessThanOrEqual(110 + 1e-6);
      expect(bar.px).toBeGreaterThan(110 / 10.01);
    }
  });

  it("works out one case by hand", () => {
    // 0.27 um/px at 1% is 27 um per screen pixel; a ~3000 um bar is best shown as 2 mm
    const bar = niceScaleBar(0.01, 0.27);
    expect(bar.um).toBe(2000);
    expect(bar.px).toBeCloseTo(2000 / 27, 9);
  });

  it("formats lengths the way a pathologist reads them", () => {
    expect(formatUm(0.5)).toBe("0.5 µm");
    expect(formatUm(12.3)).toBe("12 µm");
    expect(formatUm(178.6)).toBe("179 µm");
    expect(formatUm(1500)).toBe("1.50 mm");
    expect(formatUm(15000)).toBe("15 mm");
    expect(formatUm(1_500_000)).toBe("1.50 m");
  });
});
