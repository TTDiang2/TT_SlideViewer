import { invoke } from "@tauri-apps/api/core";

export interface SlideMeta {
  id: string;
  name: string;
  case_no: string;
  site: string;
  tooth: string;
  levels: number;
  tiles: number;
  mpp: number;
  width: number;
  height: number;
  size_mb: number;
}

export interface LevelInfo {
  level: number;
  tiles: number;
  width: number;
  height: number;
  mpp: number;
}

export interface SlideInfo {
  id: string;
  name: string;
  case_no: string;
  site: string;
  tooth: string;
  mpp: number;
  width: number;
  height: number;
  bbox: [number, number, number, number];
  levels: LevelInfo[];
  size_mb: number;
  /**
   * Tile size and index grid of this scan, read from Slidedat.ini. Absent when
   * the backend does not report them; callers fall back to the defaults.
   */
  tile_w?: number;
  tile_h?: number;
  grid_w?: number;
  grid_h?: number;
}

export interface TileBytes {
  x: number;
  y: number;
  data: Uint8Array;
}

/** A folder under the data root that looks like a slide but could not be opened. */
export interface SkippedSlide {
  name: string;
  reason: string;
}

export interface ListSlidesResult {
  slides: SlideMeta[];
  skipped: SkippedSlide[];
}

/**
 * A stored file was unreadable. It has been moved aside to `recovered_from`
 * (never overwritten) and the app started from defaults.
 */
export interface Recovered {
  recovered_from: string | null;
}

export const listSlides = (root: string) => invoke<ListSlidesResult>("list_slides", { root });

export const warmSlides = (ids: string[]) => invoke<void>("warm_slides", { ids });

export const slideInfo = (id: string) => invoke<SlideInfo>("slide_info", { id });

export const defaultRoot = () => invoke<string | null>("default_root");

/** PNG bytes arrive as base64 — a JSON number array would stall the IPC. */
export const saveExport = (path: string, bytesB64: string) =>
  invoke<string>("save_export", { path, bytesB64 });

/* ------------------------------------------------------------- user data */

export const loadAnnotations = () => invoke<Recovered & { json: string }>("load_annotations");

export const saveAnnotations = (json: string) => invoke<void>("save_annotations", { json });

export interface Settings {
  root: string;
  cache_mb: number;
  default_zoom: string;
  /** light / dark / system (empty = system) */
  theme: string;
  /** standard | high | ultra - how early the finest pyramid level is used */
  quality: string;
  /** show the bottom status bar */
  show_status: boolean;
  /** show tile-cache hit rate and size in the status bar */
  show_cache: boolean;
}

export const loadSettings = () => invoke<Recovered & { settings: Partial<Settings> }>("load_settings");

export const saveSettings = (settings: Settings) => invoke<void>("save_settings", { settings });

/* ---------------------------------------------------------------- seams */

/** Keyed in layer-0 tiles; every pyramid level derives its share from this. */
export interface SeamTableDto {
  rows0: Record<string, number>;
  cols0: Record<string, number>;
  /** keys the user added by hand */
  manual_rows0?: number[];
  manual_cols0?: number[];
  tested: number;
  hits: number;
  u_row: number;
  u_col: number;
  level: number;
  /** camera tiles per photo (CameraImageDivisionsPerSide); 0 = unknown */
  divisions?: number;
  /**
   * The user cleared the correction for this slide: an explicit "do not
   * correct", which also stops the automatic analysis from running again.
   */
  cleared?: boolean;
  /** table layout version; 3 = every photo edge has a value */
  v?: number;
}

export interface SeamProbeDto {
  axis: "row" | "col";
  index0: number;
  level: number;
  u: number;
  corr: number;
  votes: number;
  tested: number;
  ratio_before: number;
  ratio_after: number;
  verdict: "ok" | "weak" | "bad" | "none" | string;
}

export interface SeamConfigDto {
  mode: string;
  /** slide id -> table */
  tables: Record<string, SeamTableDto>;
  /** config layout version; < 2 predates automatic seam correction */
  cfg_v?: number;
}

export const seamConfig = () => invoke<Recovered & { config: SeamConfigDto }>("seam_config");

export const saveSeamConfig = (config: SeamConfigDto) => invoke<void>("seam_save_config", { config });

/** Measure a single seam the user pointed at. */
export const seamMeasure = (id: string, level: number, axis: "row" | "col", index: number, fallback: number) =>
  invoke<SeamProbeDto>("seam_measure", { id, level, axis, index, fallback });

/** Measure one level; blocks a few seconds on the Rust side. */
export const seamDetect = (id: string, level: number) =>
  invoke<SeamTableDto>("seam_detect", { id, level });

/* ---------------------------------------------------- last viewed position */

/** `views.json`: slide id -> last viewed position. A cache; losing it is harmless. */
export const loadViews = () => invoke<Recovered & { json: string }>("load_views");

export const saveViews = (json: string) => invoke<void>("save_views", { json });

/* ------------------------------------------------------------------ tiles */

/** Raw batch frame: [u32 count] then [u32 x][u32 y][u32 len][bytes]... */
export async function getTiles(
  id: string,
  level: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): Promise<TileBytes[]> {
  const buf = await invoke<ArrayBuffer>("get_tiles", { id, level, x0, y0, x1, y1 });
  const dv = new DataView(buf);
  const count = dv.getUint32(0, true);
  const out: TileBytes[] = [];
  let o = 4;
  for (let i = 0; i < count; i++) {
    const x = dv.getUint32(o, true);
    const y = dv.getUint32(o + 4, true);
    const len = dv.getUint32(o + 8, true);
    const data = new Uint8Array(buf, o + 12, len);
    out.push({ x, y, data });
    o += 12 + len;
  }
  return out;
}

/** [u32 width][u32 height][RGBA...] */
export async function slideThumb(id: string, kind: "minimap" | "preview" | "list") {
  const buf = await invoke<ArrayBuffer>("slide_thumb", { id, kind });
  if (buf.byteLength < 8) return null;
  const dv = new DataView(buf);
  const w = dv.getUint32(0, true);
  const h = dv.getUint32(4, true);
  const px = new Uint8ClampedArray(buf, 8);
  return { w, h, px };
}
