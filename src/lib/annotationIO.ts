/** CSV and GeoJSON import/export for annotations. */
import { annotationBounds, annotationMetrics, countSummary } from "./geometry";
import type { Annotation, AnnotationType, MeasureMark, Pt } from "./types";
import { COUNT_CATEGORIES } from "./types";

const CSV_HEADER = [
  "切片名称",
  "ID",
  "类型",
  "名称",
  "分类",
  "备注",
  "长度(µm)",
  "周长(µm)",
  "面积(µm²)",
  "角度(°)",
  "中心X(px)",
  "中心Y(px)",
  "隐藏",
].join(",");

const TT_TYPES: ReadonlySet<string> = new Set<AnnotationType>([
  "measure",
  "rect",
  "polygon",
  "ellipse",
  "polyline",
  "angle",
  "count",
  "arrow",
  "freehand",
  "text",
]);

const isTtType = (v: unknown): v is AnnotationType => typeof v === "string" && TT_TYPES.has(v);

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function csvRow(cells: string[]): string {
  return cells.map(csvCell).join(",");
}

function num(value: number | undefined, digits = 2): string {
  if (value === undefined || !Number.isFinite(value)) return "";
  return String(Number(value.toFixed(digits)));
}

/** Serialize annotations to a BOM-prefixed, RFC 4180 CSV (Excel friendly). */
export function annotationsToCsv(annotations: Annotation[], slideName: string, mpp: number): string {
  const lines: string[] = [CSV_HEADER];
  for (const a of annotations) {
    const m = annotationMetrics(a, mpp);
    const b = annotationBounds(a);
    lines.push(
      csvRow([
        slideName,
        a.id,
        a.type,
        a.label ?? "",
        a.category ?? "",
        a.text ?? "",
        num(m.lengthUm, 2),
        num(m.perimeterUm, 2),
        num(m.areaUm2, 2),
        num(m.angleDeg, 1),
        num(b.cx, 2),
        num(b.cy, 2),
        a.hidden ? "是" : "否",
      ]),
    );
  }
  const counts = annotations.some((a) => a.type === "count");
  if (counts) {
    lines.push("");
    lines.push("计数汇总");
    lines.push(csvRow(["分类", "数量"]));
    for (const item of countSummary(annotations)) {
      lines.push(csvRow([item.category, String(item.count)]));
    }
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function ringClosed(ring: Pt[]): [number, number][] {
  const coords: [number, number][] = ring.map((p) => [p.x, p.y]);
  if (ring.length) {
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first.x !== last.x || first.y !== last.y) coords.push([first.x, first.y]);
  }
  return coords;
}

function rectRing(p0: Pt, p1: Pt): [number, number][] {
  const x0 = Math.min(p0.x, p1.x);
  const x1 = Math.max(p0.x, p1.x);
  const y0 = Math.min(p0.y, p1.y);
  const y1 = Math.max(p0.y, p1.y);
  return (
    [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
      [x0, y0],
    ] as [number, number][]
  );
}

function ellipseRing(p0: Pt, p1: Pt): [number, number][] {
  const cx = (p0.x + p1.x) / 2;
  const cy = (p0.y + p1.y) / 2;
  const rx = Math.abs(p1.x - p0.x) / 2;
  const ry = Math.abs(p1.y - p0.y) / 2;
  const ring: [number, number][] = [];
  for (let i = 0; i < 32; i++) {
    const t = (i / 32) * Math.PI * 2;
    ring.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]);
  }
  ring.push([ring[0][0], ring[0][1]]);
  return ring;
}

