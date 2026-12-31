import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Circle,
  CircleDot,
  Crosshair,
  Eye,
  EyeOff,
  FileJson,
  FileSpreadsheet,
  Hash,
  MoveUpRight,
  Pencil,
  PenLine,
  Pentagon,
  Ruler,
  ScanSearch,
  Search,
  Spline,
  Square,
  Trash2,
  Type,
  Upload,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { countCategoryLabel, useI18n, type DictKey } from "@/lib/i18n";

export interface AnnotationPanelItem {
  id: string;
  type: string;
  label?: string;
  text?: string;
  category?: string;
  color: string;
  hidden?: boolean;
  summary: string;
}

export interface CountStat {
  category: string;
  color: string;
  count: number;
}

export interface AnnotationPanelProps {
  open: boolean;
  onClose: () => void;
  items: AnnotationPanelItem[];
  counts: CountStat[];
  selectedId: string | null;
  allHidden: boolean;
  onToggleAllHidden: () => void;
  onSelect: (id: string) => void;
  onJump: (id: string) => void;
  onToggleHidden: (id: string) => void;
  onRename: (id: string, label: string) => void;
  onChangeColor: (id: string, color: string) => void;
  onDelete: (id: string) => void;
  onClearAll: () => void;
  onExportCsv: () => void;
  onExportGeoJson: () => void;
  onImportGeoJson: () => void;
  /** draw a ROI rectangle and immediately open auto cell counting */
  onStartAutoCountRoi?: () => void;
}

type TypeGroup = "measure" | "shape" | "count" | "text";
type FilterKey = "all" | TypeGroup;

interface TypeMeta {
  labelKey?: DictKey;
  label?: string;
  group: TypeGroup;
  icon: LucideIcon;
}

const TYPE_META: Record<string, TypeMeta> = {
  measure: { labelKey: "panel.type.distance", group: "measure", icon: Ruler },
  distance: { labelKey: "panel.type.distance", group: "measure", icon: Ruler },
  ruler: { labelKey: "panel.type.distance", group: "measure", icon: Ruler },
  测距: { labelKey: "panel.type.distance", group: "measure", icon: Ruler },
  angle: { labelKey: "panel.type.angle", group: "measure", icon: MoveUpRight },
  角度: { labelKey: "panel.type.angle", group: "measure", icon: MoveUpRight },
  rect: { labelKey: "panel.type.rect", group: "shape", icon: Square },
  rectangle: { labelKey: "panel.type.rect", group: "shape", icon: Square },
  矩形: { labelKey: "panel.type.rect", group: "shape", icon: Square },
  polygon: { labelKey: "panel.type.polygon", group: "shape", icon: Pentagon },
  多边形: { labelKey: "panel.type.polygon", group: "shape", icon: Pentagon },
  ellipse: { labelKey: "panel.type.ellipse", group: "shape", icon: Circle },
  circle: { labelKey: "panel.type.ellipse", group: "shape", icon: Circle },
  oval: { labelKey: "panel.type.ellipse", group: "shape", icon: Circle },
  椭圆: { labelKey: "panel.type.ellipse", group: "shape", icon: Circle },
  polyline: { labelKey: "panel.type.polyline", group: "shape", icon: Spline },
  line: { labelKey: "panel.type.polyline", group: "shape", icon: Spline },
  折线: { labelKey: "panel.type.polyline", group: "shape", icon: Spline },
  arrow: { labelKey: "panel.type.arrow", group: "shape", icon: ArrowUpRight },
  箭头: { labelKey: "panel.type.arrow", group: "shape", icon: ArrowUpRight },
  freehand: { labelKey: "panel.type.freehand", group: "shape", icon: PenLine },
  手绘: { labelKey: "panel.type.freehand", group: "shape", icon: PenLine },
  text: { labelKey: "panel.type.text", group: "text", icon: Type },
  文字: { labelKey: "panel.type.text", group: "text", icon: Type },
  count: { labelKey: "panel.type.count", group: "count", icon: Hash },
  point: { labelKey: "panel.type.count", group: "count", icon: Hash },
  marker: { labelKey: "panel.type.count", group: "count", icon: Hash },
  dot: { labelKey: "panel.type.count", group: "count", icon: Hash },
  计数: { labelKey: "panel.type.count", group: "count", icon: Hash },
};

