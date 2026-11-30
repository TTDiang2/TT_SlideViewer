# 变更日志 / Changelog

本文件记录每个版本的改动。版本号遵循 [语义化版本](https://semver.org/)。

Changes are recorded here per release, in Chinese with an English summary.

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
