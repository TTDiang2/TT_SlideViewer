import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Image as ImageIcon,
  ImageOff,
  Info,
  RefreshCw,
  RotateCw,
  Search,
  ZoomIn,
} from "lucide-react";
import { MorphingDialog } from "@/components/ui/MorphingDialog";
import { AnimatedTabs } from "@/components/ui/AnimatedTabs";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { slideAssociatedImage, type SlideInfo } from "@/lib/ipc";
import { cn } from "@/lib/utils";

export interface SlideMetaModalProps {
  open: boolean;
  onClose: () => void;
  info: SlideInfo | null;
}

type TabId = "meta" | "images";

type AssociatedRgba = NonNullable<Awaited<ReturnType<typeof slideAssociatedImage>>>;

type AssocState =
  | { status: "loading" }
  | { status: "ready"; data: AssociatedRgba }
  | { status: "empty" }
  | { status: "error" };

interface AssocDef {
  name: string;
  title: string;
  subtitle: string;
  /** Optional images only render when the slide actually lists them. */
  optional?: boolean;
}

const ASSOC_DEFS: AssocDef[] = [
  { name: "label", title: "标签", subtitle: "Label" },
  { name: "macro", title: "全貌", subtitle: "Macro" },
  { name: "thumbnail", title: "缩略图", subtitle: "Thumbnail", optional: true },
];

/** Match the backend's associated-image name case-insensitively. */
function resolveAssocName(info: SlideInfo, wanted: string): string | null {
  const list = info.associated_images ?? [];
  const hit = list.find((n) => n.trim().toLowerCase() === wanted);
  return hit ?? null;
}

function fmtInt(n: number): string {
  return Number.isFinite(n) ? n.toLocaleString("en-US") : "—";
}

function fmtMpp(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return "—";
  return String(Number(v.toFixed(4)));
}

function fmtDownsample(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return "—";
  return Number(v.toFixed(3)).toLocaleString("en-US");
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

function SectionTitle({ title, meta }: { title: string; meta?: string }) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <h4 className="text-[11px] font-medium uppercase tracking-[0.1em] text-tertiary">{title}</h4>
      {meta && <span className="ml-auto text-[10.5px] tabnum text-tertiary">{meta}</span>}
    </div>
  );
}

function InfoCard({
  label,
  value,
  title,
  className,
}: {
  label: string;
  value: string;
  title?: string;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 rounded-xl border border-border bg-background px-3 py-2", className)}>
      <div className="text-[10px] uppercase tracking-[0.08em] text-tertiary">{label}</div>
      <div className="mt-1 truncate text-xs font-medium tabnum text-foreground" title={title ?? value}>
        {value}
      </div>
    </div>
  );
}

