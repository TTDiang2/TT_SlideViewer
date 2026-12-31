# TT SlideViewer 2.0

[English](README.md)

面向 Windows 的离线数字病理切片查看器。基于 **Tauri v2 + React 19 + TypeScript + 自绘 Canvas 2D 引擎**，通过 **OpenSlide 4.0.1 动态引擎**（随程序分发 `libopenslide-1.dll`，LGPL-2.1）读取 `.mrxs`、`.svs`、`.ndpi`、`.scn`、`.bif`、`.tif` 等主流全切片图像（WSI）格式，按坐标流式读取瓦片，原生支持 **Label / Macro 与切片元数据查看、标准物镜倍率预设、完整测量与细胞计数、CSV / GeoJSON 导入导出、ROI 导出、旋转与翻转、双联配准、右侧独立标注以及图像显示增强**。

技术栈：Tauri v2 + React 19 + TypeScript + Vite 5 + Tailwind CSS + lucide-react + Canvas 2D 自绘渲染器。**不引入 Python / 本地 HTTP 服务 / sidecar 进程**。

| 切片库 | 深度放大 | 深色主题 |
|---|---|---|
| ![切片库](docs/screenshots/01-slide-library.png) | ![深度放大](docs/screenshots/03-deep-zoom-nuclei.png) | ![深色主题](docs/screenshots/10-dark-theme.png) |

| 设置与画质 | 标注 | 双联对比 |
|---|---|---|
| ![设置](docs/screenshots/08-settings.png) | ![标注](docs/screenshots/07-annotations-done.png) | ![双联对比](docs/screenshots/09-dual-pane.png) |

> 截图摄于早期版本，界面细节以当前 2.0 为准。

