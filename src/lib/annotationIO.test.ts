import { describe, expect, it } from "vitest";
import { annotationsToCsv, annotationsToGeoJson, geoJsonToAnnotations } from "./annotationIO";
import type { Annotation, Pt } from "./types";

const baseAnn = (
  type: Annotation["type"],
  points: Pt[],
  extra: Partial<Annotation> = {},
): Annotation => ({
  id: "a1",
  type,
  points,
  color: "#ef4444",
  slide: "s1",
  level: 0,
  ...extra,
});

/** Minimal RFC 4180 parser for asserting exported CSV content. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      cell += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      i++;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
      i++;
    } else if (ch === "\r" && text[i + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 2;
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i++;
    } else {
      cell += ch;
      i++;
    }
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const HEADER =
  "切片名称,ID,类型,名称,分类,备注,长度(µm),周长(µm),面积(µm²),角度(°),中心X(px),中心Y(px),隐藏";

describe("annotationsToCsv", () => {
  it("starts with a UTF-8 BOM and the exact Chinese header", () => {
    const csv = annotationsToCsv([], "切片A", 0.5);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1).split("\r\n")[0]).toBe(HEADER);
    const rows = parseCsv(csv.slice(1));
    expect(rows[0]).toEqual(HEADER.split(","));
    expect(rows.length).toBe(1);
  });

  it("writes metrics, bounds and RFC 4180 escaping", () => {
    const a = baseAnn(
      "measure",
      [
        { x: 0, y: 0 },
        { x: 30, y: 40 },
      ],
      {
        id: "m1",
        label: '名称,含"引号"',
        category: "阳性",
        text: "第一行\n第二行",
        hidden: true,
      },
    );
    const csv = annotationsToCsv([a], "切片,1", 0.5);
    const rows = parseCsv(csv.slice(1));
    expect(rows[1]).toEqual([
      "切片,1",
      "m1",
      "measure",
      '名称,含"引号"',
      "阳性",
      "第一行\n第二行",
      "25",
      "",
      "",
      "",
      "15",
      "20",
      "是",
    ]);
    // quoted cells are present in the raw text
    expect(csv).toContain('"切片,1"');
    expect(csv).toContain('"名称,含""引号"""');
    expect(csv).toContain('"第一行\n第二行"');
  });

  it("leaves unit columns blank when uncalibrated and reports other metrics", () => {
    const annotations: Annotation[] = [
      baseAnn(
        "rect",
        [
          { x: 0, y: 0 },
          { x: 100, y: 50 },
        ],
        { id: "r1" },
      ),
      baseAnn(
        "polygon",
        [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 10, y: 10 },
          { x: 0, y: 10 },
        ],
        { id: "p1" },
      ),
      baseAnn(
        "angle",
        [
          { x: 10, y: 0 },
          { x: 0, y: 0 },
          { x: 0, y: 10 },
        ],
        { id: "g1" },
      ),
      baseAnn("count", [{ x: 4, y: 6 }], { id: "c1", category: "阳性" }),
      baseAnn("text", [{ x: 8, y: 9 }], { id: "t1", text: "备注" }),
    ];
    const rows = parseCsv(annotationsToCsv(annotations, "S", 0).slice(1));
    const body = rows.slice(1, 6);
    // field indices: 6 length, 7 perimeter, 8 area, 9 angle, 10 cx, 11 cy
    expect(body[0].slice(6, 9)).toEqual(["", "", ""]);
    expect(body[1].slice(6, 9)).toEqual(["", "", ""]);
    expect(body[2][9]).toBe("90");
    expect(body[3].slice(6, 10)).toEqual(["", "", "", ""]);
    expect(body[3].slice(10, 12)).toEqual(["4", "6"]);
    expect(body[3][12]).toBe("否");
    expect(body[4][5]).toBe("备注");

    const calibrated = parseCsv(annotationsToCsv(annotations, "S", 0.5).slice(1));
    const rectRow = calibrated[1];
    expect(rectRow[7]).toBe("150"); // perimeter µm
    expect(rectRow[8]).toBe("1250"); // area µm²
    expect(calibrated[2][7]).toBe("20"); // 10x10 square perimeter = 40px * 0.5
    expect(calibrated[2][8]).toBe("25");
  });

  it("appends a count summary section only when counts exist", () => {
    const annotations: Annotation[] = [
      baseAnn("count", [{ x: 0, y: 0 }], { id: "c1", category: "阳性" }),
      baseAnn("count", [{ x: 1, y: 0 }], { id: "c2", category: "阳性" }),
      baseAnn("count", [{ x: 2, y: 0 }], { id: "c3", category: "阴性" }),
      baseAnn("count", [{ x: 3, y: 0 }], { id: "c4" }),
      baseAnn("rect", [{ x: 0, y: 0 }, { x: 2, y: 2 }], { id: "r1" }),
    ];
    const csv = annotationsToCsv(annotations, "S", 0.5);
    const rawLines = csv.slice(1).split("\r\n");
    const summaryIdx = rawLines.indexOf("计数汇总");
    expect(summaryIdx).toBeGreaterThan(0);
    expect(rawLines[summaryIdx - 1]).toBe("");
    expect(rawLines[summaryIdx + 1]).toBe("分类,数量");
    expect(rawLines.slice(summaryIdx + 2, summaryIdx + 5)).toEqual(["阳性,2", "阴性,1", "默认,1"]);
    expect(rawLines[summaryIdx + 5]).toBe("");

    const noCounts = annotationsToCsv(
      [baseAnn("measure", [{ x: 0, y: 0 }, { x: 3, y: 4 }])],
      "S",
      0.5,
    );
    expect(noCounts).not.toContain("计数汇总");
  });
});

const ALL_ANNOTATIONS: Annotation[] = [
  baseAnn(
    "measure",
    [
      { x: 10, y: 20 },
      { x: 110, y: 220 },
    ],
    {
      id: "measure-1",
      label: "长度",
      text: "沿基底膜",
      category: "测量",
      hidden: true,
      size: 14,
      labelOff: [5, -8],
      marks: [{ t: 0.25 }, { t: 0.75 }],
      lineWidth: 3,
      level: 2,
    },
  ),
  baseAnn(
    "arrow",
    [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
    ],
    { id: "arrow-1" },
  ),
  baseAnn(
    "rect",
    [
      { x: 20, y: 30 },
      { x: 120, y: 80 },
    ],
    { id: "rect-1", label: "ROI", color: "#10b981" },
  ),
  baseAnn(
    "polygon",
    [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 60 },
      { x: 0, y: 60 },
    ],
    { id: "poly-1", category: "肿瘤" },
  ),
  baseAnn(
    "ellipse",
    [
      { x: 40, y: 50 },
      { x: 140, y: 150 },
    ],
    { id: "ellipse-1", label: "核" },
  ),
  baseAnn(
    "polyline",
    [
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 20, y: 5 },
    ],
    { id: "line-1" },
  ),
  baseAnn(
    "angle",
    [
      { x: 10, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 10 },
    ],
    { id: "angle-1" },
  ),
  baseAnn("count", [{ x: 33, y: 44 }], { id: "count-1", category: "核分裂", label: "核分裂1" }),
  baseAnn("freehand", [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 8 }], { id: "free-1" }),
  baseAnn("text", [{ x: 7, y: 8 }], { id: "text-1", text: "癌巢", size: 18 }),
];

const GEO_META = { slideName: "切片S1", slideKey: "s1", mpp: 0.5 };

describe("annotationsToGeoJson", () => {
  it("exports a FeatureCollection with the expected geometry types", () => {
    const parsed = JSON.parse(annotationsToGeoJson(ALL_ANNOTATIONS, GEO_META));
    expect(parsed.type).toBe("FeatureCollection");
    expect(parsed.name).toBe("切片S1");
    expect(parsed.properties).toMatchObject({ slideName: "切片S1", slideKey: "s1", mpp: 0.5 });
    expect(parsed.features).toHaveLength(ALL_ANNOTATIONS.length);

    const geomType = (id: string) =>
      parsed.features.find((f: { id: string }) => f.id === id).geometry.type;
    expect(geomType("measure-1")).toBe("LineString");
    expect(geomType("arrow-1")).toBe("LineString");
    expect(geomType("line-1")).toBe("LineString");
    expect(geomType("free-1")).toBe("LineString");
    expect(geomType("angle-1")).toBe("LineString");
    expect(geomType("rect-1")).toBe("Polygon");
    expect(geomType("poly-1")).toBe("Polygon");
    expect(geomType("ellipse-1")).toBe("Polygon");
    expect(geomType("count-1")).toBe("Point");
    expect(geomType("text-1")).toBe("Point");
  });

  it("stores round-trip properties and samples ellipses into 32-segment rings", () => {
    const parsed = JSON.parse(annotationsToGeoJson(ALL_ANNOTATIONS, GEO_META));
    const measure = parsed.features.find((f: { id: string }) => f.id === "measure-1");
    expect(measure.properties.mpp).toBe(0.5);
    expect(measure.properties.tt_type).toBe("measure");
    expect(measure.properties.tt_points).toEqual([
      { x: 10, y: 20 },
      { x: 110, y: 220 },
    ]);
    expect(measure.properties.color).toBe("#ef4444");
    expect(measure.properties.label).toBe("长度");
    expect(measure.properties.text).toBe("沿基底膜");
    expect(measure.properties.category).toBe("测量");
    expect(measure.properties.hidden).toBe(true);
    expect(measure.properties.marks).toEqual([{ t: 0.25 }, { t: 0.75 }]);
    expect(measure.properties.size).toBe(14);
    expect(measure.geometry.coordinates).toEqual([
      [10, 20],
      [110, 220],
    ]);

    const ellipse = parsed.features.find((f: { id: string }) => f.id === "ellipse-1");
    expect(ellipse.geometry.type).toBe("Polygon");
    const ring = ellipse.geometry.coordinates[0] as [number, number][];
    expect(ring).toHaveLength(33);
    expect(ring[0]).toEqual(ring[32]);
    expect(ellipse.properties.tt_type).toBe("ellipse");
    expect(ellipse.properties.tt_points).toEqual([
      { x: 40, y: 50 },
      { x: 140, y: 150 },
    ]);
    for (const [x, y] of ring) {
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
      expect(Math.abs((x - 90) / 50) ** 2 + Math.abs((y - 100) / 50) ** 2).toBeLessThanOrEqual(1.000001);
    }

    const rect = parsed.features.find((f: { id: string }) => f.id === "rect-1");
    expect(rect.geometry.coordinates[0]).toHaveLength(5);
    expect(rect.geometry.coordinates[0][0]).toEqual(rect.geometry.coordinates[0][4]);

    const point = parsed.features.find((f: { id: string }) => f.id === "count-1");
    expect(point.geometry.coordinates).toEqual([33, 44]);
  });

  it("round-trips every annotation type losslessly", () => {
    const json = annotationsToGeoJson(ALL_ANNOTATIONS, GEO_META);
    const { annotations, warnings } = geoJsonToAnnotations(json, "s1");
    expect(warnings).toEqual([]);
    expect(annotations).toEqual(ALL_ANNOTATIONS);
  });
});

const polygonFeature = (id: string | undefined, ring: [number, number][], props: Record<string, unknown> = {}) => ({
  type: "Feature",
  ...(id ? { id } : {}),
  properties: props,
  geometry: { type: "Polygon", coordinates: [ring] },
});

describe("geoJsonToAnnotations", () => {
  it("imports generic QuPath-style Polygon/LineString/Point features", () => {
    const fc = {
      type: "FeatureCollection",
      features: [
        polygonFeature(
          "p1",
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
            [0, 0],
          ],
          { name: "肿瘤区域", classification: { name: "Tumor", color: [255, 0, 0] } },
        ),
        polygonFeature(undefined, [
          [20, 20],
          [30, 20],
          [25, 30],
        ]),
        {
          type: "Feature",
          properties: {},
          geometry: {
            type: "LineString",
            coordinates: [
              [0, 0],
              [5, 5],
              [10, 0],
            ],
          },
        },
        {
          type: "Feature",
          properties: { name: "细胞", classification: { name: "阳性" } },
          geometry: { type: "Point", coordinates: [3, 4] },
        },
        {
          type: "Feature",
          properties: { text: "标注" },
          geometry: { type: "Point", coordinates: [7, 8] },
        },
      ],
    };
    const { annotations, warnings } = geoJsonToAnnotations(JSON.stringify(fc), "s2");
    expect(warnings).toEqual([]);
    expect(annotations).toHaveLength(5);

    const tumor = annotations[0];
    expect(tumor.id).toBe("p1");
    expect(tumor.type).toBe("polygon");
    expect(tumor.points).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ]);
    expect(tumor.label).toBe("肿瘤区域");
    expect(tumor.category).toBe("Tumor");
    expect(tumor.color).toBe("#ff0000");
    expect(tumor.slide).toBe("s2");
    expect(tumor.level).toBe(0);

    // closing point removed, fresh id generated
    expect(annotations[1].type).toBe("polygon");
    expect(annotations[1].points).toHaveLength(3);
    expect(annotations[1].id).toBeTruthy();

    expect(annotations[2].type).toBe("polyline");
    expect(annotations[2].points).toEqual([
      { x: 0, y: 0 },
      { x: 5, y: 5 },
      { x: 10, y: 0 },
    ]);
    expect(annotations[2].id).toBeTruthy();

    expect(annotations[3].type).toBe("count");
    expect(annotations[3].category).toBe("阳性");
    expect(annotations[3].color).toBe("#ef4444");
    expect(annotations[3].label).toBe("细胞");

    expect(annotations[4].type).toBe("text");
    expect(annotations[4].text).toBe("标注");

    const ids = annotations.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("handles MultiPolygon, MultiPoint, GeometryCollection and raw Feature roots", () => {
    const multiPoly = {
      type: "Feature",
      properties: {},
      geometry: {
        type: "MultiPolygon",
        coordinates: [
          [[[0, 0], [4, 0], [4, 4], [0, 0]]],
          [[[10, 10], [14, 10], [14, 14], [10, 10]]],
        ],
      },
    };
    const fromMulti = geoJsonToAnnotations(JSON.stringify(multiPoly), "s");
    expect(fromMulti.warnings).toEqual([]);
    expect(fromMulti.annotations).toHaveLength(2);
    expect(fromMulti.annotations[0].type).toBe("polygon");
    expect(fromMulti.annotations[0].points).toHaveLength(3);
    expect(fromMulti.annotations[1].points[0]).toEqual({ x: 10, y: 10 });

    const multiPoint = {
      type: "Feature",
      properties: {},
      geometry: {
        type: "MultiPoint",
        coordinates: [
          [1, 2],
          [3, 4],
        ],
      },
    };
    const points = geoJsonToAnnotations(JSON.stringify(multiPoint), "s");
    expect(points.annotations).toHaveLength(2);
    expect(points.annotations.every((a) => a.type === "count")).toBe(true);

    const collection = {
      type: "Feature",
      properties: {},
      geometry: {
        type: "GeometryCollection",
        geometries: [
          { type: "Point", coordinates: [1, 1] },
          { type: "LineString", coordinates: [[0, 0], [2, 2]] },
        ],
      },
    };
    const coll = geoJsonToAnnotations(JSON.stringify(collection), "s");
    expect(coll.annotations.map((a) => a.type)).toEqual(["count", "polyline"]);

    const bare = {
      type: "Feature",
      properties: { name: "裸要素" },
      geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
    };
    const single = geoJsonToAnnotations(`\uFEFF${JSON.stringify(bare)}`, "s");
    expect(single.warnings).toEqual([]);
    expect(single.annotations).toHaveLength(1);
    expect(single.annotations[0].label).toBe("裸要素");
  });

  it("returns warnings for invalid JSON and skips invalid features while keeping valid ones", () => {
    const bad = geoJsonToAnnotations("{ not json", "s");
    expect(bad.annotations).toEqual([]);
    expect(bad.warnings).toHaveLength(1);

    const mixed = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: {},
          geometry: { type: "LineString", coordinates: [[0, 0], ["x", 1]] },
        },
        {
          type: "Feature",
          properties: {},
          geometry: { type: "Point", coordinates: [5] },
        },
        {
          type: "Feature",
          properties: {},
          geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0]]] },
        },
        { type: "Feature", properties: {} },
        { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [5, 6] } },
        "nonsense",
      ],
    };
    const res = geoJsonToAnnotations(JSON.stringify(mixed), "s3");
    expect(res.annotations).toHaveLength(1);
    expect(res.annotations[0].type).toBe("count");
    expect(res.annotations[0].points).toEqual([{ x: 5, y: 6 }]);
    expect(res.annotations[0].slide).toBe("s3");
    expect(res.warnings.length).toBeGreaterThanOrEqual(5);

    expect(geoJsonToAnnotations("{}", "s").warnings).toHaveLength(1);
    expect(geoJsonToAnnotations("[]", "s")).toEqual({ annotations: [], warnings: [] });
  });

  it("handles TT features with missing points and duplicate ids", () => {
    const fc = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          id: "dup",
          properties: { tt_type: "measure", tt_points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
          geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] },
        },
        {
          type: "Feature",
          id: "dup",
          properties: { tt_type: "measure", tt_points: [{ x: 0, y: 0 }, { x: 2, y: 2 }] },
          geometry: { type: "LineString", coordinates: [[0, 0], [2, 2]] },
        },
        {
          type: "Feature",
          properties: { tt_type: "rect", tt_points: [{ x: "bad", y: 0 }] },
          geometry: { type: "Polygon", coordinates: [] },
        },
      ],
    };
    const res = geoJsonToAnnotations(JSON.stringify(fc), "s");
    expect(res.annotations).toHaveLength(2);
    expect(res.annotations[0].id).toBe("dup");
    expect(res.annotations[1].id).not.toBe("dup");
    expect(res.annotations[1].id).toBeTruthy();
    expect(res.warnings).toHaveLength(1);
  });
});
