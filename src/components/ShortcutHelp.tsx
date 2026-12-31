import { Keyboard } from "lucide-react";
import { MorphingDialog } from "@/components/ui/MorphingDialog";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n";

interface Props {
  open: boolean;
  onClose: () => void;
}

interface Group {
  title: [string, string];
  rows: [keys: string, zh: string, en: string][];
}

/**
 * Every shortcut the app handles. App.tsx's key dispatcher is the other half
 * of this list and the README tables the third: change them together.
 */
const GROUPS: Group[] = [
  {
    title: ["查看", "View"],
    rows: [
      ["滚轮 / 双击", "以鼠标位置为中心缩放", "Zoom around the cursor"],
      ["拖拽 / 方向键", "平移（Shift + 方向键更快）", "Pan (Shift + arrows is faster)"],
      ["按住空格拖拽", "任何工具下临时平移", "Temporarily pan with any tool"],
      ["+  /  −", "放大 / 缩小", "Zoom in / out"],
      ["0", "适应窗口", "Fit window"],
      ["[  /  ]", "逆时针 / 顺时针旋转 90°", "Rotate 90° counter-clockwise / clockwise"],
      ["Shift + 0", "重置旋转与翻转", "Reset rotation and flip"],
      ["F", "全屏", "Fullscreen"],
      ["V", "双联对比（点击窗格切换焦点）", "Dual compare (click a pane to focus)"],
    ],
  },
  {
    title: ["工具", "Tools"],
    rows: [
      ["H", "平移", "Pan"],
      ["M", "测量距离", "Measure distance"],
      ["G", "多边形面积", "Polygon area"],
      ["O", "椭圆面积", "Ellipse area"],
      ["L", "折线长度", "Polyline length"],
      ["N", "角度测量", "Angle measurement"],
      ["C", "计数标记（按类别上色）", "Count markers (colored by category)"],
      ["R", "矩形标注", "Rectangle annotation"],
      ["A", "箭头标注", "Arrow annotation"],
      ["P", "自由绘制", "Freehand"],
      ["T", "文字标注", "Text annotation"],
      ["I", "切片信息 / 标签 / 元数据", "Slide info / label / metadata"],
      ["Enter / 双击", "结束多边形或折线绘制", "Finish a polygon or polyline"],
    ],
  },
  {
    title: ["编辑", "Edit"],
    rows: [
      ["Ctrl + Z", "撤销上一步标注操作", "Undo the last annotation action"],
      ["Ctrl + Shift + Z  /  Ctrl + Y", "重做", "Redo"],
      ["Delete / Backspace", "删除选中的标注", "Delete the selected annotation"],
      ["Esc", "取消当前操作，回到平移", "Cancel the current action and return to pan"],
    ],
  },
  {
    title: ["其他", "Other"],
    rows: [
      ["Ctrl + S", "导出图像…", "Export image…"],
      ["F1  /  ?", "打开这份快捷键表", "Open this shortcut list"],
    ],
  },
];

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-block rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[11px] leading-tight text-foreground">
      {children}
    </kbd>
  );
}

export function ShortcutHelp({ open, onClose }: Props) {
  const { t, locale } = useI18n();
  return (
    <MorphingDialog
      open={open}
      onClose={onClose}
      title={t("settings.shortcuts")}
      subtitle={
        locale === "zh"
          ? "快捷键随时可用，输入框获得焦点时除外"
          : "Shortcuts work anytime except while typing in an input"
      }
      icon={<Keyboard size={16} strokeWidth={1.5} />}
      widthClass="max-w-[520px]"
      bodyClassName="px-5 py-3"
      footer={
        <Button variant="primary" size="sm" onClick={onClose}>
          {t("common.close")}
        </Button>
      }
    >
      <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
        {GROUPS.map((g) => (
          <section key={g.title[0]}>
            <h4 className="mb-1.5 text-[11px] font-medium uppercase tracking-[0.1em] text-tertiary">
              {locale === "zh" ? g.title[0] : g.title[1]}
            </h4>
            <dl className="space-y-1">
              {g.rows.map(([keys, zh, en]) => (
                <div key={keys} className="flex items-start gap-3 text-xs">
                  <dt className="w-[46%] shrink-0">
                    <Kbd>{keys}</Kbd>
                  </dt>
                  <dd className="min-w-0 leading-5 text-muted-foreground">
                    {locale === "zh" ? zh : en}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="mt-4 border-t border-border pt-3 text-[11px] leading-relaxed text-tertiary">
        {locale === "zh"
          ? "输入框聚焦时，所有快捷键都交给输入框处理。"
          : "While an input is focused, all shortcuts go to the input."}
      </p>
    </MorphingDialog>
  );
}
