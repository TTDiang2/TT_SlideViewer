import { invoke } from "@tauri-apps/api/core";

export interface SlideMeta {
  id: string;
  key: string;
  name: string;
  case_no: string;
  site: string;
  tooth: string;
  vendor: string;
  objective_power: number;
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
  downsample: number;
}

export interface SlideInfo {
  id: string;
  name: string;
  case_no: string;
  site: string;
  tooth: string;
  key: string;
  vendor: string;
  mpp: number;
  mpp_y: number;
  objective_power: number;
  width: number;
  height: number;
  bbox: [number, number, number, number];
  levels: LevelInfo[];
  size_mb: number;
  tile_w: number;
  tile_h: number;
  grid_w: number;
  grid_h: number;
  associated_images: string[];
  properties: Record<string, string>;
}

export interface TileBytes {
  x: number;
  y: number;
  data: Uint8Array;
}

/** A file under the data root that looks like a slide but could not be opened. */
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

export const openSlideFile = (path: string) => invoke<SlideMeta>("open_slide_file", { path });

export const warmSlides = (ids: string[]) => invoke<void>("warm_slides", { ids });

export const slideInfo = (id: string) => invoke<SlideInfo>("slide_info", { id });

export const defaultRoot = () => invoke<string | null>("default_root");

/** PNG/JPEG bytes arrive as base64 — a JSON number array would stall the IPC. */
export const saveExport = (path: string, bytesB64: string) =>
  invoke<string>("save_export", { path, bytesB64 });

/** CSV/GeoJSON/JSON text export. */
export const saveTextExport = (path: string, content: string) =>
  invoke<string>("save_text_export", { path, content });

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
  /** system | zh | en */
  lang?: string;
}

export const loadSettings = () => invoke<Recovered & { settings: Partial<Settings> }>("load_settings");

export const saveSettings = (settings: Settings) => invoke<void>("save_settings", { settings });

/* ---------------------------------------------------- last viewed position */

/** `views.json`: slide key -> last viewed position. A cache; losing it is harmless. */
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

/** Decode `[u32 width][u32 height][RGBA...]`; returns null for an empty frame. */
function decodeRgba(buf: ArrayBuffer) {
  if (buf.byteLength < 8) return null;
  const dv = new DataView(buf);
  const w = dv.getUint32(0, true);
  const h = dv.getUint32(4, true);
  if (!w || !h || buf.byteLength < 8 + w * h * 4) return null;
  const px = new Uint8ClampedArray(buf, 8, w * h * 4);
  return { w, h, px };
}

/** [u32 width][u32 height][RGBA...] */
export async function slideThumb(id: string, kind: "minimap" | "preview" | "list") {
  return decodeRgba(await invoke<ArrayBuffer>("slide_thumb", { id, kind }));
}

/** [u32 width][u32 height][RGBA...] */
export async function slideAssociatedImage(id: string, name: string) {
  return decodeRgba(await invoke<ArrayBuffer>("slide_associated_image", { id, name }));
}

/** [u32 width][u32 height][RGBA...] at a level-region. */
export async function readRegion(
  id: string,
  level: number,
  x0: number,
  y0: number,
  width: number,
  height: number,
) {
  return decodeRgba(await invoke<ArrayBuffer>("read_region", { id, level, x0, y0, width, height }));
}

/* ------------------------------------------------------- cell detection */

export interface CellDetectParams {
  /** "he" = H&E nuclei; "hdab" = IHC H-DAB (positive / negative) */
  stain: "he" | "hdab";
  /** ROI outline in layer-0 pixels */
  polygon: [number, number][];
  /** 0..1 */
  sensitivity: number;
  min_diameter_um: number;
  max_diameter_um: number;
  /** 0..1 */
  split_strength: number;
  /** IHC only, 0..1 */
  dab_threshold?: number;
}

export interface DetectedCell {
  x: number;
  y: number;
  radius: number;
  /** 细胞核 (H&E) | 阳性 | 阴性 */
  category: string;
  score: number;
}

export interface CellDetectResult {
  cells: DetectedCell[];
  total: number;
  positive: number;
  negative: number;
  positive_rate: number;
  area_um2: number;
  density_per_mm2: number;
  level_used: number;
  elapsed_ms: number;
}

export const detectCells = (id: string, params: CellDetectParams) =>
  invoke<CellDetectResult>("detect_cells", { id, params });