/** Serialize annotations to a lossless, QuPath-friendly GeoJSON FeatureCollection. */
export function annotationsToGeoJson(
  annotations: Annotation[],
  meta: { slideName: string; slideKey: string; mpp: number },
): string {
  const features = annotations.map((a) => {
    const props: Record<string, unknown> = {
      tt_type: a.type,
      tt_points: a.points.map((p) => ({ x: p.x, y: p.y })),
      color: a.color,
      label: a.label,
      text: a.text,
      category: a.category,
      hidden: a.hidden,
      marks: a.marks,
      size: a.size,
      mpp: meta.mpp,
      tt_id: a.id,
      tt_slide: a.slide || meta.slideKey,
      tt_level: a.level,
      tt_labelOff: a.labelOff,
      tt_lineWidth: a.lineWidth,
    };
    const pts = a.points;
    if (a.type === "rect" || a.type === "polygon" || a.type === "ellipse") {
      let ring: [number, number][];
      if (a.type === "rect" && pts.length >= 2) ring = rectRing(pts[0], pts[1]);
      else if (a.type === "ellipse" && pts.length >= 2) ring = ellipseRing(pts[0], pts[1]);
      else ring = ringClosed(pts);
      return {
        type: "Feature" as const,
        id: a.id,
        properties: props,
        geometry: { type: "Polygon" as const, coordinates: [ring] },
      };
    }
    if (a.type === "text" || a.type === "count") {
      const p = pts[0] ?? { x: 0, y: 0 };
      return {
        type: "Feature" as const,
        id: a.id,
        properties: props,
        geometry: { type: "Point" as const, coordinates: [p.x, p.y] },
      };
    }
    return {
      type: "Feature" as const,
      id: a.id,
      properties: props,
      geometry: {
        type: "LineString" as const,
        coordinates: pts.map((p) => [p.x, p.y] as [number, number]),
      },
    };
  });

  return JSON.stringify(
    {
      type: "FeatureCollection",
      name: meta.slideName,
      properties: {
        slideName: meta.slideName,
        slideKey: meta.slideKey,
        mpp: meta.mpp,
        generator: "TT SlideViewer",
      },
      features,
    },
    null,
    2,
  );
}

/* ------------------------------------------------------------ GeoJSON import */

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function parsePoint(v: unknown): Pt | null {
  if (!Array.isArray(v) || v.length < 2) return null;
  if (!isFiniteNumber(v[0]) || !isFiniteNumber(v[1])) return null;
  return { x: v[0], y: v[1] };
}

function parsePointList(v: unknown): Pt[] | null {
  if (!Array.isArray(v)) return null;
  const out: Pt[] = [];
  for (const item of v) {
    if (isRecord(item)) {
      if (!isFiniteNumber(item.x) || !isFiniteNumber(item.y)) return null;
      out.push({ x: item.x, y: item.y });
    } else {
      const p = parsePoint(item);
      if (!p) return null;
      out.push(p);
    }
  }
  return out;
}

function parseCoordList(v: unknown): Pt[] | null {
  if (!Array.isArray(v)) return null;
  const out: Pt[] = [];
  for (const item of v) {
    const p = parsePoint(item);
    if (!p) return null;
    out.push(p);
  }
  return out;
}

function stripClosing(ring: Pt[]): Pt[] {
  if (ring.length > 1) {
    const a = ring[0];
    const b = ring[ring.length - 1];
    if (Math.abs(a.x - b.x) <= 1e-9 && Math.abs(a.y - b.y) <= 1e-9) return ring.slice(0, -1);
  }
  return ring;
}

function colorFromUnknown(v: unknown): string | undefined {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every(isFiniteNumber)) {
    const hex = v
      .slice(0, 3)
      .map((n) => Math.max(0, Math.min(255, Math.round(n as number))).toString(16).padStart(2, "0"))
      .join("");
    return `#${hex}`;
  }
  return undefined;
}

function defaultColor(type: AnnotationType, category?: string): string {
  if (type === "count" && category) {
    const known = COUNT_CATEGORIES.find((c) => c.name === category);
    if (known) return known.color;
  }
  if (type === "text") return "#f59e0b";
  return "#ef4444";
}

function stringProp(props: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const v = props[key];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return undefined;
}

function parseMarks(v: unknown): MeasureMark[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: MeasureMark[] = [];
  for (const item of v) {
    if (isRecord(item) && isFiniteNumber(item.t)) out.push({ t: item.t });
  }
  return out.length === v.length ? out : undefined;
}

function parseTuple2(v: unknown): [number, number] | undefined {
  if (Array.isArray(v) && v.length === 2 && isFiniteNumber(v[0]) && isFiniteNumber(v[1])) {
    return [v[0], v[1]];
  }
  return undefined;
}

let importSeq = 0;

function freshId(used: Set<string>): string {
  let id = "";
  do {
    importSeq++;
    id = `import-${Date.now().toString(36)}-${importSeq}-${Math.random().toString(36).slice(2, 7)}`;
  } while (used.has(id));
  used.add(id);
  return id;
}

function uniqueId(preferred: unknown, used: Set<string>): string {
  if (typeof preferred === "string" && preferred.trim() && !used.has(preferred)) {
    used.add(preferred);
    return preferred;
  }
  return freshId(used);
}

function minPointsFor(type: AnnotationType): number {
  if (type === "count" || type === "text") return 1;
  if (type === "polygon" || type === "angle") return 3;
  return 2;
}

