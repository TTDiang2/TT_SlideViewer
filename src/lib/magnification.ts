/** Objective magnification helpers. */
import type { LevelInfo } from "./ipc";

export const MAG_PRESETS = [1, 2, 4, 10, 20, 40] as const;

/** Effective magnification at a scale (screen px / layer-0 px). */
export function scaleToMagnification(scale: number, objectivePower: number): number {
  if (!(objectivePower > 0) || !Number.isFinite(objectivePower)) return 0;
  if (!Number.isFinite(scale)) return 0;
  return scale * objectivePower;
}

/** Scale needed to display at a given magnification. */
export function magnificationToScale(mag: number, objectivePower: number): number {
  if (!(objectivePower > 0) || !Number.isFinite(objectivePower)) return 1;
  if (!Number.isFinite(mag)) return 1;
  return mag / objectivePower;
}

/** Standard objective presets relevant for a slide; empty if uncalibrated. */
export function availableMagPresets(objectivePower: number): number[] {
  if (!(objectivePower > 0) || !Number.isFinite(objectivePower)) return [];
  const maxMag = Math.max(40, objectivePower * 2);
  return MAG_PRESETS.filter((m) => m <= maxMag);
}

/** Format a scale as a magnification label, e.g. `20×`, `10.5×`, `1.25×`. */
export function formatMagnification(scale: number, objectivePower: number): string {
  const mag = scaleToMagnification(scale, objectivePower);
  return `${Number(mag.toFixed(2))}×`;
}

function emptyLevel(): LevelInfo {
  return { level: 0, tiles: 0, width: 0, height: 0, mpp: 0, downsample: 1 };
}

/**
 * Pick the least-detailed pyramid level whose effective magnification
 * (`objectivePower / downsample`) is still at least `targetMag`. Falls back
 * to the finest available level (level 0) when the target cannot be met.
 */
export function bestLevelForExportMag(
  levels: LevelInfo[],
  targetMag: number,
  objectivePower: number,
): LevelInfo {
  if (!levels.length) return emptyLevel();
  if (!(objectivePower > 0) || !Number.isFinite(objectivePower) || !Number.isFinite(targetMag)) {
    return levels.find((l) => l.level === 0) ?? levels[0];
  }
  let finest = levels[0];
  let finestMag = -Infinity;
  let best: LevelInfo | undefined;
  let bestMag = Infinity;
  for (const l of levels) {
    const ds = l.downsample > 0 && Number.isFinite(l.downsample) ? l.downsample : 2 ** l.level;
    const effMag = ds > 0 ? objectivePower / ds : 0;
    if (effMag > finestMag) {
      finestMag = effMag;
      finest = l;
    }
    if (effMag >= targetMag - 1e-9) {
      if (effMag < bestMag - 1e-9 || (Math.abs(effMag - bestMag) <= 1e-9 && best && l.level < best.level)) {
        bestMag = effMag;
        best = l;
      }
    }
  }
  return best ?? finest;
}
