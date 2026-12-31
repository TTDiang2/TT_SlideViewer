import { Loader2, RotateCcw, ScanSearch, X } from "lucide-react";
import type { CellDetectParams, CellDetectResult } from "@/lib/ipc";
import { formatArea } from "@/lib/geometry";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n";

export type AutoCountParams = Omit<CellDetectParams, "polygon">;

export interface AutoCountPanelProps {
  open: boolean;
  roiLabel: string;
  loading: boolean;
  error: string | null;
  params: AutoCountParams;
  result: CellDetectResult | null;
  onChangeParams: (next: AutoCountParams) => void;
  onResetParams: () => void;
  onApply: () => void;
  onClose: () => void;
}

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}

function SliderRow({ label, value, min, max, step, format, onChange }: SliderRowProps) {
  return (
    <label className="block">
      <span className="mb-1 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>{label}</span>
        <span className="font-mono text-[11px] tabular-nums text-foreground">{format(value)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1.5 w-full cursor-pointer"
        style={{ accentColor: "var(--accent)" }}
      />
    </label>
  );
}

const SEG_BTN =
  "h-7 flex-1 cursor-pointer rounded-md border px-2 text-[11px] font-medium transition-colors focus-ring";
const FOOT_BTN =
  "flex h-8 cursor-pointer items-center justify-center gap-1 rounded-md border border-border bg-background px-2.5 text-[11px] text-muted-foreground transition-colors hover:border-border-hover hover:text-foreground focus-ring";
const FOOT_PRIMARY =
  "flex h-8 flex-1 cursor-pointer items-center justify-center gap-1 rounded-md border border-transparent bg-[var(--text-primary)] px-3 text-[11px] font-medium text-[var(--bg)] transition-opacity hover:opacity-90 focus-ring disabled:pointer-events-none disabled:opacity-30";

/**
 * Floating ROI auto-counting panel: stain / parameter controls with a live
 * summary and one-click adopt into the annotation store.
 */
export function AutoCountPanel({
  open,
  roiLabel,
  loading,
  error,
  params,
  result,
  onChangeParams,
  onResetParams,
  onApply,
  onClose,
}: AutoCountPanelProps) {
  const { t } = useI18n();
  if (!open) return null;

  const set = (patch: Partial<AutoCountParams>) => onChangeParams({ ...params, ...patch });
  const isIhc = params.stain === "hdab";
  const total = result?.total ?? 0;
  const positivePct = result && result.total > 0 ? (result.positive / result.total) * 100 : 0;
  const negativePct = result && result.total > 0 ? (result.negative / result.total) * 100 : 0;

  const setMinDiameter = (v: number) => {
    const min = Math.min(15, Math.max(1.5, Math.round(v * 10) / 10));
    const max = Math.max(params.max_diameter_um, min + 1);
    onChangeParams({ ...params, min_diameter_um: min, max_diameter_um: Math.min(40, max) });
  };
  const setMaxDiameter = (v: number) => {
    const max = Math.min(40, Math.max(6, Math.round(v)));
    const min = Math.max(1.5, Math.min(params.min_diameter_um, max - 1));
    onChangeParams({ ...params, max_diameter_um: max, min_diameter_um: min });
  };

  return (
    <aside
      className="absolute right-3 top-14 z-30 flex max-h-[calc(100%-76px)] w-[300px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-xl border border-border bg-[color-mix(in_srgb,var(--bg-panel)_94%,transparent)] text-foreground shadow-xl backdrop-blur-[16px]"
      role="dialog"
      aria-label={t("autocount.title")}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2.5">
        <ScanSearch size={14} strokeWidth={1.7} className="shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-foreground">{t("autocount.title")}</div>
          <div className="truncate text-[10.5px] text-tertiary">{roiLabel || t("autocount.roi")}</div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("autocount.closeAria")}
          title={t("autocount.closeTitle")}
          className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-tertiary transition-colors hover:bg-surface-hover hover:text-foreground focus-ring"
        >
          <X size={13} strokeWidth={1.7} />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
        {/* Stain mode */}
        <div className="flex gap-1 rounded-lg border border-border bg-background p-0.5">
          <button
            type="button"
            aria-pressed={!isIhc}
            onClick={() => set({ stain: "he" })}
            className={cn(
              SEG_BTN,
              !isIhc
                ? "border-[color-mix(in_srgb,var(--accent)_50%,transparent)] bg-accent-dim text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t("autocount.he")}
          </button>
          <button
            type="button"
            aria-pressed={isIhc}
            onClick={() => set({ stain: "hdab" })}
            className={cn(
              SEG_BTN,
              isIhc
                ? "border-[color-mix(in_srgb,var(--accent)_50%,transparent)] bg-accent-dim text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t("autocount.ihc")}
          </button>
        </div>

        {/* Live summary */}
        <div className="rounded-lg border border-border bg-background/70 p-2.5">
          <div className="flex items-end justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] font-medium uppercase tracking-[0.08em] text-tertiary">
                {t("autocount.detected")}
              </div>
              <div className="font-mono text-2xl font-semibold leading-tight tabular-nums text-foreground">
                {result ? result.total.toLocaleString() : "—"}
              </div>
            </div>
            {loading && (
              <Loader2
                size={15}
                strokeWidth={2}
                className="mb-1 animate-spin text-tertiary"
                aria-label={t("autocount.analyzing")}
              />
            )}
          </div>

          {result && (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
              {result.area_um2 > 0 && (
                <span>
                  {t("autocount.area")}{" "}
                  <span className="font-mono tabular-nums text-foreground">
                    {formatArea(result.area_um2)}
                  </span>
                </span>
              )}
              <span>
                {t("autocount.density")}{" "}
                <span className="font-mono tabular-nums text-foreground">
                  {Math.round(result.density_per_mm2).toLocaleString()} /mm²
                </span>
              </span>
              <span className="text-tertiary">
                {t("autocount.elapsed")}{" "}
                <span className="font-mono tabular-nums">{result.elapsed_ms} ms</span>
              </span>
            </div>
          )}

          {loading && !result && (
            <div className="mt-1.5 text-[11px] text-tertiary">{t("autocount.analyzingRoi")}</div>
          )}

          {error && (
            <div className="mt-2 break-all rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-[11px] leading-snug text-red-500">
              {error}
            </div>
          )}

          {isIhc && result && (
            <div className="mt-2.5 border-t border-border pt-2">
              <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-border">
                <div style={{ width: `${positivePct}%`, background: "#ef4444" }} />
                <div style={{ width: `${negativePct}%`, background: "#3b82f6" }} />
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
                <span className="flex items-center gap-1 text-muted-foreground">
                  <span className="h-2 w-2 rounded-full" style={{ background: "#ef4444" }} />
                  {t("autocount.positive")}{" "}
                  <span className="font-mono tabular-nums text-foreground">{result.positive}</span>
                </span>
                <span className="flex items-center gap-1 text-muted-foreground">
                  <span className="h-2 w-2 rounded-full" style={{ background: "#3b82f6" }} />
                  {t("autocount.negative")}{" "}
                  <span className="font-mono tabular-nums text-foreground">{result.negative}</span>
                </span>
                <span className="text-tertiary">
                  {t("autocount.positiveRate")}{" "}
                  <span className="font-mono tabular-nums text-foreground">
                    {result.positive_rate.toFixed(1)}%
                  </span>
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Parameters */}
        <div className="space-y-2.5 border-t border-border pt-2.5">
          <SliderRow
            label={t("autocount.sensitivity")}
            value={params.sensitivity}
            min={0}
            max={1}
            step={0.02}
            format={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => set({ sensitivity: v })}
          />
          <SliderRow
            label={t("autocount.minDiameter")}
            value={params.min_diameter_um}
            min={1.5}
            max={15}
            step={0.5}
            format={(v) => `${v.toFixed(1)} µm`}
            onChange={setMinDiameter}
          />
          <SliderRow
            label={t("autocount.maxDiameter")}
            value={params.max_diameter_um}
            min={6}
            max={40}
            step={1}
            format={(v) => `${v.toFixed(1)} µm`}
            onChange={setMaxDiameter}
          />
          <SliderRow
            label={t("autocount.split")}
            value={params.split_strength}
            min={0}
            max={1}
            step={0.05}
            format={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => set({ split_strength: v })}
          />
          {isIhc && (
            <SliderRow
              label={t("autocount.dabThreshold")}
              value={params.dab_threshold ?? 0.35}
              min={0}
              max={1}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => set({ dab_threshold: v })}
            />
          )}
        </div>

        <p className="text-[10px] leading-relaxed text-tertiary">{t("autocount.hint")}</p>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 border-t border-border p-2.5">
        <button
          type="button"
          onClick={onResetParams}
          title={t("autocount.resetTitle")}
          className={FOOT_BTN}
        >
          <RotateCcw size={11} strokeWidth={1.7} />
          {t("autocount.reset")}
        </button>
        <button type="button" onClick={onClose} className={FOOT_BTN}>
          {t("common.cancel")}
        </button>
        <button
          type="button"
          onClick={onApply}
          disabled={loading || !result || total === 0}
          className={FOOT_PRIMARY}
        >
          {t("autocount.apply", { total })}
        </button>
      </div>
    </aside>
  );
}
