import { useEffect, useRef, useState } from "react";
import {
  FlipHorizontal,
  FlipVertical,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
} from "lucide-react";
import { ADJUSTMENT_PRESETS } from "@/lib/imageAdjust";
import type { ImageAdjustments } from "@/lib/types";

interface Props {
  adjustments: ImageAdjustments;
  onChange: (adj: ImageAdjustments) => void;
  /** current view rotation in degrees */
  angle: number;
  flipX: boolean;
  flipY: boolean;
  onRotateBy: (deg: number) => void;
  onSetAngle: (deg: number) => void;
  onFlip: (axis: "x" | "y") => void;
  onResetTransform: () => void;
  onResetAll: () => void;
  className?: string;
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
      <span className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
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

function sameAdjustments(a: ImageAdjustments, b: ImageAdjustments) {
  return (
    Math.abs(a.brightness - b.brightness) < 1e-6 &&
    Math.abs(a.contrast - b.contrast) < 1e-6 &&
    Math.abs(a.gamma - b.gamma) < 1e-6 &&
    Math.abs(a.saturation - b.saturation) < 1e-6
  );
}

const smallBtn =
  "flex h-7 cursor-pointer items-center justify-center gap-1 rounded-md border px-2 text-[11px] transition-colors focus-ring";

/**
 * Image display adjustments + rotation/flip quick controls. One trigger button
 * opens a compact floating dark-glass panel.
 */
export function AdjustmentsPopover({
  adjustments,
  onChange,
  angle,
  flipX,
  flipY,
  onRotateBy,
  onSetAngle,
  onFlip,
  onResetTransform,
  onResetAll,
  className,
}: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const adj = adjustments;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const set = (patch: Partial<ImageAdjustments>) => onChange({ ...adj, ...patch });
  const degree = ((Math.round(angle) % 360) + 360) % 360;

  return (
    <div ref={rootRef} className={"relative " + (className ?? "")}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="图像显示与视图旋转"
        title="图像显示调整 / 旋转与翻转"
        className={
          "flex h-10 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-xs transition-colors focus-ring " +
          (open
            ? "border-primary bg-accent-dim text-primary"
            : "border-border bg-[color-mix(in_srgb,var(--bg-panel)_86%,transparent)] text-muted-foreground backdrop-blur-[12px] hover:border-border-hover hover:text-foreground")
        }
      >
        <SlidersHorizontal size={15} strokeWidth={1.6} />
        <span>调整</span>
        {(degree !== 0 || flipX || flipY) && (
          <span className="ml-0.5 h-1.5 w-1.5 rounded-full bg-primary" title="已应用视图变换" />
        )}
      </button>

      {open && (
        <div
          className="absolute right-0 top-[calc(100%+8px)] z-50 w-[304px] max-w-[calc(100vw-24px)] rounded-xl border border-border bg-[color-mix(in_srgb,var(--bg-panel)_94%,transparent)] p-3 text-foreground shadow-xl backdrop-blur-[16px]"
          role="dialog"
          aria-label="图像显示调整"
        >
          <div className="mb-2.5 flex items-center justify-between">
            <span className="text-[11px] font-medium uppercase tracking-[0.1em] text-tertiary">预设</span>
            <button
              type="button"
              onClick={onResetAll}
              className="cursor-pointer text-[11px] text-tertiary transition-colors hover:text-foreground"
            >
              全部重置
            </button>
          </div>
          <div className="mb-3 grid grid-cols-4 gap-1.5">
            {ADJUSTMENT_PRESETS.map((p) => {
              const active = sameAdjustments(adj, p.adjustments);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onChange({ ...p.adjustments })}
                  aria-pressed={active}
                  className={
                    smallBtn +
                    (active
                      ? " border-primary bg-accent-dim text-primary"
                      : " border-border bg-background text-muted-foreground hover:border-border-hover hover:text-foreground")
                  }
                >
                  {p.name}
                </button>
              );
            })}
          </div>

          <div className="space-y-2.5 border-t border-border pt-3">
            <SliderRow
              label="亮度"
              value={adj.brightness}
              min={50}
              max={150}
              step={1}
              format={(v) => `${Math.round(v)}%`}
              onChange={(v) => set({ brightness: v })}
            />
            <SliderRow
              label="对比度"
              value={adj.contrast}
              min={50}
              max={150}
              step={1}
              format={(v) => `${Math.round(v)}%`}
              onChange={(v) => set({ contrast: v })}
            />
            <SliderRow
              label="Gamma"
              value={adj.gamma}
              min={0.4}
              max={2.4}
              step={0.01}
              format={(v) => v.toFixed(2)}
              onChange={(v) => set({ gamma: v })}
            />
            <SliderRow
              label="饱和度"
              value={adj.saturation}
              min={0}
              max={200}
              step={1}
              format={(v) => `${Math.round(v)}%`}
              onChange={(v) => set({ saturation: v })}
            />
          </div>

          <div className="mt-3 border-t border-border pt-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-medium uppercase tracking-[0.1em] text-tertiary">
                旋转与翻转
              </span>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {degree}°{flipX ? " · 水平翻转" : ""}
                {flipY ? " · 垂直翻转" : ""}
              </span>
            </div>
            <div className="mb-2 grid grid-cols-4 gap-1.5">
              {[0, 90, 180, 270].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => onSetAngle(d)}
                  aria-pressed={degree === d}
                  className={
                    smallBtn +
                    (degree === d
                      ? " border-primary bg-accent-dim text-primary"
                      : " border-border bg-background text-muted-foreground hover:border-border-hover hover:text-foreground")
                  }
                >
                  {d}°
                </button>
              ))}
            </div>
            <div className="mb-2.5 grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onRotateBy(-90)}
                title="逆时针旋转 90°（[）"
                className={smallBtn + " border-border bg-background text-muted-foreground hover:border-border-hover hover:text-foreground"}
              >
                <RotateCcw size={13} strokeWidth={1.7} />
                旋转 −90°
              </button>
              <button
                type="button"
                onClick={() => onRotateBy(90)}
                title="顺时针旋转 90°（]）"
                className={smallBtn + " border-border bg-background text-muted-foreground hover:border-border-hover hover:text-foreground"}
              >
                <RotateCw size={13} strokeWidth={1.7} />
                旋转 +90°
              </button>
            </div>
            <label className="mb-2.5 block">
              <span className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
                <span>自由角度</span>
                <span className="font-mono text-[11px] tabular-nums text-foreground">{degree}°</span>
              </span>
              <input
                type="range"
                min={0}
                max={360}
                step={1}
                value={degree}
                onChange={(e) => onSetAngle(Number(e.target.value))}
                className="h-1.5 w-full cursor-pointer"
                style={{ accentColor: "var(--accent)" }}
              />
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onFlip("x")}
                aria-pressed={flipX}
                className={
                  smallBtn +
                  (flipX
                    ? " border-primary bg-accent-dim text-primary"
                    : " border-border bg-background text-muted-foreground hover:border-border-hover hover:text-foreground")
                }
              >
                <FlipHorizontal size={13} strokeWidth={1.7} />
                水平翻转
              </button>
              <button
                type="button"
                onClick={() => onFlip("y")}
                aria-pressed={flipY}
                className={
                  smallBtn +
                  (flipY
                    ? " border-primary bg-accent-dim text-primary"
                    : " border-border bg-background text-muted-foreground hover:border-border-hover hover:text-foreground")
                }
              >
                <FlipVertical size={13} strokeWidth={1.7} />
                垂直翻转
              </button>
            </div>
            <button
              type="button"
              onClick={onResetTransform}
              className={
                smallBtn +
                " mt-2 w-full border-border bg-background text-muted-foreground hover:border-border-hover hover:text-foreground"
              }
            >
              <RotateCcw size={13} strokeWidth={1.7} />
              重置视图变换
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
