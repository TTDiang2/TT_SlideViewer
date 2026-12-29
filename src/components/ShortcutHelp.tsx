import { Keyboard } from "lucide-react";
import { MorphingDialog } from "@/components/ui/MorphingDialog";
import { Button } from "@/components/ui/Button";

interface Props {
  open: boolean;
  onClose: () => void;
}

interface Group {
  title: string;
  rows: [string, string][];
}

/**
 * Every shortcut the app handles. App.tsx's key dispatcher is the other half
 * of this list and the README tables the third: change them together.
 */
const GROUPS: Group[] = [
  {
    title: "查看",
    rows: [
      ["滚轮 / 双击", "以鼠标位置为中心缩放"],
      ["拖拽 / 方向键", "平移（Shift + 方向键更快）"],
      ["按住空格拖拽", "任何工具下临时平移"],
      ["+  /  −", "放大 / 缩小"],
      ["0", "适应窗口"],
      ["[  /  ]", "逆时针 / 顺时针旋转 90°"],
      ["Shift + 0", "重置旋转与翻转"],
      ["F", "全屏"],
      ["V", "双联对比（点击窗格切换焦点）"],
    ],
  },
  {
    title: "工具",
    rows: [
      ["H", "平移"],
      ["M", "测量距离"],
      ["G", "多边形面积"],
      ["O", "椭圆面积"],
      ["L", "折线长度"],
      ["N", "角度测量"],
      ["C", "计数标记（按类别上色）"],
      ["R", "矩形标注"],
      ["A", "箭头标注"],
      ["P", "自由绘制"],
      ["T", "文字标注"],
      ["I", "切片信息 / 标签 / 元数据"],
      ["Enter / 双击", "结束多边形或折线绘制"],
    ],
  },
  {
    title: "编辑",
    rows: [
      ["Ctrl + Z", "撤销上一步标注操作"],
      ["Ctrl + Shift + Z  /  Ctrl + Y", "重做"],
      ["Delete / Backspace", "删除选中的标注"],
      ["Esc", "取消当前操作，回到平移"],
    ],
  },
  {
    title: "其他",
    rows: [
      ["Ctrl + S", "导出图像…"],
      ["F1  /  ?", "打开这份快捷键表"],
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
  return (
    <MorphingDialog
      open={open}
      onClose={onClose}
      title="快捷键"
      subtitle="快捷键随时可用，输入框获得焦点时除外"
      icon={<Keyboard size={16} strokeWidth={1.5} />}
      widthClass="max-w-[520px]"
      bodyClassName="px-5 py-3"
      footer={
        <Button variant="primary" size="sm" onClick={onClose}>
          关闭
        </Button>
      }
    >
      <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
        {GROUPS.map((g) => (
          <section key={g.title}>
            <h4 className="mb-1.5 text-[11px] font-medium uppercase tracking-[0.1em] text-tertiary">{g.title}</h4>
            <dl className="space-y-1">
              {g.rows.map(([keys, what]) => (
                <div key={keys} className="flex items-start gap-3 text-xs">
                  <dt className="w-[46%] shrink-0">
                    <Kbd>{keys}</Kbd>
                  </dt>
                  <dd className="min-w-0 leading-5 text-muted-foreground">{what}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="mt-4 border-t border-border pt-3 text-[11px] leading-relaxed text-tertiary">
        输入框聚焦时，所有快捷键都交给输入框处理。
      </p>
    </MorphingDialog>
  );
}