const FALLBACK_META: TypeMeta = { labelKey: "panel.type.annotation", group: "shape", icon: CircleDot };

function getTypeMeta(type: string, category?: string): TypeMeta {
  const key = (type || "").trim().toLowerCase();
  const direct = TYPE_META[key];
  if (direct) return direct;

  const cat = (category || "").trim().toLowerCase();
  if (cat) {
    if (/meas|distance|angle|ruler|测距|测量|角度/.test(cat)) {
      return { labelKey: "panel.type.measure", group: "measure", icon: Ruler };
    }
    if (/count|point|marker|计数/.test(cat)) {
      return { labelKey: "panel.type.count", group: "count", icon: Hash };
    }
    if (/text|label|文字/.test(cat)) {
      return { labelKey: "panel.type.text", group: "text", icon: Type };
    }
    if (/shape|rect|polygon|ellipse|arrow|freehand|形状|矩形|多边形|椭圆|折线|箭头|手绘/.test(cat)) {
      return { labelKey: "panel.type.shape", group: "shape", icon: Square };
    }
  }
  return type ? { ...FALLBACK_META, labelKey: undefined, label: type } : FALLBACK_META;
}

const FILTERS: { key: FilterKey; labelKey: DictKey }[] = [
  { key: "all", labelKey: "panel.filter.all" },
  { key: "measure", labelKey: "panel.filter.measure" },
  { key: "shape", labelKey: "panel.filter.shape" },
  { key: "count", labelKey: "panel.filter.count" },
  { key: "text", labelKey: "panel.filter.text" },
];

const COLOR_PALETTE = ["#e24b4a", "#e07a2f", "#d4a017", "#2f9e6b", "#3b82f6", "#8b5cf6"];

const ICON_BTN =
  "flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border text-tertiary transition-colors hover:border-border-hover hover:bg-surface-hover hover:text-foreground focus-ring";

const ROW_ACTION =
  "flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-tertiary transition-colors hover:bg-surface-hover hover:text-foreground focus-ring";

