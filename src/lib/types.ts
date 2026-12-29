export type Tool =
  | "pan"
  | "measure"
  | "rect"
  | "polygon"
  | "ellipse"
  | "polyline"
  | "angle"
  | "count"
  | "arrow"
  | "freehand"
  | "text";

export type AnnotationType =
  | "measure"
  | "rect"
  | "polygon"
  | "ellipse"
  | "polyline"
  | "angle"
  | "count"
  | "arrow"
  | "freehand"
  | "text";

export interface Pt {
  x: number;
  y: number;
}

/** A numbered tick dropped on a measurement, positioned by its fraction. */
export interface MeasureMark {
  t: number;
}

export interface Annotation {
  id: string;
  type: AnnotationType;
  /** layer-0 pixels; measure/rect/ellipse/arrow use [start, end] */
  points: Pt[];
  text?: string;
  color: string;
  slide: string;
  level: number;
  /** text only: font size in screen px */
  size?: number;
  /** measure only: label offset from its default anchor, in screen px */
  labelOff?: [number, number];
  /** measure only: numbered ticks along the segment (t = 0..1) */
  marks?: MeasureMark[];
  /** user-editable short name / title */
  label?: string;
  /** count markers or annotation groups, e.g. "阳性", "阴性", "核分裂" */
  category?: string;
  /** per-annotation visibility toggle */
  hidden?: boolean;
  /** optional stroke width override */
  lineWidth?: number;
}

/** Whole-image display adjustments; 100 / 1.0 are neutral. */
export interface ImageAdjustments {
  brightness: number;
  contrast: number;
  gamma: number;
  saturation: number;
}

export const DEFAULT_ADJUSTMENTS: ImageAdjustments = {
  brightness: 100,
  contrast: 100,
  gamma: 1.0,
  saturation: 100,
};

export interface CountCategory {
  name: string;
  color: string;
}

/** Default high-contrast H&E-friendly count categories. */
export const COUNT_CATEGORIES: CountCategory[] = [
  { name: "阳性", color: "#ef4444" },
  { name: "阴性", color: "#3b82f6" },
  { name: "核分裂", color: "#8b5cf6" },
  { name: "其他", color: "#f59e0b" },
  { name: "细胞核", color: "#10b981" },
];

/** Resolve a count category name to its palette color. */
export function colorForCategory(name: string | undefined): string {
  const key = (name ?? "").trim();
  return COUNT_CATEGORIES.find((c) => c.name === key)?.color ?? "#64748b";
}
