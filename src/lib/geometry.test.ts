import { describe, expect, it } from "vitest";
import type { Annotation, AnnotationType, Pt } from "./types";
import { COUNT_CATEGORIES } from "./types";
import {
  angleDegrees,
  annotationBounds,
  annotationMetrics,
  countSummary,
  ellipseMetrics,
  formatAngle,
  formatArea,
  pointInEllipse,
  pointInPolygon,
  polygonAreaPx2,
  polygonPerimeterPx,
  polylineLengthPx,
  rectMetrics,
} from "./geometry";

const ann = (
  type: AnnotationType,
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

describe("formatting", () => {
  it("formats areas in µm² or mm²", () => {
    expect(formatArea(0)).toBe("0.0 µm²");
    expect(formatArea(5.25)).toBe("5.3 µm²");
    expect(formatArea(250)).toBe("250 µm²");
    expect(formatArea(1_000_000)).toBe("1.00 mm²");
    expect(formatArea(2_500_000)).toBe("2.50 mm²");
    expect(formatArea(15_000_000)).toBe("15 mm²");
  });

  it("formats angles with one decimal and a degree sign", () => {
    expect(formatAngle(63.44)).toBe("63.4°");
    expect(formatAngle(90)).toBe("90.0°");
    expect(formatAngle(180)).toBe("180.0°");
    expect(formatAngle(NaN)).toBe("0.0°");
  });
});

describe("polygon and polyline math", () => {
  const square: Pt[] = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];

  it("computes polygon area with the shoelace formula", () => {
    expect(polygonAreaPx2(square)).toBe(100);
    expect(
      polygonAreaPx2([
        { x: 0, y: 0 },
        { x: 4, y: 0 },
        { x: 0, y: 3 },
      ]),
    ).toBe(6);
    // orientation independent
    expect(polygonAreaPx2([...square].reverse())).toBe(100);
    expect(polygonAreaPx2([{ x: 0, y: 0 }, { x: 5, y: 5 }])).toBe(0);
    expect(polygonAreaPx2([])).toBe(0);
  });

  it("computes closed polygon perimeter", () => {
    expect(polygonPerimeterPx(square)).toBe(40);
    expect(
      polygonPerimeterPx([
        { x: 0, y: 0 },
        { x: 4, y: 3 },
        { x: 0, y: 3 },
      ]),
    ).toBe(12);
    expect(polygonPerimeterPx([{ x: 1, y: 1 }])).toBe(0);
    expect(polygonPerimeterPx([])).toBe(0);
  });

  it("computes open polyline length", () => {
    expect(
      polylineLengthPx([
        { x: 0, y: 0 },
        { x: 3, y: 4 },
        { x: 3, y: 8 },
      ]),
    ).toBe(9);
    expect(polylineLengthPx([{ x: 1, y: 1 }])).toBe(0);
    expect(polylineLengthPx([])).toBe(0);
  });
});

describe("shape metrics", () => {
  it("computes calibrated rectangle metrics and omits units when uncalibrated", () => {
    const m = rectMetrics({ x: 10, y: 20 }, { x: 110, y: 70 }, 0.5);
    expect(m.wPx).toBe(100);
    expect(m.hPx).toBe(50);
    expect(m.areaPx2).toBe(5000);
    expect(m.perimeterPx).toBe(300);
    expect(m.wUm).toBe(50);
    expect(m.hUm).toBe(25);
    expect(m.areaUm2).toBe(1250);
    expect(m.perimeterUm).toBe(150);

    const rev = rectMetrics({ x: 110, y: 70 }, { x: 10, y: 20 }, 0.5);
    expect(rev).toEqual(m);

    const raw = rectMetrics({ x: 0, y: 0 }, { x: 100, y: 50 }, 0);
    expect(raw.wPx).toBe(100);
    expect(raw.areaPx2).toBe(5000);
    expect(raw.wUm).toBeUndefined();
    expect(raw.areaUm2).toBeUndefined();
    expect(raw.perimeterUm).toBeUndefined();
  });

  it("computes ellipse metrics with Ramanujan perimeter", () => {
    const e = ellipseMetrics({ x: 0, y: 0 }, { x: 100, y: 50 }, 0.5);
    expect(e.rxPx).toBe(50);
    expect(e.ryPx).toBe(25);
    expect(e.areaPx2).toBeCloseTo(Math.PI * 50 * 25, 6);
    expect(e.perimeterPx).toBeCloseTo(242.21, 1);
    expect(e.areaUm2).toBeCloseTo(Math.PI * 1250 * 0.25, 6);
    expect(e.perimeterUm).toBeCloseTo(e.perimeterPx * 0.5, 9);

    const circle = ellipseMetrics({ x: 0, y: 0 }, { x: 20, y: 20 }, 0);
    expect(circle.rxPx).toBe(10);
    expect(circle.ryPx).toBe(10);
    expect(circle.perimeterPx).toBeCloseTo(2 * Math.PI * 10, 6);
    expect(circle.areaPx2).toBeCloseTo(Math.PI * 100, 6);
    expect(circle.areaUm2).toBeUndefined();

    const empty = ellipseMetrics({ x: 5, y: 5 }, { x: 5, y: 5 }, 0.25);
    expect(empty.areaPx2).toBe(0);
    expect(empty.perimeterPx).toBe(0);
    expect(empty.areaUm2).toBe(0);
  });

  it("measures angles at a vertex in 0..180 degrees", () => {
    const o = { x: 0, y: 0 };
    expect(angleDegrees({ x: 1, y: 0 }, o, { x: 0, y: 1 })).toBeCloseTo(90, 9);
    expect(angleDegrees({ x: -1, y: 0 }, o, { x: 1, y: 0 })).toBeCloseTo(180, 9);
    expect(angleDegrees({ x: 1, y: 0 }, o, { x: 1, y: 0 })).toBeCloseTo(0, 9);
    expect(angleDegrees({ x: 1, y: 1 }, o, { x: 1, y: 0 })).toBeCloseTo(45, 9);
    expect(angleDegrees({ x: 1, y: 2 }, o, { x: 1, y: 0 })).toBeCloseTo(63.4349, 4);
    expect(angleDegrees(o, o, { x: 1, y: 0 })).toBe(0);
    expect(angleDegrees({ x: 1, y: 0 }, o, o)).toBe(0);
  });
});

