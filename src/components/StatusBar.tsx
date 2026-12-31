import type { SlideInfo } from "@/lib/ipc";
import type { ViewerStatus } from "@/components/ViewerCanvas";
import { useI18n } from "@/lib/i18n";

interface Props {
  info: SlideInfo | null;
  status: ViewerStatus;
  cacheRate: number;
  cacheBytes: number;
  visible: boolean;
  /** cache hit rate and size are diagnostics; shown only on request */
  showCache: boolean;
}

function Item({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
      <span className="text-[var(--text-tertiary)]">{k}</span>
      <span className="tabnum text-[var(--text-secondary)]">{v}</span>
    </div>
  );
}

export function StatusBar({ info, status, cacheRate, cacheBytes, visible, showCache }: Props) {
  const { t } = useI18n();
  if (!visible) return null;
  const zoom = status.scale * 100;
  const level = info?.levels.find((l) => l.level === status.level);
  const downsample = level?.downsample ?? Math.pow(2, status.level);
  const mpp = info ? info.mpp * downsample : 0;
  const magnitude = info && info.objective_power > 0 ? info.objective_power * status.scale : 0;
  return (
    // Both groups refuse to wrap: a narrow window hides the tail of the left
    // group instead of breaking the right-hand readouts into several lines.
    <div className="flex h-[26px] shrink-0 items-center gap-4 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-[11px]">
      <div className="flex min-w-0 items-center gap-4 overflow-hidden">
        <Item k={t("status.level")} v={info ? `L${status.level}` : "—"} />
        {magnitude > 0 && <Item k={t("status.mag")} v={`${magnitude.toFixed(1)}×`} />}
        <Item k={t("status.zoom")} v={info ? `${zoom < 10 ? zoom.toFixed(2) : zoom.toFixed(0)}%` : "—"} />
        <Item k={t("status.resolution")} v={info ? `${mpp.toFixed(3)} µm/px` : "—"} />
        <Item
          k={t("status.coords")}
          v={info ? `${status.x.toLocaleString()} , ${status.y.toLocaleString()}` : "—"}
        />
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-4">
        {showCache && (
          <>
            <Item k={t("status.cacheHit")} v={`${(cacheRate * 100).toFixed(0)}%`} />
            <Item k={t("status.cache")} v={`${(cacheBytes / 1024 / 1024).toFixed(0)} MB`} />
          </>
        )}
        <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
          <span className="text-[var(--text-tertiary)]">{t("status.readonly")}</span>
        </div>
      </div>
    </div>
  );
}
