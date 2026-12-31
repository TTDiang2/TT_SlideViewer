import { useEffect, useMemo, useState } from "react";
import {
  Box,
  ClipboardCopy,
  Download,
  Save,
  Scan,
  TriangleAlert,
} from "lucide-react";
import { MorphingDialog } from "@/components/ui/MorphingDialog";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Form";
import type { SlideInfo } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n";

export interface ExportOptions {
  scope: "view" | "marquee";
  targetLevel: number;
  format: "png" | "jpeg";
  includeOverlays: boolean;
  includeScaleBar: boolean;
  action: "save" | "clipboard";
}

export interface ExportDialogProps {
  open: boolean;
  onClose: () => void;
  info: SlideInfo | null;
  currentLevel: number;
  currentScale: number;
  hasMarquee: boolean;
  /** Approximate layer-0 width & height of the region to be exported */
  regionL0: { w: number; h: number } | null;
  /** scope preselected when the dialog opens (e.g. after a marquee drag) */
  initialScope?: "view" | "marquee";
  /** live layer-0 size of the current view */
  viewRegionL0?: { w: number; h: number } | null;
  /** layer-0 size of the active marquee rect */
  marqueeRegionL0?: { w: number; h: number } | null;
  busy: boolean;
  onExport: (options: ExportOptions) => void;
}

/** Backend refuses exports larger than this many pixels. */
const MAX_EXPORT_PIXELS = 25_000_000;

function formatMagnification(objectivePower: number, downsample: number, unknown: string): string {
  if (!(objectivePower > 0)) return unknown;
  const ds = downsample > 0 ? downsample : 1;
  const value = objectivePower / ds;
  const rounded = value >= 1 ? Number(value.toFixed(1)) : Number(value.toFixed(2));
  return `${rounded}×`;
}

function formatMpp(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return "—";
  return String(Number(v.toFixed(4)));
}

function formatDownsample(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return "—";
  return Number(v.toFixed(3)).toLocaleString("en-US");
}

function formatScale(s: number): string {
  if (!Number.isFinite(s) || s <= 0) return "—";
  return `${Number(s.toFixed(2))}×`;
}

function outputSize(
  regionL0: { w: number; h: number } | null,
  downsample: number,
): { w: number; h: number } | null {
  if (!regionL0) return null;
  const ds = downsample > 0 ? downsample : 1;
  const w = regionL0.w > 0 ? Math.max(1, Math.round(regionL0.w / ds)) : 0;
  const h = regionL0.h > 0 ? Math.max(1, Math.round(regionL0.h / ds)) : 0;
  return { w, h };
}

function optionCardClass(selected: boolean, disabled = false): string {
  return cn(
    "flex flex-col rounded-xl border px-3 py-2 text-left transition-colors focus-ring",
    selected
      ? "border-primary bg-accent-dim"
      : "border-border bg-background hover:border-border-hover",
    disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer",
  );
}

