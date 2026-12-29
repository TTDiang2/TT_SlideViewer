import { describe, expect, it } from "vitest";
import {
  ADJUSTMENT_PRESETS,
  applyAdjustmentsToImageData,
  buildGammaLut,
  isNeutralAdjustments,
} from "./imageAdjust";
import { DEFAULT_ADJUSTMENTS, type ImageAdjustments } from "./types";

const adj = (p: Partial<ImageAdjustments>): ImageAdjustments => ({ ...DEFAULT_ADJUSTMENTS, ...p });

describe("isNeutralAdjustments", () => {
  it("detects the neutral preset", () => {
    expect(isNeutralAdjustments(DEFAULT_ADJUSTMENTS)).toBe(true);
    expect(isNeutralAdjustments(undefined)).toBe(true);
    expect(isNeutralAdjustments(adj({ brightness: 101 }))).toBe(false);
    expect(isNeutralAdjustments(adj({ contrast: 99 }))).toBe(false);
    expect(isNeutralAdjustments(adj({ gamma: 1.1 }))).toBe(false);
    expect(isNeutralAdjustments(adj({ saturation: 0 }))).toBe(false);
  });

  it("ships four presets with the documented values", () => {
    expect(ADJUSTMENT_PRESETS.map((p) => p.name)).toEqual(["默认", "H&E 增强", "高对比", "灰度"]);
    expect(ADJUSTMENT_PRESETS[1].adjustments).toEqual({
      brightness: 103,
      contrast: 118,
      gamma: 0.92,
      saturation: 122,
    });
    expect(ADJUSTMENT_PRESETS[2].adjustments).toEqual({
      brightness: 100,
      contrast: 135,
      gamma: 0.95,
      saturation: 105,
    });
    expect(ADJUSTMENT_PRESETS[3].adjustments).toEqual({
      brightness: 100,
      contrast: 110,
      gamma: 1.0,
      saturation: 0,
    });
  });
});

describe("buildGammaLut", () => {
  it("is the identity for gamma 1 and keeps the endpoints fixed", () => {
    const id = buildGammaLut(1);
    expect(id.length).toBe(256);
    expect(Array.from(id.slice(0, 5))).toEqual([0, 1, 2, 3, 4]);
    expect(id[255]).toBe(255);
    for (const g of [0.4, 0.92, 1.5, 2.4]) {
      const lut = buildGammaLut(g);
      expect(lut[0]).toBe(0);
      expect(lut[255]).toBe(255);
      for (let i = 0; i < 256; i++) {
        expect(lut[i]).toBe(Math.round(255 * Math.pow(i / 255, 1 / g)));
      }
    }
  });

  it("brightens with gamma > 1 and darkens with gamma < 1", () => {
    expect(buildGammaLut(2)[128]).toBeGreaterThan(128);
    expect(buildGammaLut(0.5)[128]).toBeLessThan(128);
  });
});

describe("applyAdjustmentsToImageData", () => {
  it("leaves pixels untouched when neutral", () => {
    const data = new Uint8ClampedArray([10, 20, 30, 255, 200, 100, 50, 128]);
    const copy = Array.from(data);
    applyAdjustmentsToImageData(data, DEFAULT_ADJUSTMENTS);
    expect(Array.from(data)).toEqual(copy);
  });

  it("applies brightness, contrast and saturation in CSS order", () => {
    const data = new Uint8ClampedArray([100, 150, 200, 255]);
    applyAdjustmentsToImageData(data, adj({ brightness: 110 }));
    expect(Array.from(data.slice(0, 3))).toEqual([110, 165, 220]);
    expect(data[3]).toBe(255);
  });

  it("saturate 0 produces a greyscale image", () => {
    const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 200, 100, 255]);
    applyAdjustmentsToImageData(data, adj({ saturation: 0 }));
    expect(data[0]).toBe(data[1]);
    expect(data[1]).toBe(data[2]);
    expect(data[4]).toBe(data[5]);
    expect(data[5]).toBe(data[6]);
    expect(data[0]).toBe(Math.round(255 * 0.2126));
  });

  it("clamps out-of-range channels", () => {
    const data = new Uint8ClampedArray([250, 10, 128, 255]);
    applyAdjustmentsToImageData(data, adj({ brightness: 150, contrast: 150 }));
    expect(data[0]).toBe(255);
    expect(data[1]).toBe(0);
  });

  it("gamma matches the LUT and preserves alpha", () => {
    const data = new Uint8ClampedArray([0, 64, 128, 255, 255, 200, 100, 77]);
    const expected = Array.from(data);
    const lut = buildGammaLut(0.8);
    expected[0] = lut[expected[0]];
    expected[1] = lut[expected[1]];
    expected[2] = lut[expected[2]];
    expected[4] = lut[expected[4]];
    expected[5] = lut[expected[5]];
    expected[6] = lut[expected[6]];
    applyAdjustmentsToImageData(data, adj({ gamma: 0.8 }));
    expect(Array.from(data)).toEqual(expected);
    expect(data[3]).toBe(255);
    expect(data[7]).toBe(77);
  });

  it("saturation applies after brightness and contrast", () => {
    const a = new Uint8ClampedArray([100, 150, 200, 255]);
    applyAdjustmentsToImageData(a, adj({ brightness: 110, contrast: 120, saturation: 0 }));
    // brightness: 110,165,220; contrast 120: (v-127.5)*1.2+127.5 = 106.5,172.5,238.5
    const luma = 106.5 * 0.2126 + 172.5 * 0.7152 + 238.5 * 0.0722;
    const want = Math.round(luma);
    expect(a[0]).toBe(want);
    expect(a[1]).toBe(want);
    expect(a[2]).toBe(want);
  });
});
