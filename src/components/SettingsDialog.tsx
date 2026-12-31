import { Database, FolderOpen, Keyboard, Monitor, Moon, Settings as SettingsIcon, Sun } from "lucide-react";
import { MorphingDialog } from "@/components/ui/MorphingDialog";
import { Button } from "@/components/ui/Button";
import { SpringSelect } from "@/components/ui/SpringSelect";
import { Switch } from "@/components/ui/Form";
import type { ThemeChoice } from "@/lib/theme";
import { useI18n, type LangPref } from "@/lib/i18n";

interface Props {
  open: boolean;
  onClose: () => void;
  root: string;
  onPickRoot: () => void;
  cacheMb: number;
  setCacheMb: (v: number) => void;
  showStatus: boolean;
  setShowStatus: (v: boolean) => void;
  showCache: boolean;
  setShowCache: (v: boolean) => void;
  defaultZoom: string;
  setDefaultZoom: (v: string) => void;
  quality: string;
  setQuality: (v: string) => void;
  theme: ThemeChoice;
  setTheme: (v: ThemeChoice) => void;
  annotated: number;
  onOpenHelp: () => void;
}

function Row({
  title,
  desc,
  children,
}: {
  title: string;
  desc: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-4 border-b border-border py-3.5 last:border-0">
      <div className="w-[132px] shrink-0 pt-0.5">
        <div className="text-xs text-foreground">{title}</div>
        <div className="mt-0.5 text-[11px] leading-snug text-tertiary">{desc}</div>
      </div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

const CARD_BTN =
  "flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-xs transition-colors focus-ring ";

/** Segmented appearance-picker rendered as easyui-style icon cards. */
function ThemePicker({
  value,
  onChange,
}: {
  value: ThemeChoice;
  onChange: (v: ThemeChoice) => void;
}) {
  const { t } = useI18n();
  const items: { v: ThemeChoice; label: string; icon: React.ReactNode }[] = [
    { v: "light", label: t("theme.light"), icon: <Sun size={15} strokeWidth={1.5} /> },
    { v: "dark", label: t("theme.dark"), icon: <Moon size={15} strokeWidth={1.5} /> },
    { v: "system", label: t("theme.system"), icon: <Monitor size={15} strokeWidth={1.5} /> },
  ];
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((it) => (
        <button
          key={it.v}
          onClick={() => onChange(it.v)}
          aria-pressed={value === it.v}
          className={
            CARD_BTN +
            (value === it.v
              ? "border-primary bg-accent-dim text-primary"
              : "border-border bg-background text-muted-foreground hover:border-border-hover hover:text-foreground")
          }
        >
          {it.icon}
          {it.label}
        </button>
      ))}
    </div>
  );
}