function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <h4 className="text-[11px] font-medium uppercase tracking-[0.1em] text-tertiary">{title}</h4>
        {hint && <span className="text-[10.5px] tabnum text-tertiary">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

export function ExportDialog({
  open,
  onClose,
  info,
  currentLevel,
  currentScale,
  hasMarquee,
  regionL0,
  initialScope = "view",
  viewRegionL0 = null,
  marqueeRegionL0 = null,
  busy,
  onExport,
}: ExportDialogProps) {
  const { t, L } = useI18n();
  const [scope, setScope] = useState<"view" | "marquee">("view");
  const [targetLevel, setTargetLevel] = useState<number>(0);
  const [format, setFormat] = useState<"png" | "jpeg">("png");
  const [includeOverlays, setIncludeOverlays] = useState(true);
  const [includeScaleBar, setIncludeScaleBar] = useState(true);
  const [pendingAction, setPendingAction] = useState<"save" | "clipboard" | null>(null);

  // Reset to sensible defaults each time the dialog opens (or switches slide).
  useEffect(() => {
    if (!open) return;
    setScope(initialScope === "marquee" && hasMarquee ? "marquee" : "view");
    setFormat("png");
    setIncludeOverlays(true);
    const scaleAvailable = !!info && info.mpp > 0;
    setIncludeScaleBar(scaleAvailable);
    setPendingAction(null);
    if (info && info.levels.length > 0) {
      const exact = info.levels.find((l) => l.level === currentLevel);
      const nearest =
        exact ??
        info.levels.reduce(
          (best, lv) =>
            Math.abs(lv.level - currentLevel) < Math.abs(best.level - currentLevel) ? lv : best,
          info.levels[0],
        );
      setTargetLevel(nearest.level);
    } else {
      setTargetLevel(currentLevel);
    }
    // `info` identity may change per render; id + currentLevel are the real inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, info?.id, currentLevel, initialScope]);

  // A marquee scope cannot remain selected once the marquee disappears.
  useEffect(() => {
    if (!hasMarquee && scope === "marquee") setScope("view");
  }, [hasMarquee, scope]);

  const levels = info?.levels ?? [];

  const activeLevel = useMemo(() => {
    if (levels.length === 0) return null;
    return levels.find((l) => l.level === targetLevel) ?? levels[0];
  }, [levels, targetLevel]);

  const scaleAvailable = !!info && info.mpp > 0;
  const activeDownsample =
    activeLevel && activeLevel.downsample > 0 ? activeLevel.downsample : 1;
  const activeRegion =
    scope === "marquee" ? (marqueeRegionL0 ?? regionL0) : (viewRegionL0 ?? regionL0);
  const size = outputSize(activeRegion, activeDownsample);
  const pixels = size ? size.w * size.h : 0;
  const overCap = pixels > MAX_EXPORT_PIXELS;

  const baseDisabled = !info || !activeLevel || busy || overCap;
  const clipboardDisabled = baseDisabled || format !== "png";

  const emit = (action: "save" | "clipboard") => {
    if (!info || !activeLevel || busy || overCap) return;
    if (action === "clipboard" && format !== "png") return;
    setPendingAction(action);
    onExport({
      scope,
      targetLevel: activeLevel.level,
      format,
      includeOverlays,
      includeScaleBar: scaleAvailable && includeScaleBar,
      action,
    });
  };

  return (
    <MorphingDialog
      open={open}
      onClose={onClose}
      title={t("export.title")}
      subtitle={t("export.subtitle", { level: currentLevel, scale: formatScale(currentScale) })}
      icon={<Download size={16} strokeWidth={1.5} />}
      widthClass="max-w-[560px]"
      bodyClassName="px-5 py-4"
      footer={
        <div className="flex w-full items-center gap-2">
          <div className="mr-auto flex min-w-0 items-center gap-1.5 text-[10.5px] text-tertiary">
            {format === "jpeg" && <span className="truncate">{t("export.busyHint")}</span>}
            {overCap && (
              <span className="truncate text-red-600 dark:text-red-400">{t("export.overPixels")}</span>
            )}
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={clipboardDisabled}
            isLoading={busy && pendingAction === "clipboard"}
            leftIcon={<ClipboardCopy size={13} strokeWidth={1.5} />}
            onClick={() => emit("clipboard")}
            title={format !== "png" ? t("export.clipboardPngOnly") : t("export.clipboardTitle")}
          >
            {t("export.clipboard")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={baseDisabled}
            isLoading={busy && pendingAction === "save"}
            leftIcon={<Save size={13} strokeWidth={1.5} />}
            onClick={() => emit("save")}
          >
            {t("export.save")}
          </Button>
        </div>
      }
    >
      {!info ? (
        <div className="py-10 text-center text-xs text-tertiary">{t("export.notSelected")}</div>
      ) : (
        <div className="space-y-4">
          <Section title={t("export.scope")}>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={scope === "view"}
                onClick={() => setScope("view")}
                className={optionCardClass(scope === "view")}
              >
                <span
                  className={cn(
                    "flex items-center gap-1.5 text-xs font-medium",
                    scope === "view" ? "text-primary" : "text-foreground",
                  )}
                >
                  <Scan size={13} strokeWidth={1.5} />
                  {t("export.scope.view")}
                </span>
                <span className="mt-0.5 text-[10.5px] leading-snug text-tertiary">
                  {t("export.scope.viewDesc")}
                </span>
              </button>
              <button
                type="button"
                aria-pressed={scope === "marquee"}
                disabled={!hasMarquee}
                onClick={() => hasMarquee && setScope("marquee")}
                className={optionCardClass(scope === "marquee", !hasMarquee)}
              >
                <span
                  className={cn(
                    "flex items-center gap-1.5 text-xs font-medium",
                    scope === "marquee" ? "text-primary" : "text-foreground",
                  )}
                >
                  <Box size={13} strokeWidth={1.5} />
                  {t("export.scope.marquee")}
                </span>
                <span className="mt-0.5 text-[10.5px] leading-snug text-tertiary">
                  {hasMarquee ? t("export.scope.marqueeOn") : t("export.scope.marqueeOff")}
                </span>
              </button>
            </div>
            <p className="mt-1.5 text-[10.5px] leading-relaxed text-tertiary">
              {L("提示：按 ", "Tip: press ")}
              <kbd className="rounded border border-border bg-background px-1 py-0.5 font-mono text-[10px] text-secondary">
                Shift+{L("拖拽", "drag")}
              </kbd>{" "}
              {t("export.scopeHint")}
              {hasMarquee ? t("export.tipAfterOn") : t("export.tipAfterOff")}
            </p>
          </Section>

          <Section title={t("export.level")} hint={t("export.currentView", { level: currentLevel })}>
            <div className="max-h-56 space-y-1 overflow-y-auto pr-0.5">
              {levels.map((lv) => {
                const ds = lv.downsample > 0 ? lv.downsample : 1;
                const lvSize = outputSize(activeRegion, ds);
                const lvPixels = lvSize ? lvSize.w * lvSize.h : 0;
                const lvOver = lvPixels > MAX_EXPORT_PIXELS;
                const selected = activeLevel?.level === lv.level;
                const original = lv.level === 0 || ds <= 1.0001;
                const mag = formatMagnification(info.objective_power, ds, t("export.unknownMag"));
                return (
                  <button
                    key={lv.level}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setTargetLevel(lv.level)}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors focus-ring",
                      selected
                        ? "border-primary bg-accent-dim"
                        : "border-border bg-background hover:border-border-hover",
                    )}
                  >
                    <span
                      className={cn(
                        "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border",
                        selected ? "border-primary" : "border-border-hover",
                      )}
                    >
                      {selected && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            "text-xs font-medium tabnum",
                            selected ? "text-primary" : "text-foreground",
                          )}
                        >
                          {`L${lv.level} · ${mag}${original ? ` (${t("export.original")})` : ""}`}
                        </span>
                        {lv.level === currentLevel && (
                          <span className="rounded bg-surface-hover px-1.5 py-0.5 text-[9.5px] text-secondary">
                            {t("export.current")}
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 block text-[10.5px] tabnum text-tertiary">
                        {t("export.downsample", {
                          ds: formatDownsample(ds),
                          mpp: formatMpp(lv.mpp),
                        })}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span
                        className={cn(
                          "block text-[11px] font-medium tabnum",
                          lvOver
                            ? "text-red-600 dark:text-red-400"
                            : selected
                              ? "text-primary"
                              : "text-secondary",
                        )}
                      >
                        {lvSize
                          ? `${lvSize.w.toLocaleString("en-US")} × ${lvSize.h.toLocaleString("en-US")} px`
                          : "— × — px"}
                      </span>
                      {lvOver && (
                        <span className="mt-0.5 block text-[10px] text-red-600 dark:text-red-400">
                          {t("export.overLimit")}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
            <div
              className={cn(
                "mt-1.5 text-right text-[10.5px] tabnum",
                overCap ? "text-red-600 dark:text-red-400" : "text-tertiary",
              )}
            >
              {size
                ? t("export.expectedSize", {
                    w: size.w.toLocaleString("en-US"),
                    h: size.h.toLocaleString("en-US"),
                    pixels: pixels.toLocaleString("en-US"),
                  })
                : t("export.sizeUnknown")}
            </div>
          </Section>

          <Section title={t("export.format")}>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={format === "png"}
                onClick={() => setFormat("png")}
                className={optionCardClass(format === "png")}
              >
                <span
                  className={cn(
                    "text-xs font-medium",
                    format === "png" ? "text-primary" : "text-foreground",
                  )}
                >
                  {t("export.png")}
                </span>
                <span className="mt-0.5 text-[10.5px] leading-snug text-tertiary">
                  {t("export.pngDesc")}
                </span>
              </button>
              <button
                type="button"
                aria-pressed={format === "jpeg"}
                onClick={() => setFormat("jpeg")}
                className={optionCardClass(format === "jpeg")}
              >
                <span
                  className={cn(
                    "text-xs font-medium",
                    format === "jpeg" ? "text-primary" : "text-foreground",
                  )}
                >
                  {t("export.jpeg")}
                </span>
                <span className="mt-0.5 text-[10.5px] leading-snug text-tertiary">
                  {t("export.jpegDesc")}
                </span>
              </button>
            </div>
          </Section>

          <Section title={t("export.overlays")}>
            <div className="space-y-2 rounded-xl border border-border bg-background px-3 py-2.5">
              <Checkbox
                label={t("export.overlayAnnotations")}
                checked={includeOverlays}
                onChange={(e) => setIncludeOverlays(e.target.checked)}
              />
              <Checkbox
                label={t("export.overlayScaleBar")}
                checked={scaleAvailable && includeScaleBar}
                disabled={!scaleAvailable}
                description={scaleAvailable ? undefined : t("export.overlayScaleBarOff")}
                onChange={(e) => setIncludeScaleBar(e.target.checked)}
              />
            </div>
          </Section>

          {overCap && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-[11px] leading-relaxed text-red-600 dark:text-red-400"
            >
              <TriangleAlert size={14} strokeWidth={1.6} className="mt-0.5 shrink-0" />
              <span>{t("export.overCap", { max: L("2500 万", "25M") })}</span>
            </div>
          )}
        </div>
      )}
    </MorphingDialog>
  );
}