/** Renders an RGBA buffer onto a canvas rotated by quarter turns. */
function AssociatedImageCard({
  title,
  subtitle,
  present,
  state,
  onRetry,
}: {
  title: string;
  subtitle: string;
  present: boolean;
  state: AssocState | undefined;
  onRetry: () => void;
}) {
  const [rotation, setRotation] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const data = present && state?.status === "ready" ? state.data : null;
  const quarter = ((rotation % 4) + 4) % 4;

  useEffect(() => {
    if (!data || !canvasRef.current) return;
    const canvas = canvasRef.current;

    const src = document.createElement("canvas");
    src.width = data.w;
    src.height = data.h;
    const sctx = src.getContext("2d");
    if (!sctx) return;
    sctx.putImageData(new ImageData(data.px, data.w, data.h), 0, 0);

    const even = quarter % 2 === 0;
    const cw = even ? data.w : data.h;
    const ch = even ? data.h : data.w;
    canvas.width = cw;
    canvas.height = ch;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, cw, ch);
    ctx.save();
    ctx.translate(cw / 2, ch / 2);
    ctx.rotate((quarter * Math.PI) / 2);
    ctx.drawImage(src, -data.w / 2, -data.h / 2);
    ctx.restore();
  }, [data, quarter]);

  const loading = present && (!state || state.status === "loading");
  const failed = present && state?.status === "error";

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-background">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="min-w-0">
          <div className="flex items-baseline gap-1.5">
            <span className="text-xs font-medium text-foreground">{title}</span>
            <span className="text-[10px] uppercase tracking-[0.1em] text-tertiary">{subtitle}</span>
          </div>
          {data && (
            <div className="mt-0.5 text-[10.5px] tabnum text-tertiary">
              {data.w} × {data.h} px
            </div>
          )}
        </div>
        {data && (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              title="旋转 90°"
              onClick={() => setRotation((r) => (r + 1) % 4)}
              className="flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border px-1.5 text-[10.5px] text-secondary transition-colors hover:border-border-hover hover:bg-surface-hover hover:text-foreground focus-ring"
            >
              <RotateCw size={11} strokeWidth={1.6} />
              旋转
            </button>
            <button
              type="button"
              title={zoomed ? "还原大小" : "放大查看"}
              onClick={() => setZoomed((z) => !z)}
              className={cn(
                "flex h-6 cursor-pointer items-center gap-1 rounded-md border px-1.5 text-[10.5px] transition-colors focus-ring",
                zoomed
                  ? "border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-accent-dim text-primary"
                  : "border-border text-secondary hover:border-border-hover hover:bg-surface-hover hover:text-foreground",
              )}
            >
              <ZoomIn size={11} strokeWidth={1.6} />
              {zoomed ? "还原" : "放大"}
            </button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="p-3">
          <Skeleton className="h-[210px] w-full rounded-lg" />
        </div>
      ) : data ? (
        <div
          className={cn(
            "relative flex w-full overflow-auto bg-background p-3",
            zoomed ? "h-[320px] items-start justify-start" : "h-[240px] items-center justify-center",
          )}
          onClick={() => setZoomed((z) => !z)}
          style={{ cursor: zoomed ? "zoom-out" : "zoom-in" }}
          title={zoomed ? "点击还原" : "点击放大查看"}
        >
          <canvas
            ref={canvasRef}
            className="block shrink-0"
            style={
              zoomed
                ? { width: "200%", maxWidth: "none", height: "auto" }
                : { maxWidth: "100%", maxHeight: "100%", width: "auto", height: "auto" }
            }
          />
        </div>
      ) : (
        <div className="flex h-[140px] flex-col items-center justify-center gap-1.5 text-tertiary">
          <ImageOff size={20} strokeWidth={1.4} />
          <span className="text-[11px]">该切片未包含此附加图像</span>
          {failed && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRetry();
              }}
              className="mt-0.5 flex cursor-pointer items-center gap-1 rounded-md border border-border px-2 py-0.5 text-[10.5px] text-secondary transition-colors hover:border-border-hover hover:text-foreground focus-ring"
            >
              <RefreshCw size={10} strokeWidth={1.6} />
              重试
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function SlideMetaModal({ open, onClose, info }: SlideMetaModalProps) {
  const [tab, setTab] = useState<TabId>("meta");
  const [propsOpen, setPropsOpen] = useState(true);
  const [propQuery, setPropQuery] = useState("");
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);

  // Associated-image cache keyed by `${info.id}:${def.name}`.
  const [assoc, setAssoc] = useState<Record<string, AssocState>>({});
  const [retryTick, setRetryTick] = useState(0);
  const pendingRef = useRef<Set<string>>(new Set());
  const finishedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!open) return;
    setTab("meta");
    setPropQuery("");
    setCopied(false);
  }, [open]);

  useEffect(() => {
    if (!open || tab !== "images" || !info || !info.id) return;
    let cancelled = false;
    const started: string[] = [];

    for (const def of ASSOC_DEFS) {
      const actual = resolveAssocName(info, def.name);
      if (!actual) continue;
      const cacheKey = `${info.id}:${def.name}`;
      if (pendingRef.current.has(cacheKey) || finishedRef.current.has(cacheKey)) continue;

      pendingRef.current.add(cacheKey);
      started.push(cacheKey);
      setAssoc((prev) => ({ ...prev, [cacheKey]: { status: "loading" } }));

      slideAssociatedImage(info.id, actual)
        .then((data) => {
          if (cancelled) return;
          finishedRef.current.add(cacheKey);
          pendingRef.current.delete(cacheKey);
          setAssoc((prev) => ({
            ...prev,
            [cacheKey]: data ? { status: "ready", data } : { status: "empty" },
          }));
        })
        .catch(() => {
          if (cancelled) return;
          finishedRef.current.add(cacheKey);
          pendingRef.current.delete(cacheKey);
          setAssoc((prev) => ({ ...prev, [cacheKey]: { status: "error" } }));
        });
    }

    return () => {
      cancelled = true;
      for (const k of started) {
        if (pendingRef.current.has(k) && !finishedRef.current.has(k)) {
          pendingRef.current.delete(k);
        }
      }
    };
  }, [open, tab, info, retryTick]);

  useEffect(
    () => () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const propEntries = useMemo(() => {
    if (!info) return [] as [string, string][];
    return Object.entries(info.properties ?? {})
      .map(([k, v]) => [k, String(v)] as [string, string])
      .sort(([a], [b]) => a.localeCompare(b));
  }, [info]);

  const filteredProps = useMemo(() => {
    const q = propQuery.trim().toLowerCase();
    if (!q) return propEntries;
    return propEntries.filter(
      ([k, v]) => k.toLowerCase().includes(q) || v.toLowerCase().includes(q),
    );
  }, [propEntries, propQuery]);

  const tabs = useMemo(
    () => [
      { id: "meta", label: "切片信息", icon: <Info size={13} strokeWidth={1.5} /> },
      { id: "images", label: "标签与全貌", icon: <ImageIcon size={13} strokeWidth={1.5} /> },
    ],
    [],
  );

  const handleCopyKey = async () => {
    if (!info?.key) return;
    const ok = await copyText(info.key);
    if (!ok) return;
    setCopied(true);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1600);
  };

  const handleRetry = (defName: string) => {
    if (!info) return;
    const key = `${info.id}:${defName}`;
    finishedRef.current.delete(key);
    pendingRef.current.delete(key);
    setAssoc((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setRetryTick((t) => t + 1);
  };

  const mppX = info?.mpp ?? 0;
  const mppY = info && info.mpp_y > 0 ? info.mpp_y : mppX;
  const physicalSize =
    info && mppX > 0 && info.width > 0 && info.height > 0
      ? `${((info.width * mppX) / 1000).toFixed(2)} mm × ${((info.height * mppY) / 1000).toFixed(2)} mm`
      : "未知";

  const renderMetaTab = () => {
    if (!info) {
      return <div className="py-10 text-center text-xs text-tertiary">未选择切片</div>;
    }
    return (
      <div>
        <SectionTitle title="基本信息" meta={`${info.levels.length} 层金字塔`} />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <InfoCard label="切片名称" value={info.name || "—"} className="col-span-2 sm:col-span-1" />
          <InfoCard label="扫描仪厂商" value={info.vendor || "未知"} />
          <InfoCard
            label="物镜倍率"
            value={info.objective_power > 0 ? `${info.objective_power}×` : "未知"}
          />
          <InfoCard label="分辨率 (X / Y)" value={`${fmtMpp(mppX)} / ${fmtMpp(mppY)} µm/px`} />
          <InfoCard
            label="像素尺寸"
            value={`${fmtInt(info.width)} × ${fmtInt(info.height)} px`}
            className="col-span-2 sm:col-span-1"
          />
          <InfoCard label="物理尺寸" value={physicalSize} />
          <InfoCard
            label="组织区域 bbox"
            value={info.bbox?.length ? `[${info.bbox.join(", ")}]` : "—"}
            title={info.bbox?.join(", ")}
          />
          <InfoCard label="金字塔层数" value={`${info.levels.length} 层`} />
          <InfoCard label="文件大小" value={`${info.size_mb} MB`} />

          <div className="col-span-2 min-w-0 rounded-xl border border-border bg-background px-3 py-2 sm:col-span-3">
            <div className="text-[10px] uppercase tracking-[0.08em] text-tertiary">稳定标识</div>
            <div className="mt-1 flex items-center gap-2">
              <code
                className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground"
                title={info.key}
              >
                {info.key || "—"}
              </code>
              <button
                type="button"
                onClick={handleCopyKey}
                disabled={!info.key}
                title={copied ? "已复制" : "复制稳定标识"}
                aria-label="复制稳定标识"
                className={cn(
                  "flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-1.5 text-[10.5px] transition-colors focus-ring disabled:cursor-not-allowed disabled:opacity-30",
                  copied
                    ? "border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-accent-dim text-primary"
                    : "border-border text-secondary hover:border-border-hover hover:bg-surface-hover hover:text-foreground",
                )}
              >
                {copied ? <Check size={11} strokeWidth={1.8} /> : <Copy size={11} strokeWidth={1.5} />}
                {copied ? "已复制" : "复制"}
              </button>
            </div>
          </div>
        </div>

        <div className="mt-5">
          <SectionTitle title="金字塔层级" meta={`${info.levels.length} 层`} />
          <div className="overflow-hidden rounded-xl border border-border">
            <table className="w-full border-collapse text-left text-[11px]">
              <thead className="bg-background text-tertiary">
                <tr>
                  <th className="px-3 py-2 font-medium">层级</th>
                  <th className="px-3 py-2 font-medium">像素尺寸</th>
                  <th className="px-3 py-2 font-medium">下采样</th>
                  <th className="px-3 py-2 font-medium">分辨率</th>
                </tr>
              </thead>
              <tbody>
                {info.levels.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="border-t border-border px-3 py-4 text-center text-tertiary">
                      无层级信息
                    </td>
                  </tr>
                ) : (
                  info.levels.map((lv) => (
                    <tr key={lv.level} className="border-t border-border">
                      <td className="px-3 py-1.5 font-medium tabnum text-foreground">L{lv.level}</td>
                      <td className="px-3 py-1.5 tabnum text-secondary">
                        {fmtInt(lv.width)} × {fmtInt(lv.height)} px
                      </td>
                      <td className="px-3 py-1.5 tabnum text-secondary">×{fmtDownsample(lv.downsample)}</td>
                      <td className="px-3 py-1.5 tabnum text-secondary">{fmtMpp(lv.mpp)} µm/px</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="mt-5">
          <button
            type="button"
            onClick={() => setPropsOpen((v) => !v)}
            aria-expanded={propsOpen}
            className="flex w-full cursor-pointer items-center gap-1.5 rounded-md py-0.5 text-left focus-ring"
          >
            {propsOpen ? (
              <ChevronDown size={13} strokeWidth={1.6} className="text-tertiary" />
            ) : (
              <ChevronRight size={13} strokeWidth={1.6} className="text-tertiary" />
            )}
            <span className="text-[11px] font-medium uppercase tracking-[0.1em] text-tertiary">
              OpenSlide 原始属性
            </span>
            <span className="ml-auto text-[10.5px] tabnum text-tertiary">
              {propsOpen && propQuery.trim()
                ? `${filteredProps.length}/${propEntries.length}`
                : propEntries.length}
            </span>
          </button>

          {propsOpen && (
            <div className="mt-2 space-y-2">
              <div className="relative">
                <Search
                  size={13}
                  strokeWidth={1.5}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-tertiary"
                />
                <input
                  type="text"
                  value={propQuery}
                  onChange={(e) => setPropQuery(e.target.value)}
                  placeholder="搜索属性名或值…"
                  aria-label="搜索原始属性"
                  className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-2.5 text-xs text-foreground placeholder:text-tertiary transition-colors hover:border-border-hover focus:border-border-hover focus:outline-none focus-ring"
                />
              </div>
              <div className="max-h-52 overflow-auto rounded-xl border border-border">
                {filteredProps.length === 0 ? (
                  <div className="px-3 py-5 text-center text-[11px] text-tertiary">
                    {propEntries.length === 0 ? "该切片没有原始属性记录" : "没有匹配的属性"}
                  </div>
                ) : (
                  <table className="w-full border-collapse text-left">
                    <tbody>
                      {filteredProps.map(([k, v]) => (
                        <tr key={k} className="border-b border-border align-top last:border-0">
                          <td className="w-[42%] break-all px-3 py-1.5 font-mono text-[10.5px] text-tertiary">
                            {k}
                          </td>
                          <td className="break-all px-3 py-1.5 font-mono text-[10.5px] text-secondary">
                            {v}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderImagesTab = () => {
    if (!info) {
      return <div className="py-10 text-center text-xs text-tertiary">未选择切片</div>;
    }
    return (
      <div className="space-y-3">
        <p className="text-[11px] leading-relaxed text-tertiary">
          点击图像可放大查看；条码标签方向不正时，点击「旋转」可将图像原地旋转 90°。
        </p>
        {ASSOC_DEFS.map((def) => {
          const actual = resolveAssocName(info, def.name);
          if (def.optional && !actual) return null;
          const cacheKey = `${info.id}:${def.name}`;
          return (
            <AssociatedImageCard
              key={cacheKey}
              title={def.title}
              subtitle={def.subtitle}
              present={!!actual}
              state={assoc[cacheKey]}
              onRetry={() => handleRetry(def.name)}
            />
          );
        })}
      </div>
    );
  };

  return (
    <MorphingDialog
      open={open}
      onClose={onClose}
      title="切片信息"
      subtitle={info ? info.name : "未选择切片"}
      icon={<Info size={16} strokeWidth={1.5} />}
      widthClass="max-w-[720px]"
      bodyClassName="px-5 py-4"
      footer={
        <Button variant="primary" size="sm" onClick={onClose}>
          关闭
        </Button>
      }
    >
      <AnimatedTabs
        tabs={tabs}
        activeTab={tab}
        onChange={(id) => setTab(id as TabId)}
        renderContent={false}
        className="gap-3"
        layoutId="slide-meta-tab-indicator"
      />
      <div className="mt-3">{tab === "meta" ? renderMetaTab() : renderImagesTab()}</div>
    </MorphingDialog>
  );
}
