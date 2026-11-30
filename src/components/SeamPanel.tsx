import { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Crosshair,
  Loader2,
  Redo2,
  Scissors,
  Undo2,
  Wand2,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { PressButton } from "@/components/ui/PressButton";
import { StretchSwitch } from "@/components/ui/StretchSwitch";
import { DirectionalTooltip } from "@/components/ui/DirectionalTooltip";
import { formatUm } from "@/lib/coords";
import type { SeamTable } from "@/lib/seam";
import { cn } from "@/lib/utils";

interface Props {
  open: boolean;
  onClose: () => void;
  enabled: boolean;
  onToggle: (v: boolean) => void;
  level: number;
  /** layer-0 um per pixel; the table is keyed in layer-0 tiles */
  mpp: number;
  measuredLevel: number | null;
  table: SeamTable | null;
  /** background measurement of the current slide is running */
  analyzing: boolean;
  busy: boolean;
  /** re-measure the current slide */
  onDetect: () => void;
  /** stop correcting the current slide (until it is measured again) */
  onClear: () => void;
  onDrop: (axis: "row" | "col", index: number) => void;
  onApplyAll: () => void;
  allProgress: string | null;
  slideCount: number;
  picking: boolean;
  onTogglePick: () => void;
  /** app-wide undo / redo (annotations and stitch changes share one history) */
  canUndo: boolean;
  onUndo: () => void;
  canRedo: boolean;
  onRedo: () => void;
}

/**
 * Seam-correction panel.
 *
 * The correction runs by itself: a MIRAX scan stores overlapping *camera
 * photos* cut into non-overlapping tiles, so only every `divisions`-th tile
 * boundary can repeat content, and Slidedat.ini says how many.  This panel is
 * therefore not a workflow - it is the audit trail and the kill switch.
 */
export function SeamPanel(props: Props) {
  const {
    open, onClose, enabled, onToggle, level, mpp, measuredLevel, table, analyzing, busy, onDetect,
    onClear, onDrop, onApplyAll, allProgress, slideCount, picking, onTogglePick, canUndo, onUndo, canRedo, onRedo,
  } = props;
  const [expanded, setExpanded] = useState(false);

  const rows = useMemo(
    () => Object.entries(table?.rows0 ?? {}).map(([k, v]) => [Number(k), v] as const).sort((a, b) => a[0] - b[0]),
    [table],
  );
  const cols = useMemo(
    () => Object.entries(table?.cols0 ?? {}).map(([k, v]) => [Number(k), v] as const).sort((a, b) => a[0] - b[0]),
    [table],
  );
  const total = rows.length + cols.length;
  const divisions = table?.divisions ?? 0;
  const cleared = !!table?.cleared;
  const manual = useMemo(
    () => new Set([...(table?.manual_rows0 ?? []), ...(table?.manual_cols0 ?? [])]),
    [table],
  );

  if (!open) return null;

  const entry = (axis: "row" | "col", k: number, v: number) => (
    <div
      key={`${axis}${k}`}
      className="group flex items-center gap-2 border-b border-border/50 px-2 py-[5px] text-[11px] last:border-b-0 hover:bg-surface-hover"
    >
      <span className="w-6 shrink-0 text-tertiary">{axis === "row" ? "行" : "列"}</span>
      <span className="tabnum w-9 shrink-0 font-medium">{k}</span>
      <span className="tabnum whitespace-nowrap text-muted-foreground">
        收 {v} px
        {mpp > 0 && <span className="text-tertiary"> · {formatUm(v * mpp)}</span>}
      </span>
      {manual.has(k) && (
        <span className="rounded bg-accent-dim px-1 text-[9.5px] leading-[14px] text-primary">手动</span>
      )}
      <div className="flex-1" />
      <DirectionalTooltip content="取消这一处" side="left">
        <PressButton
          variant="ghost"
          onClick={() => onDrop(axis, k)}
          className="h-5 w-5 rounded p-0 opacity-0 group-hover:opacity-100"
        >
          <X size={11} strokeWidth={2} />
        </PressButton>
      </DirectionalTooltip>
    </div>
  );

  return (
    // Bounded to the viewer area and scrolling as a whole: expanded details
    // used to push the actions at the bottom out of the window.
    <div className="absolute right-3 top-14 z-30 max-h-[calc(100%-4.5rem)] w-[312px] overflow-y-auto rounded-xl border border-border bg-surface-raised shadow-[0_18px_50px_-12px_rgba(0,0,0,.45)] backdrop-blur-[14px]">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Scissors size={14} strokeWidth={1.6} className="text-primary" />
        <div className="text-[12.5px] font-medium">接缝校正</div>
        <Badge variant="soft" tone="neutral" className="ml-1 h-5 px-2 text-[10.5px]">
          看 L{level}
        </Badge>
        <div className="flex-1" />
        <PressButton
          variant="ghost"
          aria-label="关闭接缝面板"
          onClick={onClose}
          className="h-6 w-6 rounded-md p-0"
        >
          <X size={13} strokeWidth={1.8} />
        </PressButton>
      </div>

      <div className="px-3 py-2.5">
        <StretchSwitch
          checked={enabled}
          onChange={onToggle}
          label={<span className="text-[12px]">启用校正</span>}
          description="关闭后按原始瓦片网格拼接（跨接缝的测量会偏大）"
        />

        {/* current state, one block */}
        <div className="mt-2 rounded-lg border border-border/70 bg-surface-hover/40 px-2 py-1.5">
          {analyzing || busy ? (
            <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Loader2 size={11} className="animate-spin" /> 正在测量照片边界…
            </span>
          ) : cleared ? (
            <span className="text-[11px] text-muted-foreground">
              已清除：这张切片不做校正。点「重新分析」可以恢复。
            </span>
          ) : total > 0 ? (
            <>
              <div className="flex items-baseline gap-1.5 text-[11.5px]">
                <span className="font-medium text-primary">✓ 已校正 {total} 处</span>
                <span className="text-tertiary">
                  {rows.length} 行 + {cols.length} 列
                </span>
              </div>
              <div className="mt-0.5 text-[10.5px] text-tertiary">
                {divisions > 1 && <>每 {divisions} 块瓦片为一张照片 · </>}
                {table?.u_row ? `行 ${table.u_row} px` : ""}
                {table?.u_row && table?.u_col ? " / " : ""}
                {table?.u_col ? `列 ${table.u_col} px` : ""}
                {mpp > 0 && (table?.u_row || table?.u_col) ? (
                  <> （约 {formatUm((table.u_row || table.u_col) * mpp)}）</>
                ) : null}
              </div>
            </>
          ) : (
            <span className="text-[11px] text-tertiary">
              {divisions > 1 ? "这张切片没有测到重叠" : "这张切片不是 MIRAX 分块扫描，无需校正"}
            </span>
          )}
        </div>

        {total > 0 && (
          <>
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="mt-2 flex w-full cursor-pointer items-center gap-1 text-[10.5px] text-muted-foreground hover:text-foreground"
            >
              {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              {expanded ? "收起明细" : "查看明细"}
              {measuredLevel !== null && <span className="ml-auto text-tertiary">在 L{measuredLevel} 测量</span>}
            </button>
            {expanded && (
              <div className="mt-1 max-h-[190px] overflow-y-auto rounded-lg border border-border/70">
                {[
                  ...rows.map(([k, v]) => ["row", k, v] as const),
                  ...cols.map(([k, v]) => ["col", k, v] as const),
                ].map(([axis, k, v]) => entry(axis, k, v))}
              </div>
            )}
          </>
        )}

        <div className="mt-2.5 flex items-center gap-2">
          <PressButton
            variant="ghost"
            onClick={onTogglePick}
            className={cn(
              "h-7 flex-1 rounded-md px-2 text-[11px]",
              picking ? "bg-accent-dim text-primary" : "text-muted-foreground",
            )}
          >
            <Crosshair size={12} className="mr-1 inline" />
            {picking ? "点一条接缝…" : "手动标接缝"}
          </PressButton>
          {(canUndo || canRedo) && (
            <>
              {canUndo && (
                <PressButton
                  variant="ghost"
                  onClick={onUndo}
                  title="撤销上一步 (Ctrl+Z)"
                  className="h-7 rounded-md px-2 text-[11px] text-muted-foreground"
                >
                  <Undo2 size={12} className="mr-1 inline" />
                  撤销
                </PressButton>
              )}
              {canRedo && (
                <PressButton
                  variant="ghost"
                  onClick={onRedo}
                  title="重做 (Ctrl+Shift+Z)"
                  className="h-7 rounded-md px-2 text-[11px] text-muted-foreground"
                >
                  <Redo2 size={12} className="mr-1 inline" />
                  重做
                </PressButton>
              )}
            </>
          )}
        </div>

        {picking && (
          <div className="mt-2 rounded-lg border border-primary/40 bg-accent-dim/40 px-2 py-1.5 text-[10.5px] leading-relaxed text-primary">
            鼠标移到瓦片边界附近会高亮，点一下或沿着缝划一下即可测量并确认。
          </div>
        )}

        <div className="mt-2 border-t border-border pt-2">
          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              leftIcon={busy ? <Loader2 size={12} className="animate-spin" /> : <Wand2 size={12} />}
              onClick={onDetect}
              disabled={busy}
              className="h-6 px-1.5 text-[10.5px] text-muted-foreground"
              title="重新测量这张切片的照片边界，约 2-3 秒"
            >
              重新分析
            </Button>
            <div className="flex-1" />
            {total > 0 && (
              <PressButton
                variant="ghost"
                onClick={onClear}
                title="不再校正这张切片（可用「重新分析」或 Ctrl+Z 恢复）"
                className="h-6 rounded-md px-1.5 text-[10.5px] text-muted-foreground"
              >
                清除
              </PressButton>
            )}
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={onApplyAll}
            disabled={!!allProgress || busy || slideCount === 0}
            className="mt-1 h-6 w-full justify-start px-1.5 text-[10.5px] text-muted-foreground"
            title="把本文件夹里还没测量过的切片全部测一遍（后台进行，可继续看片）"
          >
            {allProgress ?? `分析本文件夹其余切片（共 ${slideCount} 例）`}
          </Button>
        </div>
      </div>
    </div>
  );
}
