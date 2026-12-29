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
  label: string;
  group: TypeGroup;
  icon: LucideIcon;
}

const TYPE_META: Record<string, TypeMeta> = {
  measure: { label: "测距", group: "measure", icon: Ruler },
  distance: { label: "测距", group: "measure", icon: Ruler },
  ruler: { label: "测距", group: "measure", icon: Ruler },
  测距: { label: "测距", group: "measure", icon: Ruler },
  angle: { label: "角度", group: "measure", icon: MoveUpRight },
  角度: { label: "角度", group: "measure", icon: MoveUpRight },
  rect: { label: "矩形", group: "shape", icon: Square },
  rectangle: { label: "矩形", group: "shape", icon: Square },
  矩形: { label: "矩形", group: "shape", icon: Square },
  polygon: { label: "多边形", group: "shape", icon: Pentagon },
  多边形: { label: "多边形", group: "shape", icon: Pentagon },
  ellipse: { label: "椭圆", group: "shape", icon: Circle },
  circle: { label: "椭圆", group: "shape", icon: Circle },
  oval: { label: "椭圆", group: "shape", icon: Circle },
  椭圆: { label: "椭圆", group: "shape", icon: Circle },
  polyline: { label: "折线", group: "shape", icon: Spline },
  line: { label: "折线", group: "shape", icon: Spline },
  折线: { label: "折线", group: "shape", icon: Spline },
  arrow: { label: "箭头", group: "shape", icon: ArrowUpRight },
  箭头: { label: "箭头", group: "shape", icon: ArrowUpRight },
  freehand: { label: "手绘", group: "shape", icon: PenLine },
  手绘: { label: "手绘", group: "shape", icon: PenLine },
  text: { label: "文字", group: "text", icon: Type },
  文字: { label: "文字", group: "text", icon: Type },
  count: { label: "计数", group: "count", icon: Hash },
  point: { label: "计数", group: "count", icon: Hash },
  marker: { label: "计数", group: "count", icon: Hash },
  dot: { label: "计数", group: "count", icon: Hash },
  计数: { label: "计数", group: "count", icon: Hash },
};

const FALLBACK_META: TypeMeta = { label: "标注", group: "shape", icon: CircleDot };

