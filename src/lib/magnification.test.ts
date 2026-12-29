import { describe, expect, it } from "vitest";
import type { LevelInfo } from "./ipc";
import {
  MAG_PRESETS,
  availableMagPresets,
  bestLevelForExportMag,
  formatMagnification,
  magnificationToScale,
  scaleToMagnification,
} from "./magnification";

const lv = (level: number, downsample: number): LevelInfo => ({
  level,
  tiles: 0,
  width: 0,
  height: 0,
  mpp: 0,
  downsample,
});

const levels = [lv(0, 1), lv(1, 4), lv(2, 16), lv(3, 64)];

describe("magnification conversion", () => {
  it("exposes the standard presets", () => {
    expect([...MAG_PRESETS]).toEqual([1, 2, 4, 10, 20, 40]);
  });

  it("converts scale to and from magnification", () => {
    expect(scaleToMagnification(0.5, 40)).toBe(20);
    expect(scaleToMagnification(1, 20)).toBe(20);
    expect(scaleToMagnification(0.25, 40)).toBe(10);
    expect(scaleToMagnification(1, 0)).toBe(0);
    expect(scaleToMagnification(1, -10)).toBe(0);
    expect(scaleToMagnification(1, NaN)).toBe(0);
    expect(scaleToMagnification(NaN, 40)).toBe(0);

    expect(magnificationToScale(20, 40)).toBe(0.5);
    expect(magnificationToScale(20, 20)).toBe(1);
    expect(magnificationToScale(10.5, 0)).toBe(1);
    expect(magnificationToScale(10, -5)).toBe(1);
    expect(magnificationToScale(NaN, 40)).toBe(1);
    expect(magnificationToScale(20, NaN)).toBe(1);
  });

  it("lists available presets and returns none for uncalibrated objectives", () => {
    expect(availableMagPresets(0)).toEqual([]);
    expect(availableMagPresets(-1)).toEqual([]);
    expect(availableMagPresets(NaN)).toEqual([]);
    expect(availableMagPresets(1)).toEqual([...MAG_PRESETS]);
    expect(availableMagPresets(20)).toEqual([...MAG_PRESETS]);
    expect(availableMagPresets(40)).toEqual([...MAG_PRESETS]);

    const a = availableMagPresets(20);
    a.push(999);
    expect(availableMagPresets(20)).not.toContain(999);
  });

  it("formats magnification labels compactly", () => {
    expect(formatMagnification(1, 20)).toBe("20×");
    expect(formatMagnification(0.5, 20)).toBe("10×");
    expect(formatMagnification(0.525, 20)).toBe("10.5×");
    expect(formatMagnification(0.0625, 20)).toBe("1.25×");
    expect(formatMagnification(0.01, 20)).toBe("0.2×");
    expect(formatMagnification(1, 0)).toBe("0×");
  });
});

describe("bestLevelForExportMag", () => {
  it("picks the least-detailed level still meeting the target magnification", () => {
    expect(bestLevelForExportMag(levels, 40, 40).level).toBe(0);
    expect(bestLevelForExportMag(levels, 20, 40).level).toBe(0);
    expect(bestLevelForExportMag(levels, 10, 40).level).toBe(1);
    expect(bestLevelForExportMag(levels, 5, 40).level).toBe(1);
    expect(bestLevelForExportMag(levels, 2.5, 40).level).toBe(2);
    expect(bestLevelForExportMag(levels, 2, 40).level).toBe(2);
    expect(bestLevelForExportMag(levels, 0.625, 40).level).toBe(3);
    expect(bestLevelForExportMag(levels, 0.1, 40).level).toBe(3);
  });

  it("falls back to level 0 when the target cannot be met", () => {
    expect(bestLevelForExportMag(levels, 100, 40).level).toBe(0);
    expect(bestLevelForExportMag(levels, 20, 0).level).toBe(0);
    expect(bestLevelForExportMag(levels, 20, -5).level).toBe(0);
    expect(bestLevelForExportMag(levels, NaN, 40).level).toBe(0);
  });

  it("returns a safe default for empty or irregular pyramids", () => {
    const empty = bestLevelForExportMag([], 20, 40);
    expect(empty.level).toBe(0);
    expect(empty.downsample).toBe(1);
    expect(empty.tiles).toBe(0);

    const irregular = [lv(0, 1), lv(1, 3), lv(2, 10)];
    expect(bestLevelForExportMag(irregular, 5, 30).level).toBe(1);
    expect(bestLevelForExportMag(irregular, 3, 30).level).toBe(2);
    expect(bestLevelForExportMag(irregular, 1, 30).level).toBe(2);

    // Order of the input list must not matter.
    const shuffled = [lv(2, 16), lv(0, 1), lv(1, 4)];
    expect(bestLevelForExportMag(shuffled, 10, 40).level).toBe(1);
    expect(bestLevelForExportMag(shuffled, 100, 40).level).toBe(0);
  });
});
