import { describe, expect, it } from "vitest";
import type { SeamConfigDto, SeamTableDto } from "@/lib/ipc";
import { applyStep, diffStep, tableOf } from "./useSeams";

const entry = (u: number): SeamTableDto => ({
  rows0: { 7: u },
  cols0: {},
  tested: 12,
  hits: 1,
  u_row: u,
  u_col: 0,
  level: 0,
  divisions: 8,
  v: 3,
});

const cfg = (mode: string, tables: Record<string, SeamTableDto>): SeamConfigDto => ({ mode, tables });

describe("diffStep", () => {
  it("reports nothing when nothing changed", () => {
    const a = entry(133);
    expect(diffStep(cfg("auto", { a }), cfg("auto", { a }))).toBeNull();
    expect(diffStep(cfg("off", {}), cfg("off", {}))).toBeNull();
  });

  it("sees a changed switch, a replaced, an added and a removed table", () => {
    const a1 = entry(133);
    const a2 = entry(130);
    const b = entry(131);

    const only = diffStep(cfg("auto", {}), cfg("off", {}));
    expect(only?.mode).toEqual({ before: "auto", after: "off" });
    expect(Object.keys(only?.tables ?? { x: 1 })).toHaveLength(0);

    const step = diffStep(cfg("auto", { a: a1, gone: b }), cfg("auto", { a: a2, new: b }));
    expect(step?.mode).toBeUndefined();
    expect(step?.tables.a).toEqual({ before: a1, after: a2 });
    expect(step?.tables.gone).toEqual({ before: b, after: undefined });
    expect(step?.tables.new).toEqual({ before: undefined, after: b });
    // a table the step did not mention is not part of it
    expect(Object.keys(step?.tables ?? {})).not.toContain("untouched");
  });
});

describe("applyStep", () => {
  it("undoes only what the step touched and keeps what arrived meanwhile", () => {
    const a1 = entry(133);
    const a2 = entry(130);
    const b = entry(131);
    const later = entry(132); // the background analysis added this while the user was editing

    const step = diffStep(cfg("auto", { a: a1, b }), cfg("auto", { a: a2, b }));
    const current = cfg("auto", { a: a2, b, later });
    const undone = applyStep(current, step!, "before");

    expect(undone.tables.a).toBe(a1);
    expect(undone.tables.b).toBe(b);
    expect(undone.tables.later).toBe(later);
    expect(current.tables.a).toBe(a2); // the input is left alone

    const redone = applyStep(undone, step!, "after");
    expect(redone.tables.a).toBe(a2);
    expect(redone.tables.later).toBe(later);
  });

  it("brings back a removed table and takes away an added one", () => {
    const a = entry(133);
    const added = diffStep(cfg("auto", {}), cfg("auto", { a }))!;
    expect("a" in applyStep(cfg("auto", { a }), added, "before").tables).toBe(false);

    const removed = diffStep(cfg("auto", { a }), cfg("auto", {}))!;
    expect(applyStep(cfg("auto", {}), removed, "before").tables.a).toBe(a);
  });

  it("restores the switch together with the tables", () => {
    const a = entry(133);
    const step = diffStep(cfg("off", { a }), cfg("auto", { a: entry(120) }))!;
    const undone = applyStep(cfg("auto", {}), step, "before");
    expect(undone.mode).toBe("off");
    expect(undone.tables.a).toBe(a);
    expect(applyStep(undone, step, "after").mode).toBe("auto");
  });
});

describe("tableOf", () => {
  const a = entry(133);
  it("is null while correction is off, for an unknown slide, and without an id", () => {
    expect(tableOf(cfg("off", { a }), "a")).toBeNull();
    expect(tableOf(cfg("auto", { a }), "elsewhere")).toBeNull();
    expect(tableOf(cfg("auto", { a }), null)).toBeNull();
    expect(tableOf(cfg("auto", { a }), undefined)).toBeNull();
  });
  it("is the slide's table otherwise", () => {
    expect(tableOf(cfg("auto", { a }), "a")).toBe(a);
  });
});
