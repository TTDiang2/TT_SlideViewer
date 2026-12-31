import {
  ArrowUpRight,
  Camera,
  Circle,
  Columns2,
  Hand,
  Hash,
  Maximize,
  Minus,
  MousePointerSquareDashed,
  MoveUpRight,
  Pencil,
  Pentagon,
  Plus,
  Ruler,
  Scan,
  ScanSearch,
  Spline,
  Square,
  Type,
} from "lucide-react";
import { DirectionalTooltip } from "@/components/ui/DirectionalTooltip";
import { PressButton } from "@/components/ui/PressButton";
import { OriginDropdown } from "@/components/ui/OriginDropdown";
import { cn } from "@/lib/utils";
import { COUNT_CATEGORIES, type CountCategory, type Tool } from "@/lib/types";
import {
  availableMagPresets,
  formatMagnification,
  magnificationToScale,
  scaleToMagnification,
} from "@/lib/magnification";
import { countCategoryLabel, useI18n } from "@/lib/i18n";

interface Props {
  tool: Tool;
  onTool: (t: Tool) => void;
  onZoom: (f: number) => void;
  onFit: () => void;
  onActual: () => void;
  onShot: (mode: "view" | "rect") => void;
  dual: boolean;
  onDual: () => void;
  busy: boolean;
  /** the scan records its scale; without it no distance can be given in µm */
  canMeasure: boolean;
  countCategory: CountCategory;
  onCountCategory: (c: CountCategory) => void;
  /** draw a ROI rectangle and immediately open auto cell counting */
  onStartAutoCountRoi?: () => void;
}

/** easyui PressButton squeezed into a compact toolbar toggle. */
function TB({
  label,
  active,
  onClick,
  children,
  disabled,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <DirectionalTooltip content={label} side="top" delayDuration={260}>
      <PressButton
        variant="ghost"
        aria-label={label}
        onClick={onClick}
        disabled={disabled}
        className={cn(
          "h-7 w-7 rounded-[7px] p-0 justify-center",
          active
            ? "bg-accent-dim text-primary hover:bg-accent-dim hover:text-primary"
            : "hover:bg-surface-hover",
          disabled && "opacity-35",
        )}
      >
        {children}
      </PressButton>
    </DirectionalTooltip>
  );
}

const Sep = () => <div className="mx-0.5 h-4 w-px bg-border" />;

