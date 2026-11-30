import { Loader2, Scissors } from "lucide-react";
import type { SlideInfo } from "@/lib/ipc";
import type { ViewerStatus } from "@/components/ViewerCanvas";

interface Props {
  info: SlideInfo | null;
  status: ViewerStatus;
  cacheRate: number;
  cacheBytes: number;
  visible: boolean;
  /** cache hit rate and size are diagnostics; shown only on request */
  showCache: boolean;
  seamOn: boolean;
  seamHits: number;
  seamAnalyzing: boolean;
  onSeam: () => void;
}

function Item({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
      <span className="text-[var(--text-tertiary)]">{k}</span>
      <span className="tabnum text-[var(--text-secondary)]">{v}</span>
    </div>
  );
}

export function StatusBar({
  info,
  status,
  cacheRate,
  cacheBytes,
  visible,
  showCache,
  seamOn,
  seamHits,
  seamAnalyzing,
  onSeam,
}: Props) {
  if (!visible) return null;
  const zoom = status.scale * 100;
  const mpp = info ? info.mpp * Math.pow(2, status.level) : 0;
  return (
    // Both groups refuse to wrap: a narrow window hides the tail of the left
    // group instead of breaking the right-hand readouts into several lines.
    <div className="flex h-[26px] shrink-0 items-center gap-4 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 text-[11px]">
      <div className="flex min-w-0 items-center gap-4 overflow-hidden">
        <Item k="级别" v={info ? `L${status.level}` : "—"} />
        <Item k="缩放" v={info ? `${zoom < 10 ? zoom.toFixed(2) : zoom.toFixed(0)}%` : "—"} />
        <Item k="分辨率" v={info ? `${mpp.toFixed(3)} µm/px` : "—"} />
        <Item
          k="坐标 (px)"
          v={info ? `${status.x.toLocaleString()} , ${status.y.toLocaleString()}` : "—"}
        />
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-4">
        {info && (
          <button
            type="button"
            onClick={onSeam}
            title="扫描仪把相邻照片拍重了一小段时，这里显示已自动校正的接缝；点开可以查看、关闭或手动补标"
            className="flex h-[18px] shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-[5px] border border-[var(--border-subtle)] px-1.5 text-[10.5px] transition-colors hover:bg-[var(--bg-hover,rgba(127,127,127,.12))]"
            style={
              seamOn && seamHits > 0
                ? { borderColor: "var(--accent)", color: "var(--accent)" }
                : { color: "var(--text-secondary)" }
            }
          >
            {seamAnalyzing ? (
              <Loader2 size={10} className="animate-spin" />
            ) : (
              <Scissors size={11} strokeWidth={1.8} />
            )}
            <span>
              {seamAnalyzing
                ? "接缝分析中"
                : seamOn && seamHits > 0
                  ? `已校正 ${seamHits} 处`
                  : "接缝校正"}
            </span>
            {!seamAnalyzing && !seamOn && <span className="text-[var(--text-tertiary)]">关</span>}
            {!seamAnalyzing && seamOn && seamHits === 0 && (
              <span className="text-[var(--text-tertiary)]">无</span>
            )}
          </button>
        )}
        {showCache && (
          <>
            <Item k="缓存命中" v={`${(cacheRate * 100).toFixed(0)}%`} />
            <Item k="缓存" v={`${(cacheBytes / 1024 / 1024).toFixed(0)} MB`} />
          </>
        )}
        <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
          <span className="text-[var(--text-tertiary)]">本地只读</span>
        </div>
      </div>
    </div>
  );
}
