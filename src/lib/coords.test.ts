import { describe, expect, it } from "vitest";
import type { LevelInfo } from "./ipc";
import {
  fitScale,
  flipAround,
  formatUm,
  layer0Distance,
  layer0ToScreen,
  niceScaleBar,
  normalizeAngle,
  pickLevel,
  pickLevelForScale,
  rotateAround,
  screenToLayer0,
  visibleLayer0,
  zoomAt,
  type Viewport,
} from "./coords";

const ALL = [0, 1, 2, 3, 4, 5, 6, 7, 8];

const lv = (level: number, downsample: number): LevelInfo => ({
  level,
  tiles: 0,
  width: 0,
  height: 0,
  mpp: 0,
  downsample,
});

describe("pickLevel", () => {
  it("picks the finest level that still has a sample for every screen pixel", () => {
    expect(pickLevel(ALL, 1)).toBe(0);
    expect(pickLevel(ALL, 0.5)).toBe(1);
    expect(pickLevel(ALL, 0.4)).toBe(1);
    expect(pickLevel(ALL, 0.01)).toBe(6);
    expect(pickLevel(ALL, 0.001)).toBe(8);
  });

  it("does not stretch a coarser level to gain a little sharpness", () => {
    expect(pickLevel(ALL, 0.62)).toBe(0);
    expect(pickLevel(ALL, 0.75)).toBe(0);
  });

  it("never upsamples beyond 1:1 below 100%", () => {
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
    expect(pickLevel(ALL, 0.4, 1)).toBe(0);
    expect(pickLevel(ALL, 0.2, 8)).toBe(0);
    expect(pickLevel(ALL, 0.1, 8)).toBe(1);
  });

  it("stays inside the levels a slide really has", () => {
    expect(pickLevel([0, 1, 2, 3], 0.001)).toBe(3);
    expect(pickLevel([0, 1, 2, 3], 0.001, 8)).toBe(3);
    expect(pickLevel([0, 2, 4], 0.1)).toBe(2);
    expect(pickLevel([], 1)).toBe(0);
  });
});