function LanguagePicker({
  value,
  onChange,
}: {
  value: LangPref;
  onChange: (v: LangPref) => void;
}) {
  const { t } = useI18n();
  const items: { v: LangPref; label: string }[] = [
    { v: "system", label: t("settings.lang.system") },
    { v: "zh", label: t("settings.lang.zh") },
    { v: "en", label: t("settings.lang.en") },
  ];
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((it) => (
        <button
          key={it.v}
          onClick={() => onChange(it.v)}
          aria-pressed={value === it.v}
          className={
            CARD_BTN +
            (value === it.v
              ? "border-primary bg-accent-dim text-primary"
              : "border-border bg-background text-muted-foreground hover:border-border-hover hover:text-foreground")
          }
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}

export function SettingsDialog({
  open,
  onClose,
  root,
  onPickRoot,
  cacheMb,
  setCacheMb,
  showStatus,
  setShowStatus,
  showCache,
  setShowCache,
  defaultZoom,
  setDefaultZoom,
  quality,
  setQuality,
  theme,
  setTheme,
  annotated,
  onOpenHelp,
}: Props) {
  const { t, langPref, setLangPref } = useI18n();
  const cacheOptions = [128, 256, 400, 640, 1024, 2048].map((v) => ({
    value: String(v),
    label: `${v} MB`,
  }));
  const qualityOptions = [
    { value: "standard", label: t("quality.standard") },
    { value: "high", label: t("quality.high") },
    { value: "ultra", label: t("quality.ultra") },
  ];
  const zoomOptions = [
    { value: "fit", label: t("zoom.fit") },
    { value: "actual", label: t("zoom.actual") },
    { value: "last", label: t("zoom.last") },
  ];
  const qualityDesc =
    quality === "ultra"
      ? t("quality.ultraDesc")
      : quality === "high"
        ? t("quality.highDesc")
        : t("quality.standardDesc");

  return (
    <MorphingDialog
      open={open}
      onClose={onClose}
      title={t("settings.title")}
      subtitle={t("settings.subtitle")}
      icon={<SettingsIcon size={16} strokeWidth={1.5} />}
      widthClass="max-w-[560px]"
      bodyClassName="px-5 py-2"
      footer={
        <Button variant="primary" size="sm" onClick={onClose}>
          {t("common.done")}
        </Button>
      }
    >
      <Row title={t("settings.appearance")} desc={t("settings.appearanceDesc")}>
        <ThemePicker value={theme} onChange={setTheme} />
      </Row>

      <Row title={t("settings.language")} desc={t("settings.languageDesc")}>
        <LanguagePicker value={langPref} onChange={setLangPref} />
      </Row>

      <Row title={t("settings.dataRoot")} desc={t("settings.dataRootDesc")}>
        <div className="flex items-center gap-2">
          <div
            className="min-w-0 flex-1 truncate rounded-lg border border-border bg-background px-2.5 py-1.5 text-[11px] text-muted-foreground"
            title={root}
          >
            {root || t("settings.notSelected")}
          </div>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={root ? undefined : <FolderOpen size={14} strokeWidth={1.5} />}
            onClick={onPickRoot}
          >
            {root ? t("settings.change") : t("settings.choose")}
          </Button>
        </div>
      </Row>

      <Row title={t("settings.cache")} desc={t("settings.cacheDesc")}>
        <div className="w-[160px]">
          <SpringSelect
            options={cacheOptions}
            value={String(cacheMb)}
            onChange={(v) => setCacheMb(Number(v))}
            label=""
          />
        </div>
      </Row>

      <Row title={t("settings.quality")} desc={qualityDesc}>
        <div className="w-[190px]">
          <SpringSelect options={qualityOptions} value={quality} onChange={setQuality} label="" />
        </div>
      </Row>

      <Row title={t("settings.defaultZoom")} desc={t("settings.defaultZoomDesc")}>
        <div className="w-[190px]">
          <SpringSelect
            options={zoomOptions}
            value={defaultZoom}
            onChange={setDefaultZoom}
            label=""
          />
        </div>
      </Row>

      <Row title={t("settings.statusBar")} desc={t("settings.statusBarDesc")}>
        <div className="flex flex-col gap-2.5">
          <Switch checked={showStatus} onChange={setShowStatus} label={t("settings.showStatus")} />
          <Switch checked={showCache} onChange={setShowCache} label={t("settings.showCache")} />
        </div>
      </Row>

      <Row title={t("settings.shortcuts")} desc={t("settings.shortcutsDesc")}>
        <Button variant="secondary" size="sm" leftIcon={<Keyboard size={14} strokeWidth={1.5} />} onClick={onOpenHelp}>
          {t("settings.viewShortcuts")}
        </Button>
      </Row>

      <Row title={t("settings.annotations")} desc={t("settings.annotationsDesc")}>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Database size={14} strokeWidth={1.5} className="text-tertiary" />
          {t("settings.annotationsCount", { n: annotated })}
        </div>
      </Row>

      <Row title={t("settings.about")} desc={t("settings.aboutDesc")}>
        <div className="text-[11px] leading-relaxed text-tertiary">
          {`TT SlideViewer v${__APP_VERSION__} · Tauri 2 + Canvas 2D · OpenSlide 4.0.1`}
          <br />
          {t("settings.disclaimer")}
        </div>
      </Row>
    </MorphingDialog>
  );
}
