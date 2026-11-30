# TT SlideViewer

[English](README.md)

MIRAX（3DHISTECH Pannoramic）病理切片的 Windows 桌面查看器。针对原始 `.dat` 瓦片数据（`.mrxs` 已损坏，见 3.1 节）直接解析 Index.dat、按坐标流式渲染 JPEG 瓦片，支持 9 级金字塔缩放、相机照片重叠带的接缝校正、µm 级测距、标注持久化与 PNG 导出。

技术栈：Tauri v2 + React 19 + TypeScript + Vite 5 + Tailwind CSS + easyui（shadcn registry）+ Canvas 2D 自绘渲染器。**不引入 Python / 本地 HTTP 服务 / sidecar 进程**（见第 4 章）。

| 切片库 | 深度放大（L0，206%，0.274 µm/px） | 深色主题 |
|---|---|---|
| ![切片库](docs/screenshots/01-slide-library.png) | ![深度放大](docs/screenshots/03-deep-zoom-nuclei.png) | ![深色主题](docs/screenshots/10-dark-theme.png) |

| 设置与画质 | 标注 | 双联对比 |
|---|---|---|
| ![设置](docs/screenshots/08-settings.png) | ![标注](docs/screenshots/07-annotations-done.png) | ![双联对比](docs/screenshots/09-dual-pane.png) |

> 截图摄于 1.2 版。1.3 的界面只有细节不同：工具栏按钮带快捷键提示，侧栏的部位标签与牙位筛选分成两行，标题栏多了一个快捷键按钮。

> **安装包约 2 MB。** 无后端进程、无本地端口，关窗即完全退出。