**项目状态 — 维护态（Maintenance Mode）**：`2.0` 功能已完整收口，项目现已转入**维护态**——仅接收明确的 Bug 修复与关键兼容性问题，不再规划大型功能扩张（不引入深度学习分割模型、不自研新格式解码器、不做云端协作）。界面支持**简体中文 / English 实时切换**，安装包未做代码签名。**仅供科研与教学使用，不用于临床诊断**，详见[定位说明](#定位说明与-qupath-的区别)、[已知限制](#7-已知限制)与[免责声明](#免责声明)。

### 定位说明（与 QuPath 的区别）

TT SlideViewer 的定位非常克制：**一台 Windows 电脑上免装 JVM、免配 Python、双击即开的轻量离线 WSI 快速看片与标注工具**（安装包仅约 5 MB，已内置 OpenSlide 4.0.1）。

- **适合用 TT SlideViewer 的场景**：日常快速打开 `.mrxs / .svs / .ndpi / .tif` 等切片流畅浏览、双联配准对比、按物镜倍率截论文图（含比例尺与标注）、做常规长度/面积/角度测量与 GeoJSON/CSV 标注，或用纯 Rust 经典染色解混（Ruifrok-Johnston + DoG）快速预览 H&E / IHC 细胞核密度与阳性率；
- **更适合用 QuPath / 专业分析平台的场景**：需要大规模批量脚本分析、深度学习核分割（Cellpose / StarDist / InstanSeg）、复杂多通道荧光定量或全套科研管线时，请直接使用 [QuPath](https://qupath.github.io/)。

---

## 1. 快速开始

环境要求：Node.js ≥ 18、npm、Rust stable（MSVC 工具链）、Windows 10/11（WebView2 运行时由安装包 `downloadBootstrapper` 兜底）。

```bash
npm install          # 安装前端依赖
npm run tauri dev    # 开发模式（Vite 热更新 + Rust 增量编译）
npm run release      # 打包（先升补丁号，源码 / crate / 安装包三处版本一致）
```

打包产物（NSIS 安装器，`currentUser` 模式免 UAC，双击即装）：

```
src-tauri/target/release/bundle/nsis/TT SlideViewer_<版本>_x64-setup.exe
```

测试与检查：

```bash
npm run typecheck                                    # TypeScript 类型检查
npm test                                             # 前端 Vitest（坐标/旋转翻转、图像调整、标注 I/O、几何等）
npm run build                                        # 前端生产构建
cd src-tauri && cargo test                           # Rust 单元测试（OpenSlide 绑定、存储、命令）
```

GitHub Actions 的 CI 跑的是同一组命令。推送 `v*` 标签会构建安装包并生成一份**草稿** Release，需要人工核对后再发布。

### 打开切片

- **数据目录**：在应用内选择一个目录，递归识别其中的 WSI 切片文件；侧栏支持按名称搜索、部位标签与牙位筛选。
- **单文件打开**：侧栏"打开文件"或欢迎页按钮直接选择单个切片文件（`.mrxs` 需同时保留同目录依赖文件，如数据集目录）。
- **拖放**：把切片文件或目录直接拖入窗口；切片文件直接打开，目录作为数据目录扫描。
- **最近打开**：单文件与目录浏览的记录保存在本机。
- 目录严格**只读**；设置、标注与导出只写入应用数据目录或用户明确选择的路径。

---

## 2. 支持的格式与引擎

| 项目 | 说明 |
|---|---|
| 引擎 | OpenSlide **4.0.1**，运行时动态加载 `libopenslide-1.dll`（`src-tauri/src/openslide.rs`） |
| DLL 查找 | `OPENSLIDE_DLL_PATH` 环境变量 → 可执行文件目录 → `resources/` 等相邻位置 |
| 许可证 | OpenSlide 采用 **LGPL-2.1**，许可证全文见 `src-tauri/resources/OPENSLIDE-LICENSE.txt` |
| 切片格式 | `.mrxs`、`.svs`、`.ndpi`、`.scn`、`.bif`、`.vms`、`.vmu`、`.tif` / `.tiff`、`.svslide` |
| 金字塔 | 使用切片自带的层级、实际下采样倍率（downsample）、瓦片尺寸与网格；自动按当前缩放选择最合适层级 |
| 拼接 | **原生零接缝**：OpenSlide 直接按逻辑坐标返回已拼接的瓦片，无需旧版 MIRAX 照片重叠带测量或接缝面板 |
| 标定 | 逐切片读取 µm/px（`mpp`）；未标定切片仍可查看，但测距/面积/比例尺按不可用处理 |

> 2.0 已彻底替换旧版直接解析 `Index.dat` 的方式，也不再需要 `seams.json` / `SeamPanel` / `useSeams` / `seam.rs` / `index.rs`。所有格式统一走 OpenSlide，旧版"`.mrxs` 损坏 / OpenSlide 无法打开 MIRAX"的说明已过期并删除。

应用数据位于 `%APPDATA%\com.tt.slideviewer\`：

| 文件 | 内容 |
|---|---|
| `settings.json` | 数据目录、缓存上限、默认缩放、主题、画质、状态栏开关等 |
| `annotations.json` | 统一的标注存储，按稳定 `slide.key` 分组；左右窗格共用同一份文件与保存队列 |
| `views.json` | "上次位置"记住的每张切片的中心与缩放 |

写入均先写临时文件、落盘、再替换，旧版本保留为 `.bak`；无法解析的文件改名为 `<文件名>.corrupt-<时间戳>` 原样保留，并在界面提示。

---

## 3. 功能清单

### 3.1 查看与导航
- 滚轮 / 双击以鼠标为锚点缩放；拖拽或方向键平移；按住空格在任何工具下临时平移；双击适合窗口。
- 自动切层、粗层祖先回退（低清先出）、缺失瓦片以画布底色填充不闪白；`requestAnimationFrame` + 脏标记驱动。
- 画质三档：标准 / 高清（默认）/ 极清，控制选层超采样倍率。
- 导航小地图：全片缩略 + 随旋转/翻转变化的真实视口四边形，点击跳转。
- **旋转与翻转**：统一仿射视口变换，支持自由角度旋转（`[` / `]` 每次 ±90°，Shift+0 重置）、水平/垂直翻转；瓦片、overlay、命中测试与标注重绘保持一致。
- **图像显示调整**：亮度、对比度、Gamma、饱和度实时 GPU 预览（仅作用于瓦片层，不影响标注 overlay），预设 默认 / H&E 增强 / 高对比 / 灰度；导出图像时按相同顺序对像素应用调整，保证所见即所得。
- 主题：浅色 / 深色 / 跟随系统；无边框自绘标题栏、8 方向缩放热区、单实例、最小 1024×680。

### 3.2 切片信息
- **Label / Macro 查看与切片元数据**：标题栏信息按钮或 `I` 打开切片信息面板，查看厂商、物镜倍率、尺寸、层数、MPP、Label / Macro 关联图像以及 OpenSlide 元数据属性表。
- **标准物镜倍率预设**：`MagPresetBar` 根据切片物镜倍率提供 2× / 4× / 10× / 20× / 40× / 100× 等标准倍率快速跳转，并支持适应窗口、100% 实际像素与缩放按钮。

### 3.3 测量与标注
- **测距**：两点测量线，实时显示 µm / mm；端点可拖动，可在线段上添加编号标记；自定义比例尺（1/2/5 × 10ⁿ）。
- **完整测量套件**：测距 `M`、矩形面积 `R`、多边形面积 `G`、椭圆面积 `O`、折线长度 `L`、角度测量 `N`、箭头 `A`、自由绘制 `P`、文字 `T`。
- **细胞计数**：`C` 工具单击即计数，按类别（细胞核 / 阳性 / 阴性 / 核分裂 / 其他）着色，支持自定义标签与分类汇总。
- **ROI 自动计数**：选中矩形/多边形 ROI 或点击 `框选自动计数`，支持 H&E 细胞核与 IHC H-DAB 模式；拖动灵敏度、核直径、粘连拆分与 DAB 阈值实时预览检出点，一键采纳为可手动增删的计数标注，并可随标注 CSV 导出密度、阳性率等汇总。
- **标注编辑**：点击选中、拖动移动、控制点调整几何形状、颜色与备注编辑；形状标注可以添加/清空备注文字；删除选中项；隐藏单项或全部；撤销 / 重做（每张切片独立历史）。
- **标注面板**：列表、搜索/筛选、选中跳转、重命名、颜色、单项显隐、清空全部与计数统计。
- **CSV / GeoJSON 导入导出**：测量与计数结果导出 CSV；全部标注导出/导入 GeoJSON（含坐标、类别、颜色与单位信息）。

### 3.4 导出
- **ROI 导出**：当前视野或拖拽框选区域；可选目标层级、PNG / JPEG 格式。
- **叠加导出**：可包含标注 overlay、自适应比例尺，支持复制到剪贴板或保存到磁盘。
- 导出时自动应用图像显示调整（与屏幕预览一致）。

### 3.5 双联对比与配准
- 可拖动分隔条并排显示两张切片；右侧可随时切换切片。
- **双联配准锁定**：顶部居中胶囊栏提供「配准已锁定 / 自由对齐」切换；锁定后根据两窗格当前中心偏移、缩放比与旋转差建立配准关系，任一侧平移/缩放/旋转都会同步另一侧（按切片空间配准，而非屏幕归一化位置）。
- **自由对齐**：未锁定时两侧独立移动。
- **重置对齐**：按两侧组织 bbox 居中并以共同适应缩放对齐，清零旋转/翻转与配准偏移。
- **左右窗格均可标注**：点击任一窗格切换焦点；工具、标注列表、状态栏、倍率栏、撤销/重做、文本对话框、清除、导入导出与删除都作用于当前聚焦窗格；两侧标注统一存入同一 `annotations.json`，按各自切片 key 隔离。
- 顶部显示简洁的窗格标识：左侧切片名与活动指示，右侧切片下拉切换与活动指示。

### 3.6 明确不做
全片拼接导出、多通道荧光、Z-stack、云端上传、AI 分析。

---

## 4. 架构

```
┌──────────────────────────────────────────────────┐
│ Tauri 窗口（唯一进程）                             │
│  WebView (React)            Rust Core            │
│  ┌────────────────┐ invoke  ┌──────────────────┐ │
│  │ Canvas 渲染器   │ ──────► │ OpenSlide 4.0.1  │ │
│  │ UI / 标注 / 面板│ ◄────── │ 动态绑定 + 瓦片   │ │
│  └────────────────┘ 二进制   │ 区域读取 + 元数据 │ │
│                              └────────┬─────────┘ │
└───────────────────────────────────────┼───────────┘
                                        ▼
                      libopenslide-1.dll / WSI 文件（只读）
```

- Rust 侧 `src-tauri/src/openslide.rs` 运行时解析 OpenSlide 导出函数（含关联图像与属性读取），`slide.rs` 封装切片句柄与信息查询，`commands.rs` 提供 IPC 命令，`store.rs` 负责安全持久化。
- 瓦片通过 `tauri::ipc::Response` 返回裸字节（不 base64），单次批量上限 256 片 / 12 MiB；前端按 128 片分条节流请求并去重。
- `src-tauri/src/cell_detect.rs` 实现纯 Rust 染色解混（H&E / IHC H-DAB）与多尺度 DoG 自动细胞核检测。
- 前端 `TileCache`（`src/lib/tileCache.ts`）将瓦片解码为 `ImageBitmap`，LRU 淘汰并调用 `bmp.close()` 释放显存。
- 渲染器（`src/components/ViewerCanvas.tsx`）：双 canvas（瓦片层 + 标注 overlay），支持设备像素比、旋转/翻转仿射变换、像素对齐（90° 倍数）与抗裂平滑、GPU 滤镜预览；overlay 与命中测试统一通过 `src/lib/coords.ts` 的仿射坐标换算。
- 标注状态（`src/hooks/useSlide.ts`）：单一 `annotations.json` 文件，带防抖/串行化的 `SaveQueue`，按切片 key 支持主/副窗格与每 key 独立撤销历史。

---

## 5. 快捷键

应用内按 `F1` 或 `?` 可随时打开同一份表。输入框聚焦时，所有按键交给输入框。

| 按键 | 功能 |
|---|---|
| 滚轮 / 双击 | 以鼠标位置为中心缩放 |
| 拖拽 / `↑` `↓` `←` `→` | 平移（`Shift` + 方向键更快） |
| 按住 `空格` 拖拽 | 任何工具下临时平移 |
| `+` / `=` · `-` / `_` | 放大 / 缩小（×1.35） |
| `0` | 适应窗口 |
| `[` / `]` | 聚焦窗格逆时针 / 顺时针旋转 90° |
| `Shift` + `0` | 重置聚焦窗格的旋转与翻转 |
| `F` | 全屏 |
| `V` | 双联对比（点击窗格切换焦点） |
| `H` | 平移 |
| `M` | 测量距离 |
| `G` · `O` · `L` · `N` | 多边形面积 · 椭圆面积 · 折线长度 · 角度测量 |
| `C` | 计数标记 |
| `R` · `A` · `P` · `T` | 矩形 · 箭头 · 自由绘制 · 文字 |
| `I` | 切片信息 / Label / Macro / 元数据 |
| `Enter` / 双击 | 结束多边形或折线绘制 |
| `Ctrl`+`Z` | 撤销聚焦窗格上一步标注操作 |
| `Ctrl`+`Shift`+`Z` / `Ctrl`+`Y` | 重做 |
| `Delete` / `Backspace` | 删除聚焦窗格选中的标注 |
| `Esc` | 取消当前操作 / 关闭弹层，回到平移 |
| `Ctrl`+`S` | 导出当前聚焦窗格视图 |
| `F1` / `?` | 快捷键表 |

再按一次当前工具的按键回到平移。视图旋转、翻转与显示调整也可在右上角「调整」浮层中操作。

---

## 6. 目录结构

```
tt-slideviewer/
├─ README.md                     # 英文文档
├─ README.zh-CN.md               # 中文文档（本文件）
├─ CHANGELOG.md                  # 版本变更
├─ docs/screenshots/             # README 截图（匿名演示数据）
├─ docs/SEAM_CORRECTION.md       # 旧版 MIRAX 接缝方案存档（2.0 不再使用）
├─ src/
│  ├─ App.tsx                    # 应用骨架：设置、快捷键、导出、双联配准、焦点窗格
│  ├─ components/
│  │  ├─ ViewerCanvas.tsx        # Canvas 渲染器、旋转/翻转、滤镜预览、overlay 与导出
│  │  ├─ AdjustmentsPopover.tsx  # 图像显示调整与旋转/翻转浮层
│  │  ├─ AnnotationPanel.tsx     # 标注列表、统计、导入导出
│  │  ├─ AutoCountPanel.tsx      # 框内自动细胞/细胞核计数实时调参面板
│  │  ├─ ExportDialog.tsx        # ROI / 叠加 / 格式 / 剪贴板导出
│  │  ├─ SlideMetaModal.tsx      # Label / Macro 与元数据查看
│  │  ├─ Minimap.tsx             # 旋转视口四边形导航小地图
│  │  ├─ ToolBar.tsx             # 工具栏与物镜倍率预设
│  │  ├─ ShortcutHelp.tsx        # 快捷键表
│  │  ├─ SplitPane.tsx           # 双联分栏
│  │  ├─ StatusBar.tsx / TitleBar.tsx / SettingsDialog.tsx / SlideList.tsx / ResizeHandles.tsx
│  │  └─ ui/                     # 通用 UI 组件（MorphingDialog、SpringSelect 等）
│  ├─ hooks/
│  │  ├─ useSlide.ts             # 切片列表/信息与按 key 的标注存储/撤销历史
│  │  └─ useViews.ts             # "上次位置"
│  └─ lib/
│     ├─ coords.ts               # 仿射视口数学、层级选择、可见区域 AABB、比例尺
│     ├─ imageAdjust.ts          # Gamma LUT、像素调整、预设
│     ├─ geometry.ts / annotationDraw.ts / annotationIO.ts
│     ├─ magnification.ts / slideKey.ts / saveQueue.ts / tileCache.ts
│     ├─ ipc.ts                  # invoke 封装 + 二进制帧解析
│     └─ toastQueue.ts / theme.ts / types.ts / utils.ts
└─ src-tauri/
   ├─ resources/libopenslide-1.dll
   ├─ resources/OPENSLIDE-LICENSE.txt
   └─ src/
      ├─ main.rs / lib.rs        # 入口、插件注册、命令表
      ├─ openslide.rs            # OpenSlide 4.0.1 动态绑定
      ├─ slide.rs                # 切片句柄、信息与区域读取
      ├─ cell_detect.rs          # 纯 Rust 染色解混与 ROI 自动细胞计数
      ├─ commands.rs             # IPC 命令
      └─ store.rs                # 应用数据安全读写
```

---

## 7. 已知限制

- **依赖 OpenSlide 支持的格式与切片完整性**：损坏、缺文件（如 `.mrxs` 缺少依赖目录）或不支持的压缩方式无法打开；具体行为以 OpenSlide 4.0.1 为准。
- **界面语言**：支持简体中文与 English 实时切换（标题栏一键切换或在设置中选择「跟随系统 / 简体中文 / English」）；目前仅支持 Windows。
- **未签名安装包与 SmartScreen 提示**：本安装包没有购买商业代码签名证书。Windows 首次运行时会弹出 SmartScreen「Windows 已保护你的电脑 / 未知发布者」拦截提示，属于正常现象：点击弹窗中的 **「更多信息」→「仍要运行」** 即可继续安装；如需自行核验，可直接对照 Release 页面公示的 SHA256 或自行从本仓库源码 `npm run tauri build` 构建。
- **没有在全新机器上测过安装**：无 WebView2 时的自动安装、不同 DPI 与多显示器组合、Windows 10 未完整覆盖。
- **内存高于缓存预算**：状态栏缓存统计只计瓦片位图自身大小，进程实际内存还包含 WebView2 与解码开销；内存紧张时请在设置中降低缓存上限。
- **导出旋转视图**：ROI 导出按当前可见区域的轴对齐包围盒读取原始像素，不烘焙屏幕旋转/翻转角度；像素级显示调整会应用到导出图像。
- **双联配准为 2D 仿射近似**：锁定关系基于两窗格当前中心偏移、缩放比与旋转差；横向翻转不计入配准关系，重置对齐会清除翻转。

## 隐私声明

本仓库不含任何患者数据。README 截图中的切片名已替换为匿名编号格式，未提交任何临床信息、患者姓名或原始切片命名。

## 免责声明

本软件按"原样"提供，**仅供科研与教学使用，不用于临床诊断**，不附带任何形式的担保。请遵守所在机构关于人类标本数字切片使用与展示的规定。

## 许可证

- 本项目：[MIT](LICENSE)
- OpenSlide（`libopenslide-1.dll`）：[LGPL-2.1](src-tauri/resources/OPENSLIDE-LICENSE.txt)
