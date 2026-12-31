# 变更日志 / Changelog

本文件记录每个版本的改动。版本号遵循 [语义化版本](https://semver.org/)。

Changes are recorded here per release, in Chinese with an English summary.

## [2.0.1] — 2026-12-31

**EN:** Maintenance-ready release. Adds lightweight Chinese / English UI switching (`Settings.lang` persisted alongside `localStorage` first-paint cache, one-click title-bar toggle, full coverage of core dialogs, panels, toolbars, and error prompts) and updates bilingual READMEs with honest positioning vs. QuPath, unsigned Windows SmartScreen guidance, and Maintenance Mode status.

### 新增与更新

- **轻量中英文 UI 实时切换**：新增零依赖 `src/lib/i18n.ts` 与 7 项单测；支持标题栏一键切换（`中 / EN`）及设置面板选择「跟随系统 / 简体中文 / English」，偏好持久化至 `settings.json`（兼容旧配置文件自动回退默认）。
- **文档与维护态收口**：同步更新中英文 README，补充与 QuPath 的定位对比、未签名 Windows 安装包 SmartScreen 首次运行指引，并正式声明项目进入维护态（Maintenance Mode）。

## [2.0.0] — 2026-12-29

**EN:** Major architecture upgrade. Replaces the custom MIRAX parser and correlation-based seam guessing with OpenSlide 4.0.1 (`libopenslide-1.dll`, dynamically loaded via `libloading` under LGPL-2.1), eliminating both horizontal overlap drift and up to 19 px perpendicular camera shear across all photo boundaries while adding native multi-format support (`.mrxs`, `.svs`, `.ndpi`, `.scn`, `.bif`, `.tif`). Fixes every high/medium frontend and backend bug discovered in audit (export coordinates, tile-batch truncation, slide-switch races, `TileCache` bitmap leaks, async tile/export I/O, LRU handle eviction, stable `quickhash-1`/`SLIDE_ID` persistence with automatic migration). Adds full digital-pathology viewer features: single-file & drag-and-drop opening, Label/Macro & metadata viewer, objective magnification presets (`1×–40×`), polygon/ellipse/polyline/angle measurements, manual & automatic ROI cell/nuclei counting (pure-Rust Ruifrok-Johnston H&E & IHC H-DAB deconvolution + live preview), annotation manager with Excel-friendly CSV & GeoJSON import/export, ROI export with overlays/scale bar/clipboard, unified affine view rotation & flip, dual-pane registration lock with right-pane annotations, and GPU image display adjustments.

### 重大变更（底座升级）

- **底层引擎切换为 OpenSlide 4.0.1**：通过 Rust `libloading` 运行时动态加载随包附带的单个 `libopenslide-1.dll`（8.3 MB，LGPL-2.1 合规）。直接读取扫描仪原始 `StitchingIntensityLayer` 逐照片二维坐标，彻底消除旧版 1D 接缝模型残余的横向漂移与最大 19 px 垂直剪切错位，打开即严丝合缝，不再需要后台接缝分析与手工补缝面板。
- **多格式病理切片支持**：原生支持 `.mrxs`、`.svs`、`.ndpi`、`.scn`、`.bif`、`.vms`、`.vmu`、`.tif/.tiff`、`.svslide`。
- **稳定切片标识与自动迁移**：标注与上次视野改按 `openslide.quickhash-1` / `SLIDE_ID` 存储，并自动迁移旧版按绝对路径保存的数据，移动目录或换电脑不再丢失标注。

### 新增

- **框内自动细胞/细胞核计数（纯 Rust 染色解混）**：支持选中任意矩形/多边形一键「自动计数」或直接「框选自动计数」；内置 Ruifrok-Johnston 颜色解混（**H&E 细胞核** + **IHC H-DAB 阳性/阴性阳性率**）与多尺度 DoG 粘连拆分；支持灵敏度、最小/最大核直径（µm）、粘连拆分与 DAB 阈值实时滑杆预览、细胞密度（个/mm²）即时统计，一键采纳为可手动补点/删点与 `Ctrl+Z` 整批撤销的计数点。
- **单文件打开、全窗口拖放与最近打开**：支持直接选择或拖入任意切片文件或目录打开，记录最近 8 条打开历史。
- **玻片标签（Label）、宏观全貌图（Macro）与元数据面板（`I`）**：一键查看扫描仪厂商、物镜倍率、mpp X/Y、物理毫米尺寸、金字塔层级与全部 OpenSlide 属性，并支持标签/全貌图 90° 旋转检查。
- **标准物镜等效倍率栏**：工具栏提供 `1× / 2× / 4× / 10× / 20× / 40× / 适应 / 1:1` 一键切换，状态栏同步显示等效物镜倍率。
- **完整几何测量与控制点编辑**：新增多边形（面积+周长）、椭圆（面积+周长+长短轴）、折线（累计长度）、角度测量与分类点计数；矩形同步显示宽×高与面积；所有形状选中后支持拖动顶点/角点缩放编辑与自由改色。
- **标注管理侧边面板与 CSV / GeoJSON 导入导出**：支持跳转定位、单项/全局显隐、改名改色、计数分类汇总，一键导出带 UTF-8 BOM 的 Excel 友好 CSV 测量表及无损 GeoJSON（支持重新导入）。
- **论文级 ROI 导出弹窗**：支持当前视野 / 框选区域、指定目标层级/倍率（2500 万像素上限保护）、PNG / JPEG、独立开关「叠加标注」与「叠加比例尺」，以及一键复制到剪贴板。
- **视图旋转与翻转**：统一仿射变换引擎支持 `[` / `]` 90° 旋转、自由角度旋转及水平/垂直翻转，标注、拖拽、小地图旋转视口框全程同步。
- **双联对比配准锁定与右栏标注**：支持先「自由对齐」独立平移/缩放/旋转两张连续切片，再「配准锁定」保持相对位置/倍率/角度联动；开放右栏标注、测距与活动焦点切换。
- **图像显示调节**：亮度、对比度、Gamma、饱和度实时 GPU 预览与预设（默认 / H&E 增强 / 高对比 / 灰度），导出图像同步应用相同调节。

### 修复

- 修复高倍/大屏下前端 400 块分批请求超过后端 256 块上限导致局部瓦片被误标为缺失、永久停留在模糊占位图的问题。
- 修复快速切切片时旧切片未清空导致“画 A 编 B”的竞态。
- 修复 `TileCache.put` 并发解码/清空时的 `ImageBitmap` GPU 内存泄漏。
- 修复粗层 fallback 瓦片开启 `imageSmoothingEnabled` 后未恢复导致清晰瓦片发虚的问题，以及边缘不足整块瓦片被拉伸的问题。
- 修复 `get_tiles` 与配置/导出落盘阻塞主线程或异步 worker 的问题；后端增加路径级并发写锁、唯一临时文件、毫秒级损坏隔离与导出路径安全校验。
- 后端切片缓存引入 LRU 上限（10 个句柄）与切目录自动释放，彻底解决 Windows 下数据目录被占用无法移动/删除的问题。
- 前端配置/标注/视野持久化改为串行保存队列防乱序覆盖；撤销栈改为按切片独立作用域；无选中按 `Delete`/`Backspace` 不再误删最后一条标注。
- 切片列表改用自然数字排序与完整文件名展示，牙科部位（腭/牙龈）与牙位（G1–G8）筛选改为自动识别按需显示。

## [1.3.0] — 2026-11-30

**EN:** A hardening release. Fixes a measurement error across photo boundaries (each crossed boundary inflated a line by ~35 µm), a window that came back too small on high-DPI displays, and several UI defects. Geometry is now read from each slide's own files instead of being hard-coded; app-data files are written safely and a damaged file is never overwritten; a bad tile or an out-of-range level is reported instead of ending the process. Shapes can be selected, moved and captioned; annotations and stitch operations share one undo history. First release with tests and CI.

### 修复

- **跨接缝测距偏大。** 画面早已按校正后的几何绘制，但长度是从原始坐标算的：每跨过一条照片边界，测量线多出约 35 µm（屏幕上 40 像素的线会读成 45.7 µm，实际 11.0 µm）。现在长度在校正后的坐标上计算，有单元测试和实机读数核对。
- **高 DPI 屏上窗口变小。** 窗口状态插件以物理像素还原尺寸，在 150% 缩放的屏幕上窗口回到 960×600。现在启动时拉回最小逻辑尺寸 1024×680。
- **报错被常规提示顶掉。** "标注文件损坏"出现两秒后被"已自动校正 40 处接缝"覆盖。现在同一时间只显示一条提示：报错逐条等到被读到，常规消息排在后面；文件路径完整换行显示；提示上移到浮动工具栏上方。
- 侧栏的部位标签与牙位筛选挤在同一行并重叠，现在分成两行。
- 总览图里的灰色块。
- 列表已经出来、第一张切片还在打开时，主区域误报"没有找到可用的切片"。
- 设置对话框在小窗口下"完成"按钮被裁掉一截。
- 选中形状后浮动工具条压在形状上边缘上（挡住备注，也抢走拖动），现在上方放不下时改放到下方。
- 接缝分析期间的测距。自动分析时工具栏按钮原本已禁用，但面板里"重新分析"的那几秒按钮和快捷键 `M` 都没有拦住，而此时画的测量线会存进未校正的坐标。现在两种分析期间按钮与 `M` 都不可用，并有说明。
- 状态栏坐标在图像静止、鼠标移动时不再冻结。
- 首张切片出图更快（缩略图合成移出主线程）。

### 变更

- **几何参数按切片读取。** 瓦片尺寸取自瓦片的 JPEG 帧头，网格宽高与照片分块数取自 `Slidedat.ini`，层数取自索引。没有标定值的切片测距禁用，不再套用别的切片的 0.274 µm/px。
- **存储安全。** 应用数据文件一律"先写临时文件、落盘、再替换"，旧版本留作 `.bak`。读不懂的文件改名为 `<文件名>.corrupt-<时间>` 原样保留，并在界面上报告。改名替换时若文件正被杀毒软件短暂占用，会等待约 0.3 秒重试，而不是直接报保存失败。
- **不再因一片瓦片崩溃。** release 构建不再使用 `panic = "abort"`；层级越界返回错误，尺寸不符的瓦片被跳过。
- **一份撤销历史。** 标注与接缝操作共用 `Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y`。撤销只回滚那一步动过的切片，后台分析在此期间新增的表会被保留。
- **"清除"是显式状态。** 清除某张切片的接缝校正后，重启也不会被自动重新分析；"重新分析"才恢复。
- **双联对比**：右栏也做接缝校正；缩放平移双向同步。
- 识别不了的文件夹（没有 `Index.dat`、索引异常）不再被悄悄跳过，侧栏提示数量并可展开查看原因。
- 工具栏按钮带快捷键提示；`M` 在未标定或分析中时给出说明而不是无声无息。

### 新增

- **形状标注的选中、移动与备注**：点击选中（箭头点杆、矩形点边、自由线点线条），拖动移动，加一段备注文字，`Delete` 删除。
- **按住空格**在任何工具下临时平移。
- **"上次位置"**：默认缩放选它时，每张切片回到上次离开时的视野。
- **快捷键表**（`F1` 或 `?`），标题栏也有入口。
- **测试**：Rust 单元测试 39 个（索引解析、安全存储、接缝测量——用真实瓦片拼出的合成扫描），前端 38 个（坐标换算、接缝几何、编辑历史、提示队列）。
- **CI**：GitHub Actions 跑类型检查、前端与 Rust 测试；推送 `v*` 标签生成草稿 Release。
- `validate --anonymize --seams`。
- 文档：`docs/SEAM_CORRECTION.md`（接缝校正的完整说明）、本文件、README 中的"已知限制"与"免责声明"；README 的快捷键表、设置项、IPC 清单与实现对齐。
- 移除死代码：曝光校准（`shade`）、调试用的 example 与图片、重复的 README 截图。

### 验证

- Rust 单元测试 39 个、前端 38 个全部通过。
- 16 张真实切片全量校验：249,029 片瓦片，0 片异常。
- 接缝检测器重写前后在同一批 16 张切片上逐条比对：574 处边界的位置与重叠量完全一致。
- 实机回归（脚本驱动真实的鼠标与键盘事件）：首次启动、损坏的配置文件、悬停坐标、跨缝测距读数、形状标注的选中/移动/备注/撤销、清除确认、设置、接缝面板、双联、PNG 导出、上次位置、重启后的状态、识别不了的文件夹——52 项全部通过，控制台 0 个报错或警告。
- 两次 10 分钟连续浏览（在 16 张切片间各切换 45 次）和一次记录了缓存数字的 4 分钟巡游：瓦片缓存没填满时进程工作集停在约 1.25–1.3 GB，填满 400 MB 预算后停在约 1.5–1.65 GB，之后保持平稳、JS 堆不增长；每 1 MB 缓存对应约 3 MB 进程内存。关闭窗口后无残留进程。
- **没有验证的**：其它型号扫描仪的数据、全新机器上的安装、真实用户的使用。

## [1.2.12]

未发布到 GitHub Release。

- **结构驱动的接缝校正**：接缝位置由 `Slidedat.ini` 的 `CameraImageDivisionsPerSide` 直接算出，只实测每条边界的重叠量；一张 L0 表管所有层级，多段裁切渲染。详见 `docs/SEAM_CORRECTION.md`。

## [1.0.0] — 2026-11-17

首个发布版本。

- 9 级金字塔流式查看器（Canvas 2D），切片库与筛选，小地图，测距，标注，PNG 导出，双联对比，主题。

[1.3.0]: https://github.com/TTDiang2/TT_SlideViewer/releases/tag/v1.3.0
[1.2.12]: https://github.com/TTDiang2/TT_SlideViewer/commit/128d249f65a2d8991f33b6a4b704d9344ccfb680
[1.0.0]: https://github.com/TTDiang2/TT_SlideViewer/releases/tag/v1.0.0