export function ToolBar(props: Props) {
  const {
    tool,
    onTool,
    onZoom,
    onFit,
    onActual,
    onShot,
    dual,
    onDual,
    busy,
    canMeasure,
    countCategory,
    onCountCategory,
    onStartAutoCountRoi,
  } = props;
  const { t, locale } = useI18n();
  const catLabel = countCategoryLabel(locale, countCategory.name);

  const toggle = (x: Tool) => onTool(tool === x ? "pan" : x);

  return (
    <div className="pointer-events-none absolute bottom-4 left-1/2 z-30 flex -translate-x-1/2 flex-col items-center gap-1.5">
      {tool === "count" && (
        <div className="pointer-events-auto flex items-center gap-1 rounded-lg border border-border bg-[color-mix(in_srgb,var(--bg-panel)_88%,transparent)] px-1.5 py-1 shadow-sm backdrop-blur-[12px]">
          <span className="px-1 text-[10px] uppercase tracking-[0.08em] text-tertiary">{t("tool.countCategory")}</span>
          {COUNT_CATEGORIES.map((c) => {
            const active = countCategory.name === c.name;
            const label = countCategoryLabel(locale, c.name);
            return (
              <button
                key={c.name}
                type="button"
                aria-pressed={active}
                title={t("tool.countTitle", { cat: label })}
                onClick={() => onCountCategory(c)}
                className={cn(
                  "flex h-6 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-[11px] transition-colors focus-ring",
                  active
                    ? "border-[color-mix(in_srgb,var(--accent)_50%,transparent)] bg-accent-dim text-foreground"
                    : "border-border bg-background text-secondary hover:border-border-hover hover:text-foreground",
                )}
              >
                <span
                  className="h-2.5 w-2.5 rounded-full border border-black/15"
                  style={{ background: c.color }}
                />
                {label}
              </button>
            );
          })}
          {onStartAutoCountRoi && (
            <>
              <div className="mx-0.5 h-4 w-px bg-border" />
              <button
                type="button"
                onClick={onStartAutoCountRoi}
                title={t("tool.autoCountTitle")}
                className="flex h-6 cursor-pointer items-center gap-1 rounded-md border border-[color-mix(in_srgb,var(--accent)_50%,transparent)] bg-accent-dim px-2 text-[11px] font-medium text-primary transition-colors hover:bg-accent-dim focus-ring"
              >
                <ScanSearch size={12} strokeWidth={1.8} />
                {t("tool.autoCount")}
              </button>
            </>
          )}
        </div>
      )}

      <div className="toolbar-float pointer-events-auto flex items-center gap-0.5 px-1.5 py-1">
        <TB label={t("tool.zoomOut")} onClick={() => onZoom(1 / 1.35)}>
          <Minus size={15} strokeWidth={1.5} />
        </TB>
        <TB label={t("tool.zoomIn")} onClick={() => onZoom(1.35)}>
          <Plus size={15} strokeWidth={1.5} />
        </TB>
        <TB label={t("tool.fit")} onClick={onFit}>
          <Scan size={15} strokeWidth={1.5} />
        </TB>
        <TB label={t("tool.actual")} onClick={onActual}>
          <Maximize size={14} strokeWidth={1.5} />
        </TB>
        <Sep />
        <TB label={t("tool.pan")} active={tool === "pan"} onClick={() => onTool("pan")}>
          <Hand size={15} strokeWidth={1.5} />
        </TB>
        <TB
          label={!canMeasure ? t("tool.measureDisabled") : t("tool.measure")}
          active={tool === "measure"}
          disabled={!canMeasure}
          onClick={() => toggle("measure")}
        >
          <Ruler size={15} strokeWidth={1.5} />
        </TB>
        <Sep />
        <TB label={t("tool.polygon")} active={tool === "polygon"} onClick={() => toggle("polygon")}>
          <Pentagon size={15} strokeWidth={1.5} />
        </TB>
        <TB label={t("tool.ellipse")} active={tool === "ellipse"} onClick={() => toggle("ellipse")}>
          <Circle size={15} strokeWidth={1.5} />
        </TB>
        <TB label={t("tool.polyline")} active={tool === "polyline"} onClick={() => toggle("polyline")}>
          <Spline size={15} strokeWidth={1.5} />
        </TB>
        <TB label={t("tool.angle")} active={tool === "angle"} onClick={() => toggle("angle")}>
          <MoveUpRight size={15} strokeWidth={1.5} />
        </TB>
        <TB label={t("tool.count", { cat: catLabel })} active={tool === "count"} onClick={() => toggle("count")}>
          <Hash size={15} strokeWidth={1.5} />
        </TB>
        <Sep />
        <TB label={t("tool.rect")} active={tool === "rect"} onClick={() => toggle("rect")}>
          <Square size={14} strokeWidth={1.5} />
        </TB>
        <TB label={t("tool.arrow")} active={tool === "arrow"} onClick={() => toggle("arrow")}>
          <ArrowUpRight size={15} strokeWidth={1.5} />
        </TB>
        <TB label={t("tool.freehand")} active={tool === "freehand"} onClick={() => toggle("freehand")}>
          <Pencil size={14} strokeWidth={1.5} />
        </TB>
        <TB label={t("tool.text")} active={tool === "text"} onClick={() => toggle("text")}>
          <Type size={14} strokeWidth={1.5} />
        </TB>
        <Sep />
        <DirectionalTooltip content={t("tool.export")} side="top" delayDuration={260}>
          <OriginDropdown
            side="top"
            hideChevron
            triggerClassName={cn(
              "inline-flex h-7 w-7 items-center justify-center rounded-[7px] border border-transparent cursor-pointer",
              "text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground focus-ring",
              busy && "pointer-events-none opacity-35",
            )}
            trigger={<Camera size={15} strokeWidth={1.5} />}
            items={[
              {
                id: "view",
                label: t("tool.exportMenu"),
                icon: <Camera size={14} strokeWidth={1.5} />,
                onSelect: () => onShot("view"),
              },
              {
                id: "rect",
                label: t("tool.exportRect"),
                icon: <MousePointerSquareDashed size={14} strokeWidth={1.5} />,
                onSelect: () => onShot("rect"),
              },
            ]}
          />
        </DirectionalTooltip>
        <TB label={t("tool.dual")} active={dual} onClick={onDual}>
          <Columns2 size={15} strokeWidth={1.5} />
        </TB>
      </div>
    </div>
  );
}

