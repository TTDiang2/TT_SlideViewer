export type Tool = "pan" | "measure" | "rect" | "arrow" | "freehand" | "text";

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
  type: "measure" | "rect" | "arrow" | "freehand" | "text";
  /** layer-0 pixels; measure/rect/arrow use [start, end] */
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
}