function parseTtAnnotation(
  feature: Record<string, unknown>,
  props: Record<string, unknown>,
  slideKey: string,
  used: Set<string>,
  warnings: string[],
  index: number,
): Annotation | null {
  const ttType = props.tt_type;
  if (!isTtType(ttType)) return null;
  const points = parsePointList(props.tt_points);
  const minPts = minPointsFor(ttType);
  if (!points || points.length < minPts) {
    warnings.push(`Feature ${index + 1}: invalid or missing tt_points for "${ttType}"; skipped.`);
    return null;
  }
  const type = ttType;
  const category = typeof props.category === "string" ? props.category : undefined;
  const a: Annotation = {
    id: uniqueId(props.tt_id ?? props.id ?? feature.id, used),
    type,
    points,
    color: colorFromUnknown(props.color) ?? defaultColor(type, category),
    slide: slideKey || stringProp(props, "tt_slide", "slide") || "",
    level: isFiniteNumber(props.tt_level)
      ? props.tt_level
      : isFiniteNumber(props.level)
        ? props.level
        : 0,
  };
  if (typeof props.text === "string") a.text = props.text;
  if (typeof props.label === "string") a.label = props.label;
  if (category !== undefined) a.category = category;
  if (typeof props.hidden === "boolean") a.hidden = props.hidden;
  if (isFiniteNumber(props.size)) a.size = props.size;
  const marks = parseMarks(props.marks);
  if (marks) a.marks = marks;
  const labelOff = parseTuple2(props.tt_labelOff ?? props.labelOff);
  if (labelOff) a.labelOff = labelOff;
  const lineWidth = props.tt_lineWidth ?? props.lineWidth;
  if (isFiniteNumber(lineWidth)) a.lineWidth = lineWidth;
  return a;
}

interface GeomShape {
  kind: "line" | "polygon" | "point";
  points: Pt[];
}

function collectGeometry(
  geom: unknown,
  shapes: GeomShape[],
  warnings: string[],
  index: number,
): void {
  if (!isRecord(geom)) return;
  const type = geom.type;
  const coords = geom.coordinates;
  if (type === "GeometryCollection") {
    if (Array.isArray(geom.geometries)) {
      for (const g of geom.geometries) collectGeometry(g, shapes, warnings, index);
    }
    return;
  }
  if (type === "Point") {
    const p = parsePoint(coords);
    if (p) shapes.push({ kind: "point", points: [p] });
    else warnings.push(`Feature ${index + 1}: invalid Point coordinates; skipped.`);
    return;
  }
  if (type === "MultiPoint") {
    const pts = parseCoordList(coords);
    if (pts) for (const p of pts) shapes.push({ kind: "point", points: [p] });
    else warnings.push(`Feature ${index + 1}: invalid MultiPoint coordinates; skipped.`);
    return;
  }
  if (type === "LineString") {
    const pts = parseCoordList(coords);
    if (pts && pts.length >= 2) shapes.push({ kind: "line", points: pts });
    else warnings.push(`Feature ${index + 1}: invalid LineString coordinates; skipped.`);
    return;
  }
  if (type === "MultiLineString") {
    if (!Array.isArray(coords)) {
      warnings.push(`Feature ${index + 1}: invalid MultiLineString coordinates; skipped.`);
      return;
    }
    let any = false;
    coords.forEach((part, partIndex) => {
      const pts = parseCoordList(part);
      if (pts && pts.length >= 2) {
        shapes.push({ kind: "line", points: pts });
        any = true;
      } else {
        warnings.push(`Feature ${index + 1}: invalid LineString part ${partIndex + 1}; skipped.`);
      }
    });
    if (!any && coords.length === 0) {
      warnings.push(`Feature ${index + 1}: empty MultiLineString; skipped.`);
    }
    return;
  }
  if (type === "Polygon") {
    if (!Array.isArray(coords) || coords.length === 0) {
      warnings.push(`Feature ${index + 1}: invalid Polygon coordinates; skipped.`);
      return;
    }
    const ring = parseCoordList(coords[0]);
    const pts = ring ? stripClosing(ring) : null;
    if (pts && pts.length >= 3) {
      shapes.push({ kind: "polygon", points: pts });
      if (coords.length > 1) {
        warnings.push(`Feature ${index + 1}: polygon interior rings are not supported; ignored.`);
      }
    } else {
      warnings.push(`Feature ${index + 1}: invalid Polygon ring; skipped.`);
    }
    return;
  }
  if (type === "MultiPolygon") {
    if (!Array.isArray(coords) || coords.length === 0) {
      warnings.push(`Feature ${index + 1}: invalid MultiPolygon coordinates; skipped.`);
      return;
    }
    coords.forEach((poly, polyIndex) => {
      if (!Array.isArray(poly) || poly.length === 0) {
        warnings.push(`Feature ${index + 1}: invalid Polygon part ${polyIndex + 1}; skipped.`);
        return;
      }
      const ring = parseCoordList(poly[0]);
      const pts = ring ? stripClosing(ring) : null;
      if (pts && pts.length >= 3) {
        shapes.push({ kind: "polygon", points: pts });
        if (poly.length > 1) {
          warnings.push(`Feature ${index + 1}: polygon interior rings are not supported; ignored.`);
        }
      } else {
        warnings.push(`Feature ${index + 1}: invalid Polygon part ${polyIndex + 1}; skipped.`);
      }
    });
    return;
  }
  warnings.push(`Feature ${index + 1}: unsupported geometry type; skipped.`);
}

