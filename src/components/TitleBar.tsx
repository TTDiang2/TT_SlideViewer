import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AnimatePresence, motion } from "framer-motion";
import { Info, Keyboard, Minus, Moon, PanelRight, Square, Copy, Sun, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { motionTransitions } from "@/lib/motion-tokens";
import type { ResolvedTheme } from "@/lib/theme";
import { useI18n } from "@/lib/i18n";

interface Props {
  title: string;
  subtitle?: string;
  maximized: boolean;
  theme: ResolvedTheme;
  onToggleTheme: () => void;
  onOpenHelp: () => void;
  onOpenInfo?: () => void;
  onToggleAnnotations?: () => void;
  annotationsOpen?: boolean;
  annotationCount?: number;
}

export function TitleBar({
  title,
  subtitle,
  maximized,
  theme,
  onToggleTheme,
  onOpenHelp,
  onOpenInfo,
  onToggleAnnotations,
  annotationsOpen = false,
  annotationCount = 0,
}: Props) {
  const win = getCurrentWindow();
  const { t, locale, setLangPref } = useI18n();
  const [hover, setHover] = useState<string | null>(null);

  const windowButtonLabels: Record<string, string> = {
    minimize: t("titlebar.minimize"),
    maximize: t("titlebar.maximize"),
    close: t("titlebar.close"),
  };

  const btn = (
    id: string,
    icon: React.ReactNode,
    onClick: () => void,
    danger = false,
  ) => (
    <button
      key={id}
      className={cn(
        "flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground focus-ring",
        "transition-colors duration-[120ms]",
        hover === id &&
          (danger
            ? "bg-danger text-white"
            : "bg-surface-hover text-foreground"),
      )}
      onMouseEnter={() => setHover(id)}
      onMouseLeave={() => setHover(null)}
      onClick={onClick}
      aria-label={windowButtonLabels[id] ?? id}
    >
      {icon}
    </button>
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F11") {
        e.preventDefault();
        void win.isFullscreen().then((f) => win.setFullscreen(!f));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [win]);

  return (
    <div
      data-tauri-drag-region
      className="relative flex h-9 shrink-0 items-center gap-2 border-b border-border bg-surface-raised pl-3 pr-1 select-none"
    >
      <div
        data-tauri-drag-region
        className="flex h-4 w-4 items-center justify-center rounded-[4px] border border-[color-mix(in_srgb,var(--accent)_55%,transparent)]"
      >
        <div className="h-1.5 w-1.5 rounded-[1px] bg-primary" />
      </div>
      <div data-tauri-drag-region className="flex min-w-0 items-baseline gap-2">
        <span className="text-xs font-medium tracking-[0.02em] text-foreground">
          {title}
        </span>
        {subtitle && (
          <span className="truncate text-[11px] text-tertiary">{subtitle}</span>
        )}
      </div>
      <div className="ml-auto flex items-center gap-0.5">
        {onOpenInfo && (
          <button
            onClick={onOpenInfo}
            aria-label={t("titlebar.info")}
            title={t("titlebar.info")}
            className={cn(
              "mr-0.5 flex h-8 w-8 cursor-pointer items-center justify-center rounded-md focus-ring",
              "text-muted-foreground transition-colors duration-[120ms]",
              "hover:bg-surface-hover hover:text-foreground",
              hover === "info" && "bg-surface-hover text-foreground",
            )}
            onMouseEnter={() => setHover("info")}
            onMouseLeave={() => setHover(null)}
          >
            <Info size={15} strokeWidth={1.5} />
          </button>
        )}
        {onToggleAnnotations && (
          <button
            onClick={onToggleAnnotations}
            aria-label={t("titlebar.annotations")}
            aria-pressed={annotationsOpen}
            title={t("titlebar.annotations")}
            className={cn(
              "relative mr-1 flex h-8 w-8 cursor-pointer items-center justify-center rounded-md focus-ring",
              "transition-colors duration-[120ms]",
              annotationsOpen
                ? "bg-accent-dim text-primary"
                : "text-muted-foreground hover:bg-surface-hover hover:text-foreground",
              hover === "annotations" && !annotationsOpen && "bg-surface-hover text-foreground",
            )}
            onMouseEnter={() => setHover("annotations")}
            onMouseLeave={() => setHover(null)}
          >
            <PanelRight size={15} strokeWidth={1.5} />
            {annotationCount > 0 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-primary px-0.5 text-[9px] font-medium leading-none tabnum text-primary-foreground">
                {annotationCount > 99 ? "99+" : annotationCount}
              </span>
            )}
          </button>
        )}
        <button
          onClick={() => setLangPref(locale === "zh" ? "en" : "zh")}
          aria-label={t("titlebar.lang")}
          title={t("titlebar.lang")}
          className={cn(
            "mr-1 flex h-6 cursor-pointer items-center gap-0.5 rounded-md border border-border bg-background px-1.5 text-[10px] font-medium leading-none transition-colors focus-ring",
            "text-tertiary hover:border-border-hover hover:text-foreground",
            hover === "lang" && "border-border-hover text-foreground",
          )}
          onMouseEnter={() => setHover("lang")}
          onMouseLeave={() => setHover(null)}
        >
          <span className={cn(locale === "zh" && "text-primary")}>中</span>
          <span className="text-tertiary/60">/</span>
          <span className={cn(locale === "en" && "text-primary")}>EN</span>
        </button>
        <button
          onClick={onOpenHelp}
          aria-label={t("titlebar.shortcuts")}
          title={t("titlebar.shortcuts")}
          className={cn(
            "mr-1 flex h-8 w-8 cursor-pointer items-center justify-center rounded-md focus-ring",
            "text-muted-foreground transition-colors duration-[120ms]",
            "hover:bg-surface-hover hover:text-foreground",
            hover === "help" && "bg-surface-hover text-foreground",
          )}
          onMouseEnter={() => setHover("help")}
          onMouseLeave={() => setHover(null)}
        >
          <Keyboard size={15} strokeWidth={1.5} />
        </button>
        <button
          onClick={onToggleTheme}
          aria-label={t("titlebar.theme")}
          title={t("titlebar.theme")}
          className={cn(
            "mr-1 flex h-8 w-8 cursor-pointer items-center justify-center rounded-md focus-ring",
            "text-muted-foreground transition-colors duration-[120ms]",
            "hover:bg-surface-hover hover:text-foreground",
            hover === "theme" && "bg-surface-hover text-foreground",
          )}
          onMouseEnter={() => setHover("theme")}
          onMouseLeave={() => setHover(null)}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={theme}
              initial={{ opacity: 0, rotate: -60, scale: 0.7 }}
              animate={{ opacity: 1, rotate: 0, scale: 1 }}
              exit={{ opacity: 0, rotate: 60, scale: 0.7 }}
              transition={motionTransitions.springSnappy}
              className="flex"
            >
              {theme === "light" ? (
                <Sun size={15} strokeWidth={1.5} />
              ) : (
                <Moon size={15} strokeWidth={1.5} />
              )}
            </motion.span>
          </AnimatePresence>
        </button>
        {btn("minimize", <Minus size={16} strokeWidth={1.5} />, () => void win.minimize())}
        {btn(
          "maximize",
          maximized ? <Copy size={13} strokeWidth={1.5} /> : <Square size={12} strokeWidth={1.5} />,
          () => void win.toggleMaximize(),
        )}
        {btn("close", <X size={16} strokeWidth={1.5} />, () => void win.close(), true)}
      </div>
    </div>
  );
}