/* ----------------------------------------------------- magnification presets */

export interface MagPresetBarProps {
  objectivePower: number;
  scale: number;
  onZoomToScale: (scale: number) => void;
  onFit: () => void;
  onActual: () => void;
  onZoom: (factor: number) => void;
}

const MAG_BTN =
  "h-6 min-w-[32px] cursor-pointer rounded-md border border-transparent px-1.5 text-[10.5px] tabnum text-secondary transition-colors hover:bg-surface-hover hover:text-foreground focus-ring";
const MAG_ACTIVE =
  "border-[color-mix(in_srgb,var(--accent)_50%,transparent)] bg-accent-dim text-primary hover:bg-accent-dim hover:text-primary";

/** Floating objective-magnification pills; degrades to fit / 1:1 / ± when uncalibrated. */
export function MagPresetBar({
  objectivePower,
  scale,
  onZoomToScale,
  onFit,
  onActual,
  onZoom,
}: MagPresetBarProps) {
  const { t } = useI18n();
  const calibrated = objectivePower > 0;
  const presets = calibrated ? availableMagPresets(objectivePower) : [];
  const mag = calibrated ? scaleToMagnification(scale, objectivePower) : 0;
  let activePreset: number | null = null;
  let bestDiff = Infinity;
  for (const m of presets) {
    const diff = Math.abs(m - mag);
    if (diff < bestDiff) {
      bestDiff = diff;
      activePreset = m;
    }
  }
  return (
    <div className="pointer-events-auto inline-flex items-center gap-0.5 rounded-lg border border-border bg-[color-mix(in_srgb,var(--bg-panel)_88%,transparent)] px-1 py-1 shadow-sm backdrop-blur-[12px]">
      <span className="px-1 text-[10px] uppercase tracking-[0.08em] text-tertiary">{t("tool.mag")}</span>
      {calibrated &&
        presets.map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={activePreset === m}
            title={t("tool.magTitle", { m })}
            onClick={() => onZoomToScale(magnificationToScale(m, objectivePower))}
            className={cn(MAG_BTN, activePreset === m && MAG_ACTIVE)}
          >
            {m}×
          </button>
        ))}
      {calibrated && <div className="mx-0.5 h-4 w-px bg-border" />}
      <button type="button" className={MAG_BTN} title={t("tool.fit")} onClick={onFit}>
        {t("tool.fitShort")}
      </button>
      <button type="button" className={MAG_BTN} title={t("tool.actualTitle")} onClick={onActual}>
        1:1
      </button>
      {!calibrated && (
        <>
          <button type="button" className={MAG_BTN} title={t("tool.zoomOut")} onClick={() => onZoom(1 / 1.35)}>
            −
          </button>
          <button type="button" className={MAG_BTN} title={t("tool.zoomIn")} onClick={() => onZoom(1.35)}>
            +
          </button>
        </>
      )}
      {calibrated && (
        <span className="px-1 text-[10px] tabnum text-tertiary" title={t("tool.currentMag")}>
          {formatMagnification(scale, objectivePower)}
        </span>
      )}
    </div>
  );
}