function parseGenericFeature(
  feature: Record<string, unknown>,
  props: Record<string, unknown>,
  slideKey: string,
  used: Set<string>,
  warnings: string[],
  index: number,
): Annotation[] {
  const shapes: GeomShape[] = [];
  const geom = feature.type === "Feature" ? feature.geometry : feature;
  collectGeometry(geom, shapes, warnings, index);
  if (!shapes.length) {
    if (!isRecord(geom)) warnings.push(`Feature ${index + 1}: missing geometry; skipped.`);
    return [];
  }
  const classification = isRecord(props.classification) ? props.classification : undefined;
  const category =
    stringProp(props, "category") ??
    (classification ? stringProp(classification, "name") : undefined);
  const color =
    colorFromUnknown(props.color) ??
    (classification ? colorFromUnknown(classification.color) : undefined);
  const label = stringProp(props, "label", "name");
  const text = typeof props.text === "string" ? props.text : undefined;
  const hidden = typeof props.hidden === "boolean" ? props.hidden : undefined;
  const out: Annotation[] = [];
  for (const shape of shapes) {
    let type: AnnotationType;
    if (shape.kind === "polygon") type = "polygon";
    else if (shape.kind === "line") type = "polyline";
    else type = text ? "text" : "count";
    const a: Annotation = {
      id: uniqueId(props.tt_id ?? props.id ?? feature.id, used),
      type,
      points: shape.points,
      color: color ?? defaultColor(type, category),
      slide: slideKey || stringProp(props, "slide", "tt_slide") || "",
      level: isFiniteNumber(props.level) ? props.level : 0,
    };
    if (text !== undefined) a.text = text;
    if (label !== undefined) a.label = label;
    if (category !== undefined) a.category = category;
    if (hidden !== undefined) a.hidden = hidden;
    out.push(a);
  }
  return out;
}

function parseFeature(
  feature: unknown,
  slideKey: string,
  used: Set<string>,
  warnings: string[],
  index: number,
): Annotation[] {
  if (!isRecord(feature)) {
    warnings.push(`Feature ${index + 1}: not an object; skipped.`);
    return [];
  }
  const props = isRecord(feature.properties) ? feature.properties : {};
  if (isTtType(props.tt_type)) {
    const a = parseTtAnnotation(feature, props, slideKey, used, warnings, index);
    return a ? [a] : [];
  }
  return parseGenericFeature(feature, props, slideKey, used, warnings, index);
}

/** Parse TT or generic GeoJSON into annotations, collecting non-fatal warnings. */
export function geoJsonToAnnotations(
  jsonText: string,
  slideKey: string,
): { annotations: Annotation[]; warnings: string[] } {
  const warnings: string[] = [];
  const annotations: Annotation[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText.replace(/^\uFEFF/, ""));
  } catch (err) {
    warnings.push(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
    return { annotations, warnings };
  }
  let features: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    features = parsed;
  } else if (isRecord(parsed)) {
    if (parsed.type === "FeatureCollection") {
      if (Array.isArray(parsed.features)) features = parsed.features;
      else warnings.push('FeatureCollection has no "features" array.');
    } else if (parsed.type === "Feature" || typeof parsed.type === "string") {
      features = [parsed];
    }
  }
  if (!features) {
    if (!warnings.length) warnings.push("GeoJSON root is not a FeatureCollection, Feature, or Feature array.");
    return { annotations, warnings };
  }
  const used = new Set<string>();
  features.forEach((feature, index) => {
    annotations.push(...parseFeature(feature, slideKey, used, warnings, index));
  });
  return { annotations, warnings };
}