describe("annotationMetrics", () => {
  it("reports calibrated and uncalibrated measure lengths", () => {
    const a = ann("measure", [
      { x: 0, y: 0 },
      { x: 30, y: 40 },
    ]);
    const cal = annotationMetrics(a, 0.5);
    expect(cal.lengthPx).toBe(50);
    expect(cal.lengthUm).toBe(25);
    expect(cal.summary).toBe("25 µm");

    const raw = annotationMetrics(a, 0);
    expect(raw.lengthPx).toBe(50);
    expect(raw.lengthUm).toBeUndefined();
    expect(raw.summary).toBe("50 px");

    const negative = annotationMetrics(a, -1);
    expect(negative.lengthUm).toBeUndefined();
    expect(negative.summary).toBe("50 px");

    const short = annotationMetrics(
      ann("polyline", [
        { x: 0, y: 0 },
        { x: 3, y: 0 },
        { x: 3, y: 1.5 },
      ]),
      0,
    );
    expect(short.lengthPx).toBe(4.5);
    expect(short.summary).toBe("4.5 px");
  });

  it("reports rect metrics", () => {
    const a = ann("rect", [
      { x: 0, y: 0 },
      { x: 100, y: 50 },
    ]);
    const cal = annotationMetrics(a, 0.5);
    expect(cal.widthUm).toBe(50);
    expect(cal.heightUm).toBe(25);
    expect(cal.areaUm2).toBe(1250);
    expect(cal.perimeterUm).toBe(150);
    expect(cal.summary).toBe("50 µm × 25 µm · 1250 µm²");

    const raw = annotationMetrics(a, 0);
    expect(raw.widthUm).toBeUndefined();
    expect(raw.summary).toBe("100 px × 50 px · 5000 px²");
  });

  it("reports ellipse metrics", () => {
    const a = ann("ellipse", [
      { x: 0, y: 0 },
      { x: 100, y: 50 },
    ]);
    const cal = annotationMetrics(a, 0.5);
    expect(cal.widthUm).toBe(50);
    expect(cal.heightUm).toBe(25);
    expect(cal.areaUm2).toBeCloseTo(981.7477, 3);
    expect(cal.perimeterUm).toBeCloseTo(121.106, 2);
    expect(cal.summary).toBe("50 µm × 25 µm · 982 µm²");

    const raw = annotationMetrics(a, 0);
    expect(raw.summary).toBe("100 px × 50 px · 3927 px²");
  });

  it("reports polygon metrics", () => {
    const square = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ];
    const cal = annotationMetrics(ann("polygon", square), 0.5);
    expect(cal.areaUm2).toBe(2500);
    expect(cal.perimeterUm).toBe(200);
    expect(cal.summary).toBe("2500 µm² · 200 µm");

    const raw = annotationMetrics(ann("polygon", square), 0);
    expect(raw.areaUm2).toBeUndefined();
    expect(raw.summary).toBe("10000 px² · 400 px");
  });

  it("reports angles, count and text summaries", () => {
    const angle = annotationMetrics(
      ann("angle", [
        { x: 10, y: 0 },
        { x: 0, y: 0 },
        { x: 0, y: 10 },
      ]),
      0.25,
    );
    expect(angle.angleDeg).toBeCloseTo(90, 9);
    expect(angle.summary).toBe("90.0°");

    const badAngle = annotationMetrics(ann("angle", [{ x: 1, y: 1 }]), 0.25);
    expect(badAngle.angleDeg).toBe(0);

    expect(annotationMetrics(ann("count", [{ x: 0, y: 0 }], { label: "阳性1", category: "阳性" }), 0).summary).toBe("阳性1");
    expect(annotationMetrics(ann("count", [{ x: 0, y: 0 }], { category: "核分裂" }), 0).summary).toBe("核分裂");
    expect(annotationMetrics(ann("count", [{ x: 0, y: 0 }]), 0).summary).toBe("计数");
    expect(annotationMetrics(ann("text", [{ x: 0, y: 0 }], { text: "癌巢" }), 0).summary).toBe("癌巢");
    expect(annotationMetrics(ann("text", [{ x: 0, y: 0 }]), 0).summary).toBe("文本");
  });
});