describe("pickLevelForScale", () => {
  const pow2 = ALL.map((k) => lv(k, 2 ** k));

  it("matches pickLevel when downsamples are powers of two", () => {
    for (let e = -9; e <= 0; e += 0.07) {
      const scale = 2 ** e;
      for (const bias of [0, 1, 8]) {
        expect(pickLevelForScale(pow2, scale, bias).level).toBe(pickLevel(ALL, scale, bias));
      }
    }
  });

  it("uses the actual non-power-of-two downsample", () => {
    // 1x, 4x, 16x: at scale 1/2 the target downsample is 2 -> level 0 (1x),
    // not level 1 (4x), because 4x would stretch.
    const levels = [lv(0, 1), lv(1, 4), lv(2, 16), lv(3, 64)];
    expect(pickLevelForScale(levels, 1).level).toBe(0);
    expect(pickLevelForScale(levels, 0.5).level).toBe(0);
    expect(pickLevelForScale(levels, 0.25).level).toBe(1);
    expect(pickLevelForScale(levels, 0.0625).level).toBe(2);
    expect(pickLevelForScale(levels, 0.001).level).toBe(3);
    // "high" quality asks for one step finer
    expect(pickLevelForScale(levels, 0.25, 1).level).toBe(0);
  });

  it("handles irregular pyramids and empty lists", () => {
    const levels = [lv(0, 1), lv(1, 2.5), lv(2, 10)];
    expect(pickLevelForScale(levels, 0.25).level).toBe(1);
    expect(pickLevelForScale(levels, 0.05).level).toBe(2);
    const none = pickLevelForScale([], 1);
    expect(none.level).toBe(0);
    expect(none.downsample).toBe(1);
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

  it("round-trips screen and layer-0 under rotation and flips", () => {
    for (const angle of [0, 45, 90, 135, 180, 270]) {
      for (const flipX of [false, true]) {
        for (const flipY of [false, true]) {
          const vp: Viewport = { scale: 0.27, tx: 118.5, ty: -42.25, angle, flipX, flipY };
          for (const [sx, sy] of [
            [0, 0],
            [640, 360],
            [1321.5, 77.25],
          ]) {
            const p = screenToLayer0(vp, sx, sy);
            const back = layer0ToScreen(vp, p.x, p.y);
            expect(back.x).toBeCloseTo(sx, 8);
            expect(back.y).toBeCloseTo(sy, 8);
          }
        }
      }
    }
  });

  it("zooms around the pointer while preserving rotation and flips", () => {
    const vp: Viewport = { scale: 0.4, tx: 30, ty: 80, angle: 37, flipX: true, flipY: false };
    const before = screenToLayer0(vp, 420, 260);
    const next = zoomAt(vp, 420, 260, 2.5, 0.001, 8);
    expect(next.angle).toBe(37);
    expect(next.flipX).toBe(true);
    expect(next.flipY).toBe(false);
    const after = screenToLayer0(next, 420, 260);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
  });

  it("rotates around the screen centre without moving the layer-0 point under it", () => {
    const vp: Viewport = { scale: 0.31, tx: -120, ty: 45, angle: 20, flipX: true };
    const before = screenToLayer0(vp, 300, 200);
    for (const nextAngle of [0, 90, 180, 270, 405, -90, 725]) {
      const next = rotateAround(vp, 300, 200, nextAngle);
      expect(next.angle).toBe(normalizeAngle(nextAngle));
      expect(next.angle).toBeGreaterThanOrEqual(0);
      expect(next.angle).toBeLessThan(360);
      expect(next.scale).toBe(vp.scale);
      expect(next.flipX).toBe(true);
      const after = screenToLayer0(next, 300, 200);
      expect(after.x).toBeCloseTo(before.x, 8);
      expect(after.y).toBeCloseTo(before.y, 8);
    }
  });

  it("flips around the screen centre without moving the layer-0 point under it", () => {
    const vp: Viewport = { scale: 0.5, tx: 10, ty: 20, angle: 33, flipX: false, flipY: false };
    const before = screenToLayer0(vp, 200, 150);
    const fx = flipAround(vp, 200, 150, "x");
    expect(fx.flipX).toBe(true);
    expect(fx.flipY).toBe(false);
    expect(fx.angle).toBe(33);
    const pfx = screenToLayer0(fx, 200, 150);
    expect(pfx.x).toBeCloseTo(before.x, 9);
    expect(pfx.y).toBeCloseTo(before.y, 9);

    const fy = flipAround(fx, 200, 150, "y");
    expect(fy.flipX).toBe(true);
    expect(fy.flipY).toBe(true);
    const pfy = screenToLayer0(fy, 200, 150);
    expect(pfy.x).toBeCloseTo(before.x, 9);
    expect(pfy.y).toBeCloseTo(before.y, 9);
  });

  it("computes the visible layer-0 AABB of all four screen corners under rotation", () => {
    const vp: Viewport = { scale: 1, tx: 100, ty: 50, angle: 90 };
    const r = visibleLayer0(vp, 200, 100);
    // 90deg clockwise: screen x = -y, screen y = x; corners map to AABB
    expect(r.x).toBeCloseTo(-50, 9);
    expect(r.y).toBeCloseTo(-100, 9);
    expect(r.w).toBeCloseTo(100, 9);
    expect(r.h).toBeCloseTo(200, 9);

    const plain = visibleLayer0({ scale: 0.5, tx: 10, ty: 20 }, 200, 100);
    expect(plain).toEqual({ x: -20, y: -40, w: 400, h: 200 });
  });

  it("fits a rectangle inside the view with a margin, limited by the tighter side", () => {
    expect(fitScale(1200, 800, { x: 0, y: 0, w: 1000, h: 500 })).toBeCloseTo(1152 / 1000, 12);
    expect(fitScale(1200, 800, { x: 0, y: 0, w: 400, h: 500 })).toBeCloseTo(752 / 500, 12);
    expect(fitScale(1200, 800, { x: 0, y: 0, w: 2000, h: 100 })).toBeCloseTo(1152 / 2000, 12);
    expect(fitScale(1200, 800, { x: 0, y: 0, w: 0, h: 0 })).toBeGreaterThan(0);
  });
});

describe("layer0Distance", () => {
  it("is the plain Euclidean distance between layer-0 points", () => {
    expect(layer0Distance({ scale: 1, tx: 0, ty: 0 }, { x: 10, y: 10 }, { x: 13, y: 14 })).toBe(5);
  });
});

describe("scale bar", () => {
  it("always lands on 1, 2 or 5 times a power of ten", () => {
    for (let e = -4; e <= 0; e += 0.05) {
      const bar = niceScaleBar(2 ** e, 0.2738);
      const mantissa = bar.um / 10 ** Math.floor(Math.log10(bar.um) + 1e-9);
      expect([1, 2, 5]).toContain(Math.round(mantissa));
      expect(bar.px).toBeLessThanOrEqual(110 + 1e-6);
      expect(bar.px).toBeGreaterThan(110 / 10.01);
    }
  });

  it("works out one case by hand", () => {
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
