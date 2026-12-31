import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronsLeft,
  ChevronsRight,
  Clock,
  FilePlus,
  FolderOpen,
  Keyboard,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Settings,
  TriangleAlert,
} from "lucide-react";
import { slideThumb, type SlideMeta, type SkippedSlide } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n";
import { SpringSelect } from "@/components/ui/SpringSelect";
import { AnimatedTabs } from "@/components/ui/AnimatedTabs";
import { CompactSearchBar } from "@/components/ui/CompactSearchBar";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Skeleton } from "@/components/ui/Skeleton";
import { DirectionalTooltip } from "@/components/ui/DirectionalTooltip";

interface Props {
  slides: SlideMeta[];
  /** folders under the data root that look like slides but could not be opened */
  skipped: SkippedSlide[];
  activeId: string | null;
  root: string;
  loading: boolean;
  /** true once the data root has been scanned at least once */
  loaded: boolean;
  onSelect: (id: string) => void;
  onPickRoot: () => void;
  onOpenSettings: () => void;
  onOpenHelp: () => void;
  onReload: () => void;
  /** open a single slide file through the file dialog */
  onOpenFile: () => void;
  /** recent single-file paths, newest first */
  recent: string[];
  onOpenRecent: (path: string) => void;
}

function baseName(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

function Thumb({ id }: { id: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let alive = true;
    slideThumb(id, "list")
      .then((t) => {
        if (!alive || !t || !ref.current) return;
        const cv = ref.current;
        const ctx = cv.getContext("2d");
        if (!ctx) return;
        const src = document.createElement("canvas");
        src.width = t.w;
        src.height = t.h;
        src.getContext("2d")!.putImageData(new ImageData(t.px, t.w, t.h), 0, 0);
        const s = Math.min(56 / t.w, 40 / t.h);
        cv.width = Math.max(1, Math.round(t.w * s));
        cv.height = Math.max(1, Math.round(t.h * s));
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(src, 0, 0, cv.width, cv.height);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [id]);
  return (
    <div className="flex h-10 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-background">
      <canvas ref={ref} className="block" />
    </div>
  );
}

export function SlideList({
  slides,
  skipped,
  activeId,
  root,
  loading,
  loaded,
  onSelect,
  onPickRoot,
  onOpenSettings,
  onOpenHelp,
  onReload,
  onOpenFile,
  recent,
  onOpenRecent,
}: Props) {
  const { t } = useI18n();
  const [q, setQ] = useState("");
  const [site, setSite] = useState("all");
  const [tooth, setTooth] = useState("all");
  const [collapsed, setCollapsed] = useState(false);
  const [showSkipped, setShowSkipped] = useState(false);
  const [showRecent, setShowRecent] = useState(false);

  const sites = useMemo(() => {
    const s = new Set<string>();
    slides.forEach((x) => x.site && s.add(x.site));
    return [...s];
  }, [slides]);
  const teeth = useMemo(() => {
    const s = new Set<string>();
    slides.forEach((x) => x.tooth && s.add(x.tooth));
    return [...s].sort();
  }, [slides]);

  const filtered = site !== "all" || tooth !== "all" || q !== "";
  const query = q.trim().toLowerCase();
  const shown = slides.filter((s) => {
    if (site !== "all" && s.site !== site) return false;
    if (tooth !== "all" && s.tooth !== tooth) return false;
    if (query) {
      const haystack = [s.name, s.case_no, s.site, s.tooth, s.vendor]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });

  const iconBtn =
    "flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-border text-tertiary transition-colors hover:bg-surface-hover hover:text-foreground focus-ring";
  const empty = !root
    ? t("list.emptyNoRoot")
    : !loaded
      ? undefined
      : filtered
        ? t("list.emptyNoMatch")
        : t("list.emptyDir");

  const help = (side: "right" | "top") => (
    <DirectionalTooltip content={t("titlebar.shortcuts")} side={side} delayDuration={260}>
      <button type="button" aria-label={t("list.shortcutsAria")} onClick={onOpenHelp} className={iconBtn}>
        <Keyboard size={13} strokeWidth={1.5} />
      </button>
    </DirectionalTooltip>
  );

  return (
    <aside
      className={cn(
        "relative flex shrink-0 flex-col overflow-hidden border-r border-border bg-surface-raised",
        // One structure with an animated width: swapping the whole layout
        // made the collapse feel like a hard cut.
        "transition-[width] duration-[220ms] ease-out",
        collapsed ? "w-10" : "w-[268px]",
      )}
    >
      {/* collapsed rail: stays mounted and fades in over the clipped panel */}
      <div
        className={cn(
          "absolute inset-y-0 left-0 z-10 flex w-10 flex-col items-center gap-2 py-3",
          "transition-opacity duration-150 ease-out",
          collapsed ? "opacity-100" : "pointer-events-none opacity-0",
        )}
      >
        <DirectionalTooltip content={t("list.expand")} side="right" delayDuration={260}>
          <button type="button" aria-label={t("list.expand")} onClick={() => setCollapsed(false)} className={iconBtn}>
            <ChevronsRight size={14} strokeWidth={1.5} />
          </button>
        </DirectionalTooltip>
        <span className="text-[10px] tabnum text-tertiary">{slides.length}</span>
        {/* the footer buttons live in the expanded panel, so the rail carries its own */}
        <div className="mt-auto flex flex-col items-center gap-2">
          {help("right")}
          <DirectionalTooltip content={t("list.settings")} side="right" delayDuration={260}>
            <button type="button" aria-label={t("list.settings")} onClick={onOpenSettings} className={iconBtn}>
              <Settings size={13} strokeWidth={1.5} />
            </button>
          </DirectionalTooltip>
        </div>
      </div>

      <div
        className={cn(
          "flex min-h-0 min-w-[268px] flex-1 flex-col",
          "transition-opacity duration-150 ease-out",
          collapsed ? "pointer-events-none opacity-0" : "opacity-100",
        )}
      >
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          title={t("list.collapse")}
          aria-label={t("list.collapse")}
          className="group flex items-center gap-2 px-3 pb-2 pt-3 text-left focus-ring"
        >
          <div className="flex h-6 w-6 items-center justify-center rounded border border-border text-tertiary transition-colors group-hover:text-foreground">
            <PanelLeftClose size={13} strokeWidth={1.5} />
          </div>
          <div className="text-[11px] font-medium uppercase tracking-[0.12em] text-tertiary transition-colors group-hover:text-foreground">
            {t("list.title")}
          </div>
          <span className="ml-auto text-[11px] tabnum text-tertiary">
            {shown.length}/{slides.length}
          </span>
        </button>

        <div className="px-3">
          <CompactSearchBar value={q} onChange={setQ} placeholder={t("list.searchPlaceholder")} />
          {/* The site tabs and the tooth filter each get a row of their own:
              side by side they did not fit the fixed sidebar width. */}
          {sites.length > 0 && (
            <div className="mt-2">
              <AnimatedTabs
                className="min-w-0"
                tabsContainerClassName="w-full self-stretch bg-background overflow-x-auto"
                tabs={[{ id: "all", label: t("list.all") }, ...sites.map((s) => ({ id: s, label: s }))]}
                activeTab={site}
                onChange={setSite}
                renderContent={false}
                layoutId="site-tab-indicator"
              />
            </div>
          )}
          {teeth.length > 1 && (
            <div className="mt-2">
              <SpringSelect
                options={[{ value: "all", label: t("list.allTeeth") }, ...teeth.map((x) => ({ value: x, label: x }))]}
                value={tooth}
                onChange={setTooth}
                label=""
              />
            </div>
          )}
        </div>

        <div className="mt-2 min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
          {loading &&
            !loaded &&
            Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="mb-1 flex gap-2 rounded-lg p-2">
                <Skeleton className="h-10 w-14 rounded-md" />
                <div className="flex-1 space-y-1.5 py-0.5">
                  <Skeleton className="h-3 w-4/5 rounded" />
                  <Skeleton className="h-2.5 w-3/5 rounded" />
                </div>
              </div>
            ))}
          {!loading && shown.length === 0 && empty && (
            <div className="px-3 py-8 text-center text-xs leading-relaxed text-tertiary">{empty}</div>
          )}
          {shown.map((s) => (
            <button
              key={s.id}
              onClick={() => onSelect(s.id)}
              className={cn(
                "slide-row mb-1 flex w-full items-center gap-2.5 rounded-lg border border-transparent p-2 text-left",
                activeId === s.id && "active",
              )}
            >
              <Thumb id={s.id} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-foreground" title={s.name}>
                  {s.name}
                </div>
                {(s.case_no || s.tooth || s.site) && (
                  <div className="mt-0.5 flex items-center gap-1.5">
                    {(s.case_no || s.tooth) && (
                      <span className="truncate text-[10.5px] text-tertiary">
                        {s.case_no}
                        {s.case_no && s.tooth ? " · " : ""}
                        {s.tooth}
                      </span>
                    )}
                    {s.site && (
                      <Badge tone="neutral" className="h-4 shrink-0 px-1.5 text-[9.5px]">
                        {s.site}
                      </Badge>
                    )}
                  </div>
                )}
                <div className="mt-0.5 truncate text-[11px] tabnum text-tertiary">
                  {t("list.levelsTiles", {
                    levels: s.levels,
                    tiles: s.tiles.toLocaleString(),
                    size: s.size_mb,
                  })}
                </div>
              </div>
            </button>
          ))}
        </div>

        {skipped.length > 0 && (
          <div className="mx-2 mb-1 shrink-0 rounded-lg border border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-accent-dim px-2 py-1.5 text-[11px] leading-relaxed">
            <button
              type="button"
              onClick={() => setShowSkipped((v) => !v)}
              className="flex w-full cursor-pointer items-start gap-1.5 text-left text-foreground"
              title={showSkipped ? t("list.skippedTitleHide") : t("list.skippedTitleShow")}
            >
              <TriangleAlert size={13} strokeWidth={1.6} className="mt-0.5 shrink-0 text-primary" />
              <span className="flex-1">
                {t("list.skipped", { n: skipped.length })}
                <span className="ml-1 text-tertiary">
                  {showSkipped ? t("list.collapseShort") : t("list.view")}
                </span>
              </span>
            </button>
            {showSkipped && (
              <ul className="mt-1.5 max-h-28 space-y-1 overflow-y-auto border-t border-border pt-1.5">
                {skipped.map((s) => (
                  <li key={s.name} className="truncate">
                    <span className="font-medium">{s.name}</span>
                    <span className="text-tertiary"> — {s.reason}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="shrink-0 border-t border-border p-2">
          {showRecent && recent.length > 0 && (
            <div className="mb-1.5 rounded-lg border border-border bg-background p-1">
              <div className="flex items-center justify-between px-1 pb-1">
                <span className="text-[10px] uppercase tracking-[0.08em] text-tertiary">{t("list.recent")}</span>
                <button
                  type="button"
                  className="cursor-pointer rounded px-1 text-[10px] text-tertiary hover:bg-surface-hover hover:text-foreground"
                  onClick={() => setShowRecent(false)}
                >
                  {t("common.close")}
                </button>
              </div>
              <ul className="space-y-0.5">
                {recent.map((p) => (
                  <li key={p}>
                    <button
                      type="button"
                      title={p}
                      onClick={() => {
                        setShowRecent(false);
                        onOpenRecent(p);
                      }}
                      className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[11px] text-secondary transition-colors hover:bg-surface-hover hover:text-foreground"
                    >
                      <Clock size={11} strokeWidth={1.5} className="shrink-0 text-tertiary" />
                      <span className="min-w-0 flex-1 truncate">{baseName(p)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="truncate px-1 pb-1 text-[10px] text-tertiary" title={root}>
            {root || t("list.noRoot")}
          </div>
          <Button
            variant="outline"
            size="sm"
            className="mb-1 h-7 w-full text-[11px]"
            leftIcon={<FilePlus size={13} strokeWidth={1.5} />}
            onClick={onOpenFile}
          >
            {t("list.openFile")}
          </Button>
          <div className="flex gap-1">
            <Button
              variant="outline"
              size="sm"
              className="h-7 flex-1 text-[11px]"
              leftIcon={root ? <PanelLeftOpen size={13} strokeWidth={1.5} /> : <FolderOpen size={13} strokeWidth={1.5} />}
              onClick={onPickRoot}
            >
              {root ? t("list.changeDir") : t("list.pickDir")}
            </Button>
            {recent.length > 0 && (
              <DirectionalTooltip content={t("list.recentTitle")} side="top" delayDuration={260}>
                <Button
                  variant="outline"
                  size="sm"
                  className={cn("h-7 w-8 px-0", showRecent && "bg-accent-dim text-primary")}
                  aria-label={t("list.recentTitle")}
                  onClick={() => setShowRecent((v) => !v)}
                >
                  <Clock size={13} strokeWidth={1.5} />
                </Button>
              </DirectionalTooltip>
            )}
            <DirectionalTooltip content={t("list.rescanTitle")} side="top" delayDuration={260}>
              <Button
                variant="outline"
                size="sm"
                className="h-7 w-8 px-0"
                aria-label={t("list.rescan")}
                disabled={loading || !root}
                onClick={onReload}
              >
                {loading ? (
                  <Loader2 size={13} strokeWidth={1.5} className="animate-spin" />
                ) : (
                  <RefreshCw size={13} strokeWidth={1.5} />
                )}
              </Button>
            </DirectionalTooltip>
            <Button
              variant="outline"
              size="sm"
              className="h-7 w-8 px-0"
              aria-label={t("list.shortcutsAria")}
              onClick={onOpenHelp}
            >
              <Keyboard size={13} strokeWidth={1.5} />
            </Button>
            <DirectionalTooltip content={t("list.settings")} side="top" delayDuration={260}>
              <Button
                variant="outline"
                size="sm"
                className="h-7 w-8 px-0"
                aria-label={t("list.settings")}
                onClick={onOpenSettings}
              >
                <Settings size={13} strokeWidth={1.5} />
              </Button>
            </DirectionalTooltip>
          </div>
        </div>
      </div>
    </aside>
  );
}
