import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DICT,
  interpolate,
  resolveLocale,
  setDocumentLang,
  translate,
  tr,
  type DictKey,
} from "./i18n";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("resolveLocale", () => {
  it("honours explicit zh / en preferences", () => {
    expect(resolveLocale("zh", "en-US")).toBe("zh");
    expect(resolveLocale("en", "zh-CN")).toBe("en");
    expect(resolveLocale("zh")).toBe("zh");
    expect(resolveLocale("en")).toBe("en");
  });

  it("resolves system / empty / unknown from the browser language", () => {
    expect(resolveLocale("system", "zh-CN")).toBe("zh");
    expect(resolveLocale("system", "zh-TW")).toBe("zh");
    expect(resolveLocale("", "zh-CN")).toBe("zh");
    expect(resolveLocale(undefined, "zh-CN")).toBe("zh");
    expect(resolveLocale(null, "en-US")).toBe("en");
    expect(resolveLocale("system", "en-US")).toBe("en");
    expect(resolveLocale("system", "ja-JP")).toBe("en");
    expect(resolveLocale("unknown", "en-US")).toBe("en");
  });

  it("falls back to navigator.language when no navLang is passed", () => {
    vi.stubGlobal("navigator", { language: "zh-CN" });
    expect(resolveLocale("system")).toBe("zh");
    vi.stubGlobal("navigator", { language: "en-US" });
    expect(resolveLocale("system")).toBe("en");
    vi.stubGlobal("navigator", { language: "ja-JP" });
    expect(resolveLocale("")).toBe("en");
  });
});

describe("dictionary", () => {
  it("has non-empty zh and en for every key", () => {
    const keys = Object.keys(DICT) as DictKey[];
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      const entry = DICT[key];
      expect(entry.zh.trim().length, `zh for ${key}`).toBeGreaterThan(0);
      expect(entry.en.trim().length, `en for ${key}`).toBeGreaterThan(0);
    }
  });
});

describe("interpolation and helpers", () => {
  it("replaces {var} placeholders", () => {
    expect(interpolate("limit {max} px", { max: "25M" })).toBe("limit 25M px");
    expect(interpolate("{a} + {b}", { a: 1, b: 2 })).toBe("1 + 2");
    expect(interpolate("keep {missing}", { a: 1 })).toBe("keep {missing}");
  });

  it("translates with vars and picks the right locale", () => {
    const zh = translate("zh", "export.overCap", { max: "2500 万" });
    const en = translate("en", "export.overCap", { max: "25M" });
    expect(zh).toContain("2500 万");
    expect(en).toContain("25M");
    expect(tr("zh", "中", "EN")).toBe("中");
    expect(tr("en", "中", "EN")).toBe("EN");
  });
});

describe("setDocumentLang", () => {
  it("sets html lang to zh-CN or en", () => {
    vi.stubGlobal("document", { documentElement: { lang: "" } });
    setDocumentLang("zh");
    expect(document.documentElement.lang).toBe("zh-CN");
    setDocumentLang("en");
    expect(document.documentElement.lang).toBe("en");
  });
});