function getTypeMeta(type: string, category?: string): TypeMeta {
  const key = (type || "").trim().toLowerCase();
  const direct = TYPE_META[key];
  if (direct) return direct;

  const cat = (category || "").trim().toLowerCase();
  if (cat) {
    if (/meas|distance|angle|ruler|测距|测量|角度/.test(cat)) {
      return { label: "测量", group: "measure", icon: Ruler };
    }
    if (/count|point|marker|计数/.test(cat)) {
      return { label: "计数", group: "count", icon: Hash };
    }
    if (/text|label|文字/.test(cat)) {
      return { label: "文字", group: "text", icon: Type };
    }
    if (/shape|rect|polygon|ellipse|arrow|freehand|形状|矩形|多边形|椭圆|折线|箭头|手绘/.test(cat)) {
      return { label: "形状", group: "shape", icon: Square };
    }
  }
  return type ? { ...FALLBACK_META, label: type } : FALLBACK_META;
}

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "measure", label: "测量" },
  { key: "shape", label: "形状" },
  { key: "count", label: "计数" },
  { key: "text", label: "文字" },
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
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [openColorId, setOpenColorId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelledEditRef = useRef(false);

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
      const haystack = [
        item.label,
        item.text,
        item.category,
        item.summary,
        item.type,
        meta.label,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [items, filter, query, metaById]);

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
      aria-label="标注与测量"
      className="flex h-full w-[272px] shrink-0 flex-col overflow-hidden border-l border-border bg-surface-raised"
    >
      {/* Header */}
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <h2 className="truncate text-xs font-medium text-foreground">标注与测量</h2>
          <span className="inline-flex h-4 min-w-[18px] items-center justify-center rounded-full border border-border bg-background px-1 text-[10px] font-medium tabnum text-secondary">
            {items.length}
          </span>
        </div>
        {onStartAutoCountRoi && (
          <button
            type="button"
            onClick={onStartAutoCountRoi}
            aria-label="框选自动计数"
            title="框选 ROI 自动计数（H&E / IHC）"
            className={cn(ICON_BTN, "hover:text-primary")}
          >
            <ScanSearch size={12} strokeWidth={1.6} />
          </button>
        )}
        <button
          type="button"
          onClick={onToggleAllHidden}
          aria-label={allHidden ? "显示全部标注" : "隐藏全部标注"}
          aria-pressed={allHidden}
          title={allHidden ? "显示全部" : "隐藏全部"}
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
          aria-label="关闭标注面板"
          title="关闭"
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
            placeholder="搜索标注名称 / 数值…"
            aria-label="搜索标注"
            className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-7 text-xs text-foreground placeholder:text-tertiary transition-colors hover:border-border-hover focus:border-border-hover focus:outline-none focus-ring"
          />
          {query && (
            <button
              type="button"
              aria-label="清空搜索"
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
                {f.label}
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
              <span className="text-[11px] font-medium text-foreground">计数统计</span>
              <span className="text-[10px] text-tertiary">
                合计 <span className="font-medium tabnum text-foreground">{countTotal.toLocaleString()}</span>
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
                    {c.category || "未分类"}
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
            暂无标注
            <br />
            使用工具栏的测量或标注工具在切片上绘制
            {onStartAutoCountRoi && (
              <div className="mt-3 flex justify-center">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-[11px]"
                  leftIcon={<ScanSearch size={12} strokeWidth={1.6} />}
                  onClick={onStartAutoCountRoi}
                >
                  框选自动计数
                </Button>
              </div>
            )}
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-3 py-10 text-center text-[11px] text-tertiary">没有匹配的标注</div>
        ) : (
          <div className="space-y-1">
            {filtered.map((item) => {
              const meta = metaById.get(item.id) ?? getTypeMeta(item.type, item.category);
              const Icon = meta.icon;
              const selected = selectedId === item.id;
              const displayName = item.label?.trim() || item.text?.trim() || meta.label;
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
                        aria-label="修改颜色"
                        title="修改颜色"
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
                                  aria-label={`颜色 ${c}`}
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
                        placeholder="名称 / 备注"
                        aria-label="编辑标注名称"
                        className="h-6 min-w-0 flex-1 rounded-md border border-border-hover bg-background px-1.5 text-[11px] text-foreground focus:outline-none focus-ring"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => onSelect(item.id)}
                        onDoubleClick={() => startEdit(item)}
                        title={`${displayName}（双击重命名）`}
                        className="min-w-0 flex-1 cursor-pointer truncate rounded text-left text-[11px] font-medium text-foreground focus-ring"
                      >
                        {displayName}
                      </button>
                    )}

                    {!editing && (
                      <button
                        type="button"
                        aria-label="重命名"
                        title="重命名"
                        onClick={() => startEdit(item)}
                        className={ROW_ACTION}
                      >
                        <Pencil size={11} strokeWidth={1.5} />
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={item.hidden ? "显示标注" : "隐藏标注"}
                      title={item.hidden ? "显示标注" : "隐藏标注"}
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
                      aria-label="定位到标注"
                      title="定位到标注中心"
                      onClick={() => onJump(item.id)}
                      className={ROW_ACTION}
                    >
                      <Crosshair size={12} strokeWidth={1.5} />
                    </button>
                    <button
                      type="button"
                      aria-label="删除标注"
                      title="删除标注"
                      onClick={() => onDelete(item.id)}
                      className={cn(ROW_ACTION, "hover:bg-red-500/10 hover:text-red-500")}
                    >
                      <Trash2 size={12} strokeWidth={1.5} />
                    </button>
                  </div>

                  <div className="mt-1 flex items-center gap-1.5 pl-1">
                    <span className="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-surface-hover/60 px-1.5 py-0.5 text-[10px] text-secondary">
                      <Icon size={10} strokeWidth={1.6} style={{ color: item.color }} />
                      {meta.label}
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
              确定清空全部 {items.length} 条标注？
            </p>
            <p className="mt-0.5 text-[10px] text-tertiary">此操作不可撤销。</p>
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
                确认清空
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="h-7 flex-1 px-2 text-[11px]"
                onClick={() => setConfirmClear(false)}
              >
                取消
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
              title="导出为 CSV 表格（可用 Excel 打开）"
              onClick={onExportCsv}
            >
              导出 CSV
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 justify-start px-2 text-[11px]"
              leftIcon={<FileJson size={12} strokeWidth={1.5} />}
              title="导出为 GeoJSON"
              onClick={onExportGeoJson}
            >
              导出 GeoJSON
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 justify-start px-2 text-[11px]"
              leftIcon={<Upload size={12} strokeWidth={1.5} />}
              title="导入 GeoJSON"
              onClick={onImportGeoJson}
            >
              导入 GeoJSON
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 justify-start px-2 text-[11px] text-danger hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-500"
              leftIcon={<Trash2 size={12} strokeWidth={1.5} />}
              disabled={items.length === 0}
              title="清空全部标注"
              onClick={() => setConfirmClear(true)}
            >
              清空
            </Button>
          </div>
        )}
      </div>
    </aside>
  );
}