export function AnnotationPanel({
  open,
  onClose,
  items,
  counts,
  selectedId,
  allHidden,
  onToggleAllHidden,
  onSelect,
  onJump,
  onToggleHidden,
  onRename,
  onChangeColor,
  onDelete,
  onClearAll,
  onExportCsv,
  onExportGeoJson,
  onImportGeoJson,
  onStartAutoCountRoi,
}: AnnotationPanelProps) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [openColorId, setOpenColorId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelledEditRef = useRef(false);

  const labelOf = (meta: TypeMeta) =>
    meta.labelKey ? t(meta.labelKey) : meta.label ?? t("panel.type.annotation");

  useEffect(() => {
    if (editingId) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editingId]);

  useEffect(() => {
    if (!open) {
      setConfirmClear(false);
      setOpenColorId(null);
      setEditingId(null);
    }
  }, [open]);

  useEffect(() => {
    if (items.length === 0) setConfirmClear(false);
  }, [items.length]);

  useEffect(() => {
    if (editingId && !items.some((it) => it.id === editingId)) {
      setEditingId(null);
    }
  }, [items, editingId]);

  useEffect(() => {
    if (!openColorId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpenColorId(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [openColorId]);

  const metaById = useMemo(() => {
    const map = new Map<string, TypeMeta>();
    for (const item of items) {
      map.set(item.id, getTypeMeta(item.type, item.category));
    }
    return map;
  }, [items]);

  const groupCounts = useMemo(() => {
    const result: Record<FilterKey, number> = {
      all: items.length,
      measure: 0,
      shape: 0,
      count: 0,
      text: 0,
    };
    for (const item of items) {
      const meta = metaById.get(item.id) ?? FALLBACK_META;
      result[meta.group] += 1;
    }
    return result;
  }, [items, metaById]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      const meta = metaById.get(item.id) ?? FALLBACK_META;
      if (filter !== "all" && meta.group !== filter) return false;
      if (!q) return true;
      const label = meta.labelKey ? t(meta.labelKey) : meta.label ?? "";
      const haystack = [
        item.label,
        item.text,
        item.category,
        item.summary,
        item.type,
        label,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [items, filter, query, metaById, t]);

  const countTotal = useMemo(() => counts.reduce((sum, c) => sum + c.count, 0), [counts]);

  if (!open) return null;

  const startEdit = (item: AnnotationPanelItem) => {
    cancelledEditRef.current = false;
    setEditingId(item.id);
    setDraft(item.label ?? item.text ?? "");
    setOpenColorId(null);
  };

  const commitEdit = (item: AnnotationPanelItem) => {
    if (editingId !== item.id) return;
    const next = draft.trim();
    setEditingId(null);
    const previous = item.label ?? item.text ?? "";
    if (next !== previous) onRename(item.id, next);
  };

  return (
    <aside
      aria-label={t("panel.title")}
      className="flex h-full w-[272px] shrink-0 flex-col overflow-hidden border-l border-border bg-surface-raised"
    >
      {/* Header */}
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <h2 className="truncate text-xs font-medium text-foreground">{t("panel.title")}</h2>
          <span className="inline-flex h-4 min-w-[18px] items-center justify-center rounded-full border border-border bg-background px-1 text-[10px] font-medium tabnum text-secondary">
            {items.length}
          </span>
        </div>
        {onStartAutoCountRoi && (
          <button
            type="button"
            onClick={onStartAutoCountRoi}
            aria-label={t("panel.autoCount")}
            title={t("panel.autoCountTitle")}
            className={cn(ICON_BTN, "hover:text-primary")}
          >
            <ScanSearch size={12} strokeWidth={1.6} />
          </button>
        )}
        <button
          type="button"
          onClick={onToggleAllHidden}
          aria-label={allHidden ? t("panel.showAllAria") : t("panel.hideAllAria")}
          aria-pressed={allHidden}
          title={allHidden ? t("panel.showAll") : t("panel.hideAll")}
          className={cn(
            ICON_BTN,
            allHidden && "border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-accent-dim text-primary",
          )}
        >
          {allHidden ? <Eye size={12} strokeWidth={1.6} /> : <EyeOff size={12} strokeWidth={1.6} />}
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("panel.closeAria")}
          title={t("common.close")}
          className={ICON_BTN}
        >
          <X size={12} strokeWidth={1.6} />
        </button>
      </div>

      {/* Search + type filter chips */}
      <div className="shrink-0 space-y-2 px-3 pb-2 pt-2.5">
        <div className="relative">
          <Search
            size={13}
            strokeWidth={1.5}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-tertiary"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("panel.searchPlaceholder")}
            aria-label={t("panel.searchAria")}
            className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-7 text-xs text-foreground placeholder:text-tertiary transition-colors hover:border-border-hover focus:border-border-hover focus:outline-none focus-ring"
          />
          {query && (
            <button
              type="button"
              aria-label={t("common.clearSearch")}
              onClick={() => setQuery("")}
              className="absolute right-2 top-1/2 flex h-4 w-4 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-tertiary transition-colors hover:bg-surface-hover hover:text-foreground"
            >
              <X size={11} strokeWidth={1.6} />
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-1">
          {FILTERS.map((f) => {
            const active = filter === f.key;
            return (
              <button
                key={f.key}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(f.key)}
                className={cn(
                  "flex h-6 cursor-pointer items-center gap-1 rounded-md border px-1.5 text-[10.5px] transition-colors focus-ring",
                  active
                    ? "border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-accent-dim text-primary"
                    : "border-border bg-background text-secondary hover:border-border-hover hover:text-foreground",
                )}
              >
                {t(f.labelKey)}
                <span className={cn("text-[9.5px] tabnum", active ? "text-primary" : "text-tertiary")}>
                  {groupCounts[f.key]}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable list */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2">
        {counts.length > 0 && (
          <div className="mb-2 rounded-xl border border-border bg-background p-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-foreground">{t("panel.countStats")}</span>
              <span className="text-[10px] text-tertiary">
                {t("panel.total")}{" "}
                <span className="font-medium tabnum text-foreground">{countTotal.toLocaleString()}</span>
              </span>
            </div>
            <ul className="mt-1.5 space-y-1">
              {counts.map((c, idx) => (
                <li key={`${c.category}-${idx}`} className="flex items-center gap-2 text-[11px]">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: c.color }}
                  />
                  <span className="min-w-0 flex-1 truncate text-secondary" title={c.category}>
                    {c.category ? countCategoryLabel(locale, c.category) : t("panel.uncategorized")}
                  </span>
                  <span className="shrink-0 font-medium tabnum text-foreground">
                    {c.count.toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {items.length === 0 ? (
          <div className="px-3 py-10 text-center text-[11px] leading-relaxed text-tertiary">
            {t("panel.emptyTitle")}
            <br />
            {t("panel.emptyHint")}
            {onStartAutoCountRoi && (
              <div className="mt-3 flex justify-center">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-[11px]"
                  leftIcon={<ScanSearch size={12} strokeWidth={1.6} />}
                  onClick={onStartAutoCountRoi}
                >
                  {t("panel.autoCount")}
                </Button>
              </div>
            )}
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-3 py-10 text-center text-[11px] text-tertiary">{t("panel.noMatch")}</div>
        ) : (
          <div className="space-y-1">
            {filtered.map((item) => {
              const meta = metaById.get(item.id) ?? getTypeMeta(item.type, item.category);
              const Icon = meta.icon;
              const selected = selectedId === item.id;
              const typeLabel = labelOf(meta);
              const displayName = item.label?.trim() || item.text?.trim() || typeLabel;
              const editing = editingId === item.id;
              const colorOpen = openColorId === item.id;

              return (
                <div
                  key={item.id}
                  className={cn(
                    "group relative rounded-lg border p-2 transition-colors",
                    selected
                      ? "border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-accent-dim"
                      : "border-border bg-background hover:border-border-hover",
                    item.hidden && "opacity-60",
                  )}
                >
                  <div className="flex items-center gap-1">
                    {/* Color dot / swatch popover */}
                    <div className="relative shrink-0">
                      <button
                        type="button"
                        aria-label={t("panel.color")}
                        title={t("panel.color")}
                        onClick={() => setOpenColorId(colorOpen ? null : item.id)}
                        className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full transition-transform hover:scale-110 focus-ring"
                      >
                        <span
                          className="h-3 w-3 rounded-full border border-black/10"
                          style={{ backgroundColor: item.color }}
                        />
                      </button>
                      {colorOpen && (
                        <>
                          <div
                            className="fixed inset-0 z-10"
                            onClick={() => setOpenColorId(null)}
                          />
                          <div className="absolute left-0 top-6 z-20 grid grid-cols-3 gap-1 rounded-lg border border-border bg-surface p-1.5 shadow-float">
                            {COLOR_PALETTE.map((c) => {
                              const isCurrent = c.toLowerCase() === item.color.toLowerCase();
                              return (
                                <button
                                  key={c}
                                  type="button"
                                  aria-label={t("panel.colorTitle", { c })}
                                  title={c}
                                  onClick={() => {
                                    onChangeColor(item.id, c);
                                    setOpenColorId(null);
                                  }}
                                  className={cn(
                                    "flex h-5 w-5 cursor-pointer items-center justify-center rounded-full border border-black/10 transition-transform hover:scale-110 focus-ring",
                                    isCurrent &&
                                      "ring-2 ring-primary ring-offset-1 ring-offset-[var(--bg-elevated)]",
                                  )}
                                  style={{ backgroundColor: c }}
                                >
                                  {isCurrent && (
                                    <Check size={10} strokeWidth={2.5} className="text-white" />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </>
                      )}
                    </div>

                    {/* Name / inline edit */}
                    {editing ? (
                      <input
                        ref={inputRef}
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onBlur={() => {
                          if (cancelledEditRef.current) {
                            cancelledEditRef.current = false;
                            return;
                          }
                          commitEdit(item);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            e.stopPropagation();
                            commitEdit(item);
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            cancelledEditRef.current = true;
                            setEditingId(null);
                          }
                        }}
                        placeholder={t("panel.namePlaceholder")}
                        aria-label={t("panel.editNameAria")}
                        className="h-6 min-w-0 flex-1 rounded-md border border-border-hover bg-background px-1.5 text-[11px] text-foreground focus:outline-none focus-ring"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => onSelect(item.id)}
                        onDoubleClick={() => startEdit(item)}
                        title={t("panel.dblClickRename", { name: displayName })}
                        className="min-w-0 flex-1 cursor-pointer truncate rounded text-left text-[11px] font-medium text-foreground focus-ring"
                      >
                        {displayName}
                      </button>
                    )}

                    {!editing && (
                      <button
                        type="button"
                        aria-label={t("panel.rename")}
                        title={t("panel.rename")}
                        onClick={() => startEdit(item)}
                        className={ROW_ACTION}
                      >
                        <Pencil size={11} strokeWidth={1.5} />
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={item.hidden ? t("panel.showAnnotation") : t("panel.hideAnnotation")}
                      title={item.hidden ? t("panel.showAnnotation") : t("panel.hideAnnotation")}
                      onClick={() => onToggleHidden(item.id)}
                      className={cn(ROW_ACTION, item.hidden && "text-primary")}
                    >
                      {item.hidden ? (
                        <EyeOff size={12} strokeWidth={1.5} />
                      ) : (
                        <Eye size={12} strokeWidth={1.5} />
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={t("panel.jumpAria")}
                      title={t("panel.jumpTitle")}
                      onClick={() => onJump(item.id)}
                      className={ROW_ACTION}
                    >
                      <Crosshair size={12} strokeWidth={1.5} />
                    </button>
                    <button
                      type="button"
                      aria-label={t("panel.deleteAnnotation")}
                      title={t("panel.deleteAnnotation")}
                      onClick={() => onDelete(item.id)}
                      className={cn(ROW_ACTION, "hover:bg-red-500/10 hover:text-red-500")}
                    >
                      <Trash2 size={12} strokeWidth={1.5} />
                    </button>
                  </div>

                  <div className="mt-1 flex items-center gap-1.5 pl-1">
                    <span className="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-surface-hover/60 px-1.5 py-0.5 text-[10px] text-secondary">
                      <Icon size={10} strokeWidth={1.6} style={{ color: item.color }} />
                      {typeLabel}
                    </span>
                    <span
                      className="ml-auto min-w-0 truncate text-right text-[11px] tabnum text-secondary"
                      title={item.summary}
                    >
                      {item.summary || "—"}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer actions */}
      <div className="shrink-0 border-t border-border p-2">
        {confirmClear ? (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-2">
            <p className="text-[11px] leading-relaxed text-foreground">
              {t("panel.confirmClear", { n: items.length })}
            </p>
            <p className="mt-0.5 text-[10px] text-tertiary">{t("panel.confirmIrreversible")}</p>
            <div className="mt-2 flex gap-1.5">
              <Button
                variant="destructive"
                size="sm"
                className="h-7 flex-1 px-2 text-[11px]"
                onClick={() => {
                  onClearAll();
                  setConfirmClear(false);
                }}
              >
                {t("panel.confirmClearBtn")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="h-7 flex-1 px-2 text-[11px]"
                onClick={() => setConfirmClear(false)}
              >
                {t("common.cancel")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              variant="outline"
              size="sm"
              className="h-7 justify-start px-2 text-[11px]"
              leftIcon={<FileSpreadsheet size={12} strokeWidth={1.5} />}
              title={t("panel.exportCsvTitle")}
              onClick={onExportCsv}
            >
              {t("panel.exportCsv")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 justify-start px-2 text-[11px]"
              leftIcon={<FileJson size={12} strokeWidth={1.5} />}
              title={t("panel.exportGeoJsonTitle")}
              onClick={onExportGeoJson}
            >
              {t("panel.exportGeoJson")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 justify-start px-2 text-[11px]"
              leftIcon={<Upload size={12} strokeWidth={1.5} />}
              title={t("panel.importGeoJsonTitle")}
              onClick={onImportGeoJson}
            >
              {t("panel.importGeoJson")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 justify-start px-2 text-[11px] text-danger hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-500"
              leftIcon={<Trash2 size={12} strokeWidth={1.5} />}
              disabled={items.length === 0}
              title={t("panel.clearTitle")}
              onClick={() => setConfirmClear(true)}
            >
              {t("panel.clear")}
            </Button>
          </div>
        )}
      </div>
    </aside>
  );
}
