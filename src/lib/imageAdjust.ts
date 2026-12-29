import { DEFAULT_ADJUSTMENTS, type ImageAdjustments } from "./types";

/** True when the adjustments have no visible effect. */
export function isNeutralAdjustments(adj: ImageAdjustments | undefined | null): boolean {
  if (!adj) return true;
  return (
    Math.abs(adj.brightness - 100) < 1e-6 &&
    Math.abs(adj.contrast - 100) < 1e-6 &&
    Math.abs(adj.gamma - 1) < 1e-6 &&
    Math.abs(adj.saturation - 100) < 1e-6
  );
}

/**
 * 256-entry mapping that mirrors the SVG feComponentTransfer gamma primitive
 * (exponent = 1 / gamma) used for the live screen preview.
 */
export function buildGammaLut(gamma: number): Uint8Array {
  const g = Number.isFinite(gamma) && gamma > 0 ? gamma : 1;
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    const out = 255 * Math.pow(v, 1 / g);
    lut[i] = Math.max(0, Math.min(255, Math.round(out)));
  }
  return lut;
}

const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/**
 * Apply brightness, contrast, saturation and gamma in the same order as the
 * CSS filter (`brightness(...) contrast(...) saturate(...)`) followed by the
 * SVG gamma filter, mutating `data` in place (RGB only, alpha untouched).
 */
export function applyAdjustmentsToImageData(data: Uint8ClampedArray, adj: ImageAdjustments): void {
  if (isNeutralAdjustments(adj)) return;
  const b = adj.brightness / 100;
  const c = adj.contrast / 100;
  const s = adj.saturation / 100;
  const g = Number.isFinite(adj.gamma) && adj.gamma > 0 ? adj.gamma : 1;
  const lut = Math.abs(g - 1) > 1e-6 ? buildGammaLut(g) : null;
  // SVG saturate matrix (Rec. 709 luma coefficients, same as browsers use).
  const sr = (0.2126 + 0.7874 * s) * 255;
  const sg = 0.7152 * (1 - s) * 255;
  const sb = 0.0722 * (1 - s) * 255;
  const gr = 0.2126 * (1 - s) * 255;
  const gg = (0.7152 + 0.2848 * s) * 255;
  const gb = 0.0722 * (1 - s) * 255;
  const br = 0.2126 * (1 - s) * 255;
  const bg = 0.7152 * (1 - s) * 255;
  const bb = (0.0722 + 0.9278 * s) * 255;
  const intercept = (0.5 - 0.5 * c) * 255;

  for (let i = 0; i < data.length; i += 4) {
    let r = data[i];
    let grn = data[i + 1];
    let bl = data[i + 2];

    // brightness
    r *= b;
    grn *= b;
    bl *= b;
    // contrast around mid grey
    r = r * c + intercept;
    grn = grn * c + intercept;
    bl = bl * c + intercept;
    // saturation
    const nr = (r * sr + grn * sg + bl * sb) / 255;
    const ng = (r * gr + grn * gg + bl * gb) / 255;
    const nb = (r * br + grn * bg + bl * bb) / 255;

    let or = clamp255(Math.round(nr));
    let og = clamp255(Math.round(ng));
    let ob = clamp255(Math.round(nb));
    if (lut) {
      or = lut[or];
      og = lut[og];
      ob = lut[ob];
    }
    data[i] = or;
    data[i + 1] = og;
    data[i + 2] = ob;
  }
}

export interface AdjustmentPreset {
  id: string;
  name: string;
  adjustments: ImageAdjustments;
}

export const ADJUSTMENT_PRESETS: AdjustmentPreset[] = [
  { id: "default", name: "默认", adjustments: { ...DEFAULT_ADJUSTMENTS } },
  {
    id: "he",
    name: "H&E 增强",
    adjustments: { brightness: 103, contrast: 118, gamma: 0.92, saturation: 122 },
  },
  { id: "contrast", name: "高对比", adjustments: { brightness: 100, contrast: 135, gamma: 0.95, saturation: 105 } },
  { id: "gray", name: "灰度", adjustments: { brightness: 100, contrast: 110, gamma: 1.0, saturation: 0 } },
];