**当前状态**：可自用的工程版本，不是经过验证的临床软件。只在一台扫描仪的同一批切片上验证过，安装包没有数字签名，界面只有中文。详见[已知限制](#9-已知限制)与[免责声明](#免责声明)。

---

## 1. 快速开始

环境要求：Node.js ≥ 18、npm、Rust stable（msvc 工具链）、Windows 10/11（WebView2 运行时由安装包 downloadBootstrapper 兜底）。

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
npm run typecheck                                    # TypeScript
npm test                                             # 前端单元测试（坐标换算、接缝几何、提示队列）
cd src-tauri && cargo test                           # Rust 单元测试（索引解析、存储、接缝测量）
```

GitHub Actions 的 CI 跑的是同一组命令。推送 `v*` 标签会构建安装包并生成一份**草稿** Release，需要人工核对后再发布。

数据完整性自测（解析数据目录下全部切片，校验层级金字塔与每片 JPEG 的首尾标记）：

```bash
cd src-tauri
cargo run --release --example validate -- <DATA_ROOT 路径> [--anonymize] [--seams]
```

`--anonymize` 输出时不带切片文件夹名；`--seams` 顺带把每张切片的照片边界测一遍，打印重叠量的统计。

---

## 2. 数据准备与 DATA_ROOT 配置

DATA_ROOT 是病例库根目录：**其直接子目录**中每个含 `Index.dat` 的文件夹被识别为一张切片。

```
DATA_ROOT/                     ← 软件里选择这一层
├─ Case 01 G1 Palate/          ← 每张切片一个文件夹（命名随意）
│  ├─ Index.dat                ★ 必需——瓦片索引表
│  ├─ Slidedat.ini             扫描参数（含 µm/px 标定）
│  └─ Data0000.dat … Data0021.dat   像素数据（连续 JPEG 瓦片流）
├─ Case 02 G2 Palate/
└─ …
```

要点：

- **ZIP 压缩包不能直接挂载**——先解压到磁盘上的真实文件夹，再选择切片文件夹的父级目录；
- `.mrxs` 文件会被忽略（本数据集里它是损坏的，应用从不读它）；
- 切片文件夹之间不得互相嵌套；
- **应用对数据目录严格只读**——设置、标注与导出只写入应用数据目录和用户明确选择的路径。任何情况下不得"修复/重命名/迁移" DATA_ROOT 里的文件；
- 识别不了的文件夹（没有 `Index.dat`、索引尺寸异常等）不会被悄悄跳过：侧栏会提示有几个，可展开看原因。

三种配置方式（优先级从高到低）：

1. **应用内**：侧栏底部"更换目录"按钮或设置面板；
2. **环境变量** `TT_SLIDE_DATA_ROOT`；
3. **自动探测**：可执行文件向上 4 级父目录下的 `DATA/`，或工作目录（及其父目录）下的 `DATA/`。

切片文件夹命名会自动解析出编号 / 牙位 / 部位用于列表展示与筛选：编号取名字里的纯数字段，牙位识别 `G<数字>`，部位识别 `腭` / `牙龈` / `Palate` / `Gingiva`。

---

## 3. 数据格式说明

以下事实来自对本数据集 16 张切片、约 24.9 万片瓦片的实测，实现在 `src-tauri/src/index.rs`。换一批数据时**先跑 `validate`**，不要假定这些数值仍然成立。

### 3.1 `.mrxs` 是坏的，必须忽略

`.mrxs` 文件开头是 `FF D8`（JPEG 魔数）而非 `MRXS`——它只是预览图被改了名。**不要接入 OpenSlide / QuPath 的 MRXS 读取器，它们都会失败。** 本应用完全不读该文件。

### 3.2 Index.dat 解析要点

文件物理结构：**325 字节固定头**（`"01.02"` + 32 字节 slideId + 填充）+ 之后按 **2048 字节一页、每页 128 条、每条 16 字节** 组织。每条 = 4 个 uint32 小端。（实现上按连续 16 字节记录读取即可，页边界无影响。）

**条目有两种字段布局（字段互为旋转）：**

| 布局 | 字段顺序 |
|---|---|
| A | `(key, offset, length, fileno)` |
| B | `(length, fileno, key, offset)` |

按 data 文件为单位投票判定布局：统计第 4 字段 / 第 2 字段等于该 fileno 的条目数，多者为该文件的实际布局。不要写死"奇数文件 A、偶数文件 B"。

**层级判定**：不依赖固定映射表（各切片可能不同），由 key 的 2-adic valuation（key 中因子 2 的个数）直方图推断——level-k 的 key 必是 `2^k` 的倍数，且约半数不是 `2^(k+1)` 的倍数，取直方图峰值下界。1 号切片实测为 9 层（L0–L8）。

**坐标解码**：

```
t = key >> level
x = t % IMAGENUMBER_X      // 本数据集为 296，取自这张切片自己的 Slidedat.ini；
y = t / IMAGENUMBER_X      // 它不是"本层列数"，绝不能换成 max(x)+1
```

瓦片尺寸取自瓦片自己的 JPEG 帧头（本数据集 303 × 253）。层 k 的瓦片 (x, y) 覆盖 0 层像素 `[x·tileW·2^k, y·tileH·2^k]`，各层天然对齐，全部换算到"0 层坐标系"这一虚拟画布再映射。

**几何参数按切片读取，不写死。** 1.2 及之前把 303×253、296×792、9 层、0.274 µm/px 当作常量；现在每张切片的瓦片尺寸、网格宽高、层数、µm/px 都从它自己的文件里读。`Slidedat.ini` 里没有 `MICROMETER_PER_PIXEL_X` 时标定值记为未知，**这张切片的测距禁用**，不会套用别的切片的数值。

**其余校验与容错**（`index.rs` 与 `slide.rs`）：

- 条目中的 `length` 字段不可靠（描述的是上一片），实际长度由相邻 offset 差重算，读取时以 `FF D9`（EOI）截断；
- 采样若干 offset 探针验证 `FF D8 FF`（SOI）；若存在固定小漂移（个别文件头被截断所致）则整体修正；
- 非瓦片库的 dat（预览图、XML、直方图）因 SOI 命中率不足被自动剔除；
- 解码出来尺寸不对的瓦片被跳过并报告，层级越界返回错误——都不会让进程退出。

### 3.3 层级表（1 号切片实测）

| level | 瓦片数 | x 范围 | y 范围 | 层像素尺寸 |
|---|---|---|---|---|
| 0 | 9983 | 80–199 | 128–591 | 36360 × 117392 |
| 1 | 3584 | 40–103 | 64–295 | 19392 × 58732 |
| 2 | 1471 | 16–55 | 32–151 | 12120 × 30360 |
| 3 | 704 | 8–31 | 16–79 | 7272 × 16192 |
| 4 | 383 | 0–15 | 8–39 | 4848 × 8096 |
| 5 | 192 | 0–7 | 0–23 | 2424 × 6072 |
| 6 | 64 | 0–4 | 0–12 | 1515 × 3289 |
| 7 | 21 | 0–2 | 0–6 | 909 × 1771 |
| 8 | 7 | 0–1 | 0–3 | 606 × 1012 |

**0–4 层稀疏**（只存有组织内容的瓦片，大量空白不存），**5–8 层完整矩形**。因此必须按 (x, y) 定位放置，绝不能按文件内瓦片先后顺序依次铺。

### 3.4 为什么不能拼整图

0 层约 **42.7 亿像素**（36360 × 117392），未压缩 RGB 约 **12.8 GB**——任何"先拼全景大图再显示"的做法都会内存爆炸。正确做法：瓦片本就是现成 JPEG，按视口所需坐标范围取出原样透传给前端流式渲染。同理，本应用明确不做全片拼接导出。

### 3.5 相机照片重叠与接缝校正

原理、数据结构与适用边界见 **[docs/SEAM_CORRECTION.md](docs/SEAM_CORRECTION.md)**。一句话：

> **文件给位置，测量给宽度。** `Slidedat.ini` 的 `CameraImageDivisionsPerSide = 8` 说明一张相机照片占 8×8 块瓦片，所以重复带只可能出现在第 8、16、24… 块瓦片之后；唯一要实测的是每条边界重复了多少像素。

- `IMAGE_OVERLAP_MICROMETERS_X/Y = 0`：保存后的瓦片本身不重叠；重叠只发生在相邻照片之间，本数据集实测 126–137 个 L0 像素（约 35 µm）。标称值 `COMPRESSED_STITCHING_ORIG_CAMERA_TILE_OVERLAP_X/Y = 144` 是相机"想去的位置"，不是实际位置。
- 打开切片先出图，后台 2–5 秒只测这些照片边界，结果按 **L0 单一表**存进 `seams.json`，同一切片下次不再分析。其余各层由这一张表派生。
- 渲染时每条边界换算成当前层的精确浮点位置，每块瓦片拆成若干段，跳过重复带且相邻段的目的坐标严格相接。**不要**把照片之间的位移硬塞成单块瓦片的位置偏移——那会在垂直方向的瓦片网格上挖出空隙。
- 测距的长度在校正后的坐标上计算：跨过照片边界的测量线不会把被裁掉的重复带算进去（1.3 修正；此前每跨一条边界多出约 35 µm）。边界还没测完的几秒内测距不可用。

---

## 4. 架构

**没有独立后端进程**：不开 HTTP 服务、不占端口、不起 sidecar。关窗 = 进程退出 = 一切结束。所有磁盘 I/O 在 Rust 侧完成，前端不申请 `fs` 权限（`capabilities/default.json` 只授予窗口、dialog、opener、window-state 的必要权限）。

```
┌───────────────────────────────────────────────┐
│  Tauri 窗口（唯一进程）                         │
│  WebView (React)           Rust Core           │
│  ┌───────────────┐  invoke  ┌────────────────┐ │
│  │ Canvas 渲染器   │ ───────►│ 索引解析/缓存    │ │
│  │ UI / 标注      │ ◄─────── │ 瓦片 seek+read │ │
│  └───────────────┘  二进制   └───────┬────────┘ │
└──────────────────────────────────────┼─────────┘
                                       ▼
                                DATA_ROOT/*.dat
```

**瓦片走 `tauri::ipc::Response` 返回裸字节（不 base64）。** 批量帧格式（小端）：

```
[u32 tile_count]
repeat tile_count:
  [u32 x][u32 y][u32 byte_len][byte_len 字节 JPEG]
```

单次上限 600 片；前端有节流与 in-flight 去重。

**前端缓存**：瓦片解码为 `ImageBitmap`（解码不占主线程），存全局 `TileCache`（`src/lib/tileCache.ts`）LRU 淘汰，预算默认 400 MB（设置中可选 128–2048 MB），淘汰时调用 `bmp.close()` 真正释放显存。

**应用数据**在 `%APPDATA%\com.tt.slideviewer\`，共四个文件：

| 文件 | 内容 |
|---|---|
| `settings.json` | 设置：`root`、`cache_mb`、`default_zoom`（`fit` / `actual` / `last`）、`theme`（`light` / `dark` / `system`）、`quality`（`standard` / `high` / `ultra`）、`show_status`、`show_cache` |
| `annotations.json` | 标注，按切片 id 分组 |
| `seams.json` | 接缝表，按切片 id 分组；`mode` 为全局开关 |
| `views.json` | "上次位置"记住的视野；可随时删除 |

写入都是**先写临时文件、落盘、再替换**，被替换的旧版本留作 `.bak`。读不懂的文件不会被覆盖：它被改名为 `<文件名>.corrupt-<时间戳>` 原样保留，应用从空文件启动，并在界面上报告这件事和文件去了哪里。

**IPC 命令清单**（`src-tauri/src/commands.rs`）：

| 命令 | 说明 |
|---|---|
| `list_slides(root)` | 扫描 DATA_ROOT，返回切片列表**和**识别不了的文件夹 |
| `warm_slides(ids)` | 后台预解析，打开切片零等待 |
| `slide_info(id)` | 各层 bbox / 像素尺寸 / µm/px / 瓦片尺寸 / 网格宽高 / 照片分块数 |
| `get_tiles(id, level, x0, y0, x1, y1)` | 批量取瓦片，返回上述二进制帧 |
| `slide_thumb(id, kind)` | 小地图 / 列表缩略图（粗层 RGBA 合成，`[u32 w][u32 h][RGBA]`） |
| `default_root()` | DATA_ROOT 自动探测 |
| `save_export(path, bytes)` | 导出 PNG 落盘（用户选择路径） |
| `load_annotations` / `save_annotations` | 标注读写 |
| `load_settings` / `save_settings` | 设置读写 |
| `load_views` / `save_views` | "上次位置"读写 |
| `seam_config` / `seam_save_config` | 接缝表读写 |
| `seam_detect` / `seam_measure` | 后台测量照片边界 / 单条边界的重叠量 |

渲染器要点（`src/components/ViewerCanvas.tsx`，双 canvas：瓦片层 + 标注 overlay 层）：

- 视口 `{scale, tx, ty}`，scale = 屏幕像素 / 0 层像素；自动切层按倍率选最合适且实际存在的层；
- 目标层瓦片未到位时回退绘制已缓存的粗层祖先（低清先出，不闪空白格）；缺失瓦片以画布底色填充，不闪白；
- 预取：视口外扩 2 片，同时保持粗层热备；
- `requestAnimationFrame` + 脏标记驱动，静止不重绘，单帧绘制异常不中断渲染循环；
- backing store 按 `devicePixelRatio` 放大，高 DPI 不发虚；瓦片按精确浮点边界拆成多段绘制、跳过照片重复带（见 3.5）；
- 缩放锚点跟随鼠标位置（滚轮 / 双击均如此）。

---

## 5. 功能清单

- **接缝校正**：打开即出图，后台测量照片边界并原地应用；状态栏 chip 显示进度与结果。可以关闭、整片清除（清除后保持清除，重启不会偷偷重新分析）、手动增删边界、对整个文件夹批量分析。**清除可撤销。**
- **一份撤销历史**：标注和接缝操作共用 `Ctrl+Z` / `Ctrl+Shift+Z`，本次会话内有效。
- **形状标注**：矩形 / 箭头 / 自由绘制 / 文字。点击选中（箭头点杆、矩形点边、自由线点线条都行），拖动移动，可加一段备注文字，`Delete` 删除。
- **测距**：两点测量线，实时显示 µm / mm，长度按校正后的图像计算；测点可拖动，线上可加带编号的标记。另有自适应比例尺（1/2/5 × 10ⁿ）。
- **画质三档**：标准 / 高清（默认）/ 极清，控制选层超采样倍率。
- **切片列表**：缩略图 + 名称，关键字搜索，按部位标签页与牙位下拉筛选。
- **查看器**：滚轮 / 双击缩放（鼠标为锚点）、拖拽或方向键平移、**按住空格在任何工具下临时平移**、自动切层、切层无跳变。
- **导航小地图**：右下角全片缩略 + 视野框，点击跳转。
- **PNG 导出**：当前视野或框选区域，按当前层级 1:1 像素导出。
- **双联对比**：左右并排（可拖动分隔条），右侧切片可切换；**两栏都做接缝校正**，缩放平移双向同步。标注与测量只在左栏进行。
- **"上次位置"**：默认缩放选"上次位置"时，每张切片回到上次离开时的视野。
- **状态栏**：当前层级、缩放倍率、鼠标处 0 层坐标、缓存命中率与占用量（可开关）。
- **主题**：浅色 / 深色 / 跟随系统。
- **窗口**：无边框 + 自绘标题栏（拖拽、双击最大化、Win11 贴边分屏）、8 方向边缘缩放热区、单实例（二次启动激活已有窗口）、窗口尺寸位置记忆、最小 1024×680。

明确不做（会 OOM 或超出范围）：全片拼接导出、多通道荧光、Z-stack、云端上传、AI 分析。

---

## 6. 快捷键

应用内按 `F1` 或 `?` 可随时打开同一份表。输入框获得焦点时，所有按键交给输入框。

| 按键 | 功能 |
|---|---|
| 滚轮 / 双击 | 以鼠标位置为中心缩放 |
| 拖拽 / `↑` `↓` `←` `→` | 平移（`Shift` + 方向键更快） |
| 按住 `空格` 拖拽 | 任何工具下临时平移 |
| `+` / `=` · `-` / `_` | 放大 / 缩小（×1.35） |
| `0` | 适应窗口 |
| `F` | 全屏 |
| `V` | 双联对比 |
| `H` | 平移 |
| `M` | 测量距离 |
| `R` · `A` · `P` · `T` | 矩形 · 箭头 · 自由绘制 · 文字 |
| `Ctrl+Z` | 撤销上一步（标注或接缝操作） |
| `Ctrl+Shift+Z` / `Ctrl+Y` | 重做 |
| `Delete` / `Backspace` | 删除选中的标注；没有选中时删除最后一条 |
| `Esc` | 取消当前操作，回到平移 |
| `Ctrl+S` | 导出当前视图 |
| `F1` / `?` | 快捷键表 |

再按一次当前工具的按键回到平移。

---

## 7. 目录结构

```
tt-slideviewer/
├─ README.md                    # 英文文档
├─ README.zh-CN.md              # 中文文档（本文件）
├─ CHANGELOG.md                 # 版本变更
├─ LICENSE
├─ docs/
│  ├─ SEAM_CORRECTION.md        # 接缝校正的完整说明
│  └─ screenshots/              # README 截图（匿名演示数据）
├─ .github/workflows/           # CI 与 Release
├─ package.json
├─ vite.config.ts
├─ tailwind.config.js / postcss.config.js
├─ components.json              # shadcn / easyui registry 配置
├─ index.html / app-icon.png
├─ src/
│  ├─ main.tsx
│  ├─ App.tsx                   # 应用骨架：设置加载、快捷键、导出、撤销历史、双联
│  ├─ components/
│  │  ├─ TitleBar.tsx           # 自绘标题栏（最小化/最大化/关闭、主题切换、拖拽区）
│  │  ├─ ResizeHandles.tsx      # 无边框窗口 8 方向缩放热区
│  │  ├─ ViewerCanvas.tsx       # Canvas 渲染器 + 测量/标注 overlay + 标注的选中与拖动
│  │  ├─ SlideList.tsx          # 切片列表（搜索/部位/牙位筛选、识别不了的文件夹提示）
│  │  ├─ SeamPanel.tsx          # 接缝面板
│  │  ├─ ShortcutHelp.tsx       # 快捷键表
│  │  ├─ Minimap.tsx            # 导航小地图
│  │  ├─ ToolBar.tsx            # 浮动工具栏
│  │  ├─ StatusBar.tsx          # 状态栏
│  │  ├─ SettingsDialog.tsx     # 设置面板
│  │  ├─ SplitPane.tsx          # 双联对比分栏
│  │  └─ ui/                    # easyui（shadcn registry）copy 进来的组件
│  ├─ hooks/
│  │  ├─ useSlide.ts            # 切片列表 / 切片信息 / 标注持久化
│  │  ├─ useSeams.ts            # 接缝配置、后台分析、接缝的撤销步
│  │  └─ useViews.ts            # "上次位置"
│  ├─ lib/
│  │  ├─ coords.ts              # 层级选择与坐标换算（全部收敛在此）
│  │  ├─ seam.ts                # 接缝几何：L0 边界 → 多段裁切
│  │  ├─ toastQueue.ts          # 提示的排队规则
│  │  ├─ ipc.ts                 # invoke 封装 + 二进制帧解析
│  │  ├─ tileCache.ts           # ImageBitmap LRU 缓存
│  │  ├─ theme.ts               # 浅/深/跟随系统主题
│  │  └─ motion-tokens.ts / types.ts / utils.ts
│  └─ styles/theme.css          # 设计 token（浅/深两套 CSS 变量）
└─ src-tauri/
   ├─ Cargo.toml                # release: lto + opt-level "s" + strip
   ├─ tauri.conf.json           # 无边框窗口 + CSP + NSIS 打包配置
   ├─ build.rs
   ├─ capabilities/default.json # 最小权限（无 fs）
   ├─ icons/
   ├─ examples/validate.rs      # 数据完整性校验 CLI
   └─ src/
      ├─ main.rs / lib.rs       # 入口、插件注册、命令表
      ├─ store.rs               # 应用数据文件的安全读写
      ├─ seam.rs                # 照片边界的重叠量测量
      ├─ index.rs               # Index.dat / Slidedat.ini 解析
      ├─ slide.rs               # 切片抽象：句柄懒开、EOI 截断读取、缩略图合成
      └─ commands.rs            # IPC 命令
```

---

## 8. 开发注意（踩坑记录）

1. 不要用 OpenSeadragon——瓦片不是正方形且 0–4 层稀疏缺片，等大正方形网格假设必然错位；
2. 不要用"偏移处是 FFD8"反推 fileno——大文件随机偏移极易撞上 JPEG 头，必须靠条目内 fileno 字段 + 投票；
3. 不要按瓦片在文件中的先后顺序铺图——稀疏层会得到"看似连贯但比例拉伸"的错图；
4. 不要建全尺寸画布 / 不要尝试拼整图（见 3.4）；
5. CSP 必须放行 `ipc:` 与 `blob:`（见 `tauri.conf.json`），否则 invoke 静默失败或瓦片渲染不出；
6. 中文 + 空格路径：前端一律传目录绝对路径 `id`，不做 URL 编码；
7. `transparent + decorations:false` 会失去系统原生边缘缩放，8 个热区（`ResizeHandles.tsx`）不可删；最大化时须去掉圆角与阴影，否则四角露透明缝；
8. 目标机器无 WebView2 时由 NSIS `downloadBootstrapper` 兜底安装（需联网一次）；
9. 自定义 CSS 必须收进 Tailwind 的 `@layer components`——无层 CSS 会按源顺序压过 utilities 层；
10. 大字节 IPC：瓦片下行用 `tauri::ipc::Response` 裸字节；PNG 导出上行用 base64 字符串；
11. 接缝位置来自文件结构，不要改成"对整幅图找接缝"的图像检测（见 `docs/SEAM_CORRECTION.md`）；所有坐标以 L0 记账，其它层由公式派生；
12. `tauri-plugin-window-state` 以物理像素还原窗口，高 DPI 屏上窗口会变小：`lib.rs` 里的 `enforce_minimum_window` 在 `setup` 钩子里把它拉回最小逻辑尺寸；
13. 配置里的窗口在 `setup` 钩子**之前**创建，依赖窗口的初始化要放在 `setup` 里或之后。

---

## 9. 已知限制

- **只验证过一份数据。** 全部实测来自同一台扫描仪（3DHISTECH Pannoramic）的同一批 16 张切片。其它型号、其它版本的 MIRAX 文件没有实测数据；结构字段缺失或数值不同时不做接缝校正，回到原始网格。
- **重叠宽度是量出来的，不是文件给的。** 边界位置由 `Slidedat.ini` 决定，每条边界重复多少像素靠像素相关实测。强周期性纹理可能误导它（合成纹理上出现过，真实组织上没有遇到）。`Data0015.dat` 里的厂商位置表没有解析。遇到照片边界处被撕开或重复，请在接缝面板里手动修正或关闭这张切片的校正。详见 `docs/SEAM_CORRECTION.md` 第 9 节。
- **安装包没有数字签名。** 首次安装时 Windows SmartScreen 会提示"未知发布者"，需要手动选择"仍要运行"。
- **没有在全新机器上测过安装。** 无 WebView2 时的自动安装、不同 DPI 与多显示器组合、Windows 10 都没有实测。
- **内存高于缓存预算。** 状态栏里的"缓存"是瓦片位图自身的大小；实测每 1 MB 缓存对应约 3 MB 进程内存。10 分钟连续浏览：缓存没填满时进程工作集约 1.25–1.3 GB，填满 400 MB 预算后约 1.5–1.65 GB，之后保持平稳；其余是 WebView2 自身的开销。内存紧张的机器可以在设置里把缓存预算调低。
- **界面只有中文，只支持 Windows。**
- 双联对比里标注与测量只在左栏进行。
- 截图摄于 1.2 版。

## 隐私声明

本仓库不含任何患者数据。README 截图中的切片名已替换为 `3 · G3 Palate` 这类匿名编号格式，未提交任何临床信息、患者姓名或原始切片命名。

## 免责声明

本软件按"原样"提供，**仅供科研与教学使用，不用于临床诊断**，不附带任何形式的担保。请遵守所在机构关于人类标本数字切片使用与展示的规定。

## 许可证

[MIT](LICENSE)