describe("annotationBounds", () => {
  it("returns normalized bounds and center", () => {
    const b = annotationBounds(
      ann("rect", [
        { x: 110, y: 45 },
        { x: 10, y: 5 },
      ]),
    );
    expect(b).toEqual({ x: 10, y: 5, w: 100, h: 40, cx: 60, cy: 25 });
  });

  it("handles single points, empty point lists and polygons", () => {
    expect(annotationBounds(ann("count", [{ x: 7, y: 8 }]))).toEqual({ x: 7, y: 8, w: 0, h: 0, cx: 7, cy: 8 });
    expect(annotationBounds(ann("measure", []))).toEqual({ x: 0, y: 0, w: 0, h: 0, cx: 0, cy: 0 });
    const b = annotationBounds(
      ann("polygon", [
        { x: 5, y: 30 },
        { x: -10, y: 10 },
        { x: 25, y: -5 },
      ]),
    );
    expect(b).toEqual({ x: -10, y: -5, w: 35, h: 35, cx: 7.5, cy: 12.5 });
  });
});

describe("hit testing", () => {
  const square: Pt[] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];

  it("tests points against a polygon (boundary included)", () => {
    expect(pointInPolygon({ x: 50, y: 50 }, square)).toBe(true);
    expect(pointInPolygon({ x: 150, y: 50 }, square)).toBe(false);
    expect(pointInPolygon({ x: 0, y: 0 }, square)).toBe(true);
    expect(pointInPolygon({ x: 50, y: 0 }, square)).toBe(true);
    expect(pointInPolygon({ x: 100, y: 50 }, square)).toBe(true);

    const concave: Pt[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 40 },
      { x: 40, y: 40 },
      { x: 40, y: 100 },
      { x: 0, y: 100 },
    ];
    expect(pointInPolygon({ x: 20, y: 80 }, concave)).toBe(true);
    expect(pointInPolygon({ x: 80, y: 20 }, concave)).toBe(true);
    expect(pointInPolygon({ x: 80, y: 80 }, concave)).toBe(false);
    expect(pointInPolygon({ x: 5, y: 5 }, [{ x: 0, y: 0 }, { x: 1, y: 1 }])).toBe(false);
  });

  it("tests points against the ellipse inscribed in a box", () => {
    const p0 = { x: 0, y: 0 };
    const p1 = { x: 100, y: 50 };
    expect(pointInEllipse({ x: 50, y: 25 }, p0, p1)).toBe(true);
    expect(pointInEllipse({ x: 98, y: 25 }, p0, p1)).toBe(true);
    expect(pointInEllipse({ x: 0, y: 25 }, p0, p1)).toBe(true);
    expect(pointInEllipse({ x: 0, y: 0 }, p0, p1)).toBe(false);
    expect(pointInEllipse({ x: 102, y: 25 }, p0, p1)).toBe(false);
    expect(pointInEllipse({ x: 50, y: 25 }, { x: 5, y: 5 }, { x: 5, y: 5 })).toBe(false);
  });
});

describe("countSummary", () => {
  it("aggregates count annotations by category in first-seen order", () => {
    const annotations: Annotation[] = [
      ann("count", [{ x: 0, y: 0 }], { category: "阳性" }),
      ann("count", [{ x: 1, y: 0 }], { category: "阴性" }),
      ann("count", [{ x: 2, y: 0 }], { category: "阳性" }),
      ann("count", [{ x: 3, y: 0 }], { category: undefined, color: "#abcdef" }),
      ann("count", [{ x: 4, y: 0 }], { category: "间质", color: "#123456" }),
      ann("rect", [{ x: 0, y: 0 }, { x: 1, y: 1 }], { category: "阳性" }),
    ];
    const summary = countSummary(annotations);
    expect(summary).toEqual([
      { category: "阳性", color: "#ef4444", count: 2 },
      { category: "阴性", color: "#3b82f6", count: 1 },
      { category: "默认", color: "#abcdef", count: 1 },
      { category: "间质", color: "#123456", count: 1 },
    ]);
    expect(countSummary([])).toEqual([]);
  });

  it("exposes default count categories", () => {
    expect(COUNT_CATEGORIES.map((c) => c.name)).toEqual([
      "阳性",
      "阴性",
      "核分裂",
      "其他",
      "细胞核",
    ]);
    expect(new Set(COUNT_CATEGORIES.map((c) => c.color)).size).toBe(5);
  });
});
