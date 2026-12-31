import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type LangPref = "system" | "zh" | "en";
export type Locale = "zh" | "en";

/** Mirrored to localStorage so the first paint already has the right language. */
export const LANG_STORAGE_KEY = "tt-slideviewer:lang";

export const DICT = {
  /* ------------------------------------------------------------- common */
  "common.cancel": { zh: "取消", en: "Cancel" },
  "common.close": { zh: "关闭", en: "Close" },
  "common.confirm": { zh: "确认", en: "Confirm" },
  "common.reset": { zh: "重置", en: "Reset" },
  "common.retry": { zh: "重试", en: "Retry" },
  "common.delete": { zh: "删除", en: "Delete" },
  "common.save": { zh: "保存", en: "Save" },
  "common.add": { zh: "添加", en: "Add" },
  "common.done": { zh: "完成", en: "Done" },
  "common.copy": { zh: "复制", en: "Copy" },
  "common.copied": { zh: "已复制", en: "Copied" },
  "common.unknown": { zh: "未知", en: "Unknown" },
  "common.search": { zh: "搜索…", en: "Search…" },
  "common.clearSearch": { zh: "清空搜索", en: "Clear search" },

  /* ----------------------------------------------------------- settings */
  "settings.title": { zh: "设置", en: "Settings" },
  "settings.subtitle": {
    zh: "数据目录只读，偏好保存在本机",
    en: "Data folder is read-only; preferences are saved locally",
  },
  "settings.appearance": { zh: "外观", en: "Appearance" },
  "settings.appearanceDesc": {
    zh: "浅色 / 深色 / 跟随系统",
    en: "Light / Dark / System",
  },
  "settings.language": { zh: "语言", en: "Language" },
  "settings.languageDesc": { zh: "界面显示语言", en: "Interface language" },
  "settings.lang.system": { zh: "跟随系统", en: "System" },
  "settings.lang.zh": { zh: "简体中文", en: "简体中文" },
  "settings.lang.en": { zh: "English", en: "English" },
  "theme.light": { zh: "浅色", en: "Light" },
  "theme.dark": { zh: "深色", en: "Dark" },
  "theme.system": { zh: "跟随系统", en: "System" },
  "settings.dataRoot": { zh: "数据目录", en: "Data Folder" },
  "settings.dataRootDesc": {
    zh: "切片目录，只读；支持 OpenSlide 多格式",
    en: "Read-only slide folder; supports OpenSlide formats",
  },
  "settings.notSelected": { zh: "未选择", en: "Not selected" },
  "settings.change": { zh: "更换", en: "Change" },
  "settings.choose": { zh: "选择", en: "Choose" },
  "settings.cache": { zh: "缓存上限", en: "Cache Limit" },
  "settings.cacheDesc": {
    zh: "解码后瓦片占用的内存，超出即释放最久未用的",
    en: "Memory for decoded tiles; least-recently-used tiles are evicted",
  },
  "settings.quality": { zh: "画质", en: "Quality" },
  "quality.standard": { zh: "标准", en: "Standard" },
  "quality.high": { zh: "高清", en: "High" },
  "quality.ultra": { zh: "极清", en: "Ultra" },
  "quality.ultraDesc": {
    zh: "始终读最高分辨率层：最清晰，内存与解码开销最大",
    en: "Always use the highest-resolution level: sharpest, highest memory and decode cost",
  },
  "quality.highDesc": {
    zh: "比标准再细一层，约 400% 数据量",
    en: "One level finer than Standard, about 4x the data",
  },
  "quality.standardDesc": {
    zh: "按屏幕分辨率选层，从不上采样",
    en: "Pick level by screen resolution, never upsampling",
  },
  "settings.defaultZoom": { zh: "默认缩放", en: "Default Zoom" },
  "settings.defaultZoomDesc": { zh: "打开切片时的初始视图", en: "Initial view when opening a slide" },
  "zoom.fit": { zh: "适应窗口", en: "Fit window" },
  "zoom.actual": { zh: "100% 实际像素", en: "100% actual pixels" },
  "zoom.last": { zh: "上次位置", en: "Last position" },
  "settings.statusBar": { zh: "状态栏", en: "Status Bar" },
  "settings.statusBarDesc": {
    zh: "级别 / 缩放 / 分辨率 / 坐标",
    en: "Level / zoom / resolution / coordinates",
  },
  "settings.showStatus": { zh: "显示底部状态栏", en: "Show bottom status bar" },
  "settings.showCache": {
    zh: "显示缓存统计（排查问题时用）",
    en: "Show cache statistics (for troubleshooting)",
  },
  "settings.shortcuts": { zh: "快捷键", en: "Shortcuts" },
  "settings.shortcutsDesc": { zh: "缩放、工具、标注与导出", en: "Zoom, tools, annotations and export" },
  "settings.viewShortcuts": { zh: "查看快捷键", en: "View Shortcuts" },
  "settings.annotations": { zh: "标注存储", en: "Annotation Storage" },
  "settings.annotationsDesc": { zh: "保存在系统应用数据目录", en: "Saved in the system app-data folder" },
  "settings.annotationsCount": {
    zh: "当前切片共 {n} 条标注",
    en: "{n} annotation(s) on the current slide",
  },
  "settings.about": { zh: "关于", en: "About" },
  "settings.aboutDesc": {
    zh: "OpenSlide 多格式数字病理查看器",
    en: "OpenSlide multi-format digital pathology viewer",
  },
  "settings.disclaimer": {
    zh: "仅供科研与教学使用，不用于临床诊断。",
    en: "For research and teaching only; not for clinical diagnosis.",
  },

  /* ------------------------------------------------------------ titlebar */
  "titlebar.info": { zh: "切片信息 (I)", en: "Slide info (I)" },
  "titlebar.annotations": { zh: "标注与测量面板", en: "Annotations & Measurements panel" },
  "titlebar.shortcuts": { zh: "快捷键 (F1)", en: "Shortcuts (F1)" },
  "titlebar.theme": { zh: "切换浅色 / 深色主题", en: "Toggle light / dark theme" },
  "titlebar.minimize": { zh: "最小化", en: "Minimize" },
  "titlebar.maximize": { zh: "最大化或还原", en: "Maximize or restore" },
  "titlebar.close": { zh: "关闭窗口", en: "Close window" },
  "titlebar.lang": { zh: "切换语言", en: "Switch language" },

  /* ----------------------------------------------------------- slide meta */
  "slideMeta.title": { zh: "切片信息", en: "Slide Info" },
  "slideMeta.tabMeta": { zh: "切片信息", en: "Slide Info" },
  "slideMeta.tabImages": { zh: "标签与全貌", en: "Label & Macro" },
  "slideMeta.rotateTitle": { zh: "旋转 90°", en: "Rotate 90°" },
  "slideMeta.rotate": { zh: "旋转", en: "Rotate" },
  "slideMeta.restoreSize": { zh: "还原大小", en: "Restore size" },
  "slideMeta.zoomView": { zh: "放大查看", en: "Zoom in" },
  "slideMeta.restore": { zh: "还原", en: "Restore" },
  "slideMeta.zoom": { zh: "放大", en: "Zoom" },
  "slideMeta.clickRestore": { zh: "点击还原", en: "Click to restore" },
  "slideMeta.clickZoom": { zh: "点击放大查看", en: "Click to zoom" },
  "slideMeta.noImage": {
    zh: "该切片未包含此附加图像",
    en: "This slide has no such associated image",
  },
  "slideMeta.noSlide": { zh: "未选择切片", en: "No slide selected" },
  "slideMeta.basicInfo": { zh: "基本信息", en: "Basic Info" },
  "slideMeta.levelsCount": { zh: "{n} 层金字塔", en: "{n}-level pyramid" },
  "slideMeta.slideName": { zh: "切片名称", en: "Slide Name" },
  "slideMeta.vendor": { zh: "扫描仪厂商", en: "Scanner Vendor" },
  "slideMeta.objective": { zh: "物镜倍率", en: "Objective Power" },
  "slideMeta.resolutionXY": { zh: "分辨率 (X / Y)", en: "Resolution (X / Y)" },
  "slideMeta.pixelSize": { zh: "像素尺寸", en: "Pixel Size" },
  "slideMeta.physicalSize": { zh: "物理尺寸", en: "Physical Size" },
  "slideMeta.bbox": { zh: "组织区域 bbox", en: "Tissue bbox" },
  "slideMeta.levelCount": { zh: "金字塔层数", en: "Pyramid Levels" },
  "slideMeta.levelsValue": { zh: "{n} 层", en: "{n} levels" },
  "slideMeta.fileSize": { zh: "文件大小", en: "File Size" },
  "slideMeta.stableKey": { zh: "稳定标识", en: "Stable ID" },
  "slideMeta.copyKey": { zh: "复制稳定标识", en: "Copy stable ID" },
  "slideMeta.pyramid": { zh: "金字塔层级", en: "Pyramid Levels" },
  "slideMeta.colLevel": { zh: "层级", en: "Level" },
  "slideMeta.colDownsample": { zh: "下采样", en: "Downsample" },
  "slideMeta.colResolution": { zh: "分辨率", en: "Resolution" },
  "slideMeta.noLevels": { zh: "无层级信息", en: "No level data" },
  "slideMeta.rawProps": { zh: "OpenSlide 原始属性", en: "OpenSlide Raw Properties" },
  "slideMeta.searchProps": { zh: "搜索属性名或值…", en: "Search property name or value…" },
  "slideMeta.searchPropsAria": { zh: "搜索原始属性", en: "Search raw properties" },
  "slideMeta.noProps": { zh: "该切片没有原始属性记录", en: "This slide has no raw properties" },
  "slideMeta.noMatchingProps": { zh: "没有匹配的属性", en: "No matching properties" },
  "slideMeta.imagesHint": {
    zh: "点击图像可放大查看；条码标签方向不正时，点击「旋转」可将图像原地旋转 90°。",
    en: "Click an image to zoom; if a barcode label is sideways, click Rotate to turn it 90° in place.",
  },

  /* -------------------------------------------------------------- export */
  "export.title": { zh: "导出图像", en: "Export Image" },
  "export.subtitle": { zh: "当前 L{level} · 缩放 {scale}", en: "Current L{level} · Zoom {scale}" },
  "export.overCap": {
    zh: "超出单次导出上限（{max} 像素），请选择更低倍率或缩小框选范围",
    en: "Exceeds the single-export limit ({max} pixels); choose a lower magnification or a smaller region",
  },
  "export.notSelected": { zh: "未选择切片，无法导出", en: "No slide selected; nothing to export" },
  "export.scope": { zh: "导出范围", en: "Export Scope" },
  "export.scope.view": { zh: "当前视野", en: "Current View" },
  "export.scope.viewDesc": {
    zh: "导出屏幕上当前可见的区域",
    en: "Export the area currently visible on screen",
  },
  "export.scope.marquee": { zh: "框选区域", en: "Marquee ROI" },
  "export.scope.marqueeOn": { zh: "导出已框选的 ROI 区域", en: "Export the selected ROI area" },
  "export.scope.marqueeOff": { zh: "当前没有框选区域", en: "No marquee area selected" },
  "export.scopeHint": {
    zh: "或点击工具栏「框选导出」可进入框选模式",
    en: "or click \"Marquee Export\" in the toolbar to enter marquee mode",
  },
  "export.tipAfterOn": { zh: "。", en: "." },
  "export.tipAfterOff": {
    zh: "；完成框选后返回本窗口即可选择框选区域。",
    en: "; return to this dialog after drawing a marquee to select it.",
  },
  "export.level": { zh: "输出倍率", en: "Output Magnification" },
  "export.currentView": { zh: "当前视图 L{level}", en: "Current view L{level}" },
  "export.original": { zh: "原始分辨率", en: "Original resolution" },
  "export.current": { zh: "当前", en: "Current" },
  "export.downsample": {
    zh: "下采样 ×{ds} · {mpp} µm/px",
    en: "Downsample ×{ds} · {mpp} µm/px",
  },
  "export.overLimit": { zh: "超出上限", en: "Over limit" },
  "export.expectedSize": {
    zh: "预计输出 {w} × {h} px（{pixels} 像素）",
    en: "Expected output {w} × {h} px ({pixels} pixels)",
  },
  "export.sizeUnknown": { zh: "无法计算输出像素尺寸", en: "Unable to compute output pixel size" },
  "export.format": { zh: "文件格式", en: "File Format" },
  "export.png": { zh: "PNG (无损)", en: "PNG (Lossless)" },
  "export.pngDesc": { zh: "无损压缩，可复制到剪贴板", en: "Lossless; can be copied to clipboard" },
  "export.jpeg": { zh: "JPEG (体积小)", en: "JPEG (Smaller)" },
  "export.jpegDesc": { zh: "体积更小，适合分享（仅保存）", en: "Smaller for sharing (save only)" },
  "export.overlays": { zh: "叠加内容", en: "Overlays" },
  "export.overlayAnnotations": { zh: "叠加标注与测量", en: "Include annotations and measurements" },
  "export.overlayScaleBar": { zh: "叠加比例尺", en: "Include scale bar" },
  "export.overlayScaleBarOff": {
    zh: "该切片缺少像素分辨率 (mpp)，无法绘制比例尺",
    en: "This slide lacks pixel resolution (mpp); scale bar unavailable",
  },
  "export.clipboard": { zh: "复制到剪贴板", en: "Copy to Clipboard" },
  "export.clipboardPngOnly": { zh: "剪贴板仅支持 PNG 格式", en: "Clipboard supports PNG only" },
  "export.clipboardTitle": { zh: "复制 PNG 到剪贴板", en: "Copy PNG to clipboard" },
  "export.save": { zh: "保存为文件...", en: "Save to File..." },
  "export.busyHint": { zh: "剪贴板仅支持 PNG", en: "Clipboard supports PNG only" },
  "export.overPixels": { zh: "超出像素上限", en: "Over pixel limit" },
  "export.unknownMag": { zh: "未知倍率", en: "Unknown mag" },
  "export.fileJpeg": { zh: "JPEG 图像", en: "JPEG image" },
  "export.filePng": { zh: "PNG 图像", en: "PNG image" },

  /* ------------------------------------------------------- slide library */
  "list.title": { zh: "切片库", en: "Slide Library" },
  "list.collapse": { zh: "收起切片库", en: "Collapse library" },
  "list.expand": { zh: "展开切片库", en: "Expand library" },
  "list.searchPlaceholder": {
    zh: "搜索切片名称 / 编号...",
    en: "Search slide name / case no...",
  },
  "list.all": { zh: "全部", en: "All" },
  "list.allTeeth": { zh: "全部牙位", en: "All teeth" },
  "list.levelsTiles": {
    zh: "{levels} 级 · {tiles} 块 · {size} MB",
    en: "{levels} levels · {tiles} tiles · {size} MB",
  },
  "list.skipped": {
    zh: "{n} 个文件夹无法识别为切片，已跳过",
    en: "{n} folder(s) could not be recognized as slides and were skipped",
  },
  "list.view": { zh: "查看", en: "View" },
  "list.collapseShort": { zh: "收起", en: "Collapse" },
  "list.skippedTitleShow": { zh: "查看是哪些文件夹", en: "Show folders" },
  "list.skippedTitleHide": { zh: "收起", en: "Collapse" },
  "list.recent": { zh: "最近打开", en: "Recent" },
  "list.recentTitle": { zh: "最近打开的文件", en: "Recent files" },
  "list.noRoot": { zh: "未选择数据目录", en: "No data folder selected" },
  "list.openFile": { zh: "打开切片文件", en: "Open Slide File" },
  "list.changeDir": { zh: "更换目录", en: "Change Folder" },
  "list.pickDir": { zh: "选择目录", en: "Choose Folder" },
  "list.rescan": { zh: "重新扫描", en: "Rescan" },
  "list.rescanTitle": { zh: "重新扫描数据目录", en: "Rescan data folder" },
  "list.emptyNoRoot": { zh: "请先选择数据目录", en: "Choose a data folder first" },
  "list.emptyNoMatch": { zh: "没有匹配的切片", en: "No matching slides" },
  "list.emptyDir": {
    zh: "该目录下没有找到可识别的切片文件",
    en: "No recognizable slide files found in this folder",
  },
  "list.shortcutsAria": { zh: "快捷键", en: "Shortcuts" },
  "list.settings": { zh: "设置", en: "Settings" },

  /* ------------------------------------------------------------ statusbar */
  "status.level": { zh: "级别", en: "Level" },
  "status.mag": { zh: "倍率", en: "Mag" },
  "status.zoom": { zh: "缩放", en: "Zoom" },
  "status.resolution": { zh: "分辨率", en: "Resolution" },
  "status.coords": { zh: "坐标 (px)", en: "Coords (px)" },
  "status.cacheHit": { zh: "缓存命中", en: "Cache hit" },
  "status.cache": { zh: "缓存", en: "Cache" },
  "status.readonly": { zh: "本地只读", en: "Local read-only" },

  /* -------------------------------------------------------------- toolbar */
  "tool.zoomOut": { zh: "缩小 (−)", en: "Zoom out (−)" },
  "tool.zoomIn": { zh: "放大 (+)", en: "Zoom in (+)" },
  "tool.fit": { zh: "适应窗口 (0)", en: "Fit window (0)" },
  "tool.actual": { zh: "100% 实际像素", en: "100% actual pixels" },
  "tool.pan": { zh: "平移 (H，或按住空格)", en: "Pan (H, or hold Space)" },
  "tool.measure": { zh: "测量距离 (M)", en: "Measure distance (M)" },
  "tool.measureDisabled": {
    zh: "测量距离（这张切片没有比例标定）",
    en: "Measure distance (this slide has no scale calibration)",
  },
  "tool.polygon": { zh: "多边形面积 (G)", en: "Polygon area (G)" },
  "tool.ellipse": { zh: "椭圆面积 (O)", en: "Ellipse area (O)" },
  "tool.polyline": { zh: "折线长度 (L)", en: "Polyline length (L)" },
  "tool.angle": { zh: "角度测量 (N)", en: "Angle measurement (N)" },
  "tool.count": { zh: "计数 (C) · 当前 {cat}", en: "Count (C) · Current {cat}" },
  "tool.rect": { zh: "矩形标注 (R)", en: "Rectangle annotation (R)" },
  "tool.arrow": { zh: "箭头标注 (A)", en: "Arrow annotation (A)" },
  "tool.freehand": { zh: "自由绘制 (P)", en: "Freehand (P)" },
  "tool.text": { zh: "文字标注 (T)", en: "Text annotation (T)" },
  "tool.export": { zh: "导出图像 (Ctrl+S)", en: "Export image (Ctrl+S)" },
  "tool.exportMenu": { zh: "导出图像…", en: "Export image…" },
  "tool.exportRect": { zh: "框选区域导出", en: "Export marquee area" },
  "tool.dual": { zh: "双联对比 (V)", en: "Dual compare (V)" },
  "tool.countCategory": { zh: "计数分类", en: "Count category" },
  "tool.countTitle": { zh: "计数：{cat}", en: "Count: {cat}" },
  "tool.autoCount": { zh: "框选自动计数", en: "Draw ROI & Auto Count" },
  "tool.autoCountTitle": {
    zh: "拖动框选 ROI 区域，松开后自动计数（H&E / IHC）",
    en: "Drag to select an ROI; auto-count on release (H&E / IHC)",
  },
  "tool.mag": { zh: "倍率", en: "Mag" },
  "tool.magTitle": { zh: "切换到 {m}×", en: "Switch to {m}×" },
  "tool.fitShort": { zh: "适应", en: "Fit" },
  "tool.actualTitle": { zh: "100% 实际像素 (1:1)", en: "100% actual pixels (1:1)" },
  "tool.currentMag": { zh: "当前等效倍率", en: "Current effective magnification" },

  /* ------------------------------------------------------------ viewer */
  "viewer.mark": { zh: "标记", en: "Mark" },
  "viewer.markTitle": { zh: "在线段上添加标记", en: "Add mark on segment" },
  "viewer.markArmTitle": {
    zh: "点击线段放置标记（Esc 取消）",
    en: "Click the segment to place a mark (Esc to cancel)",
  },
  "viewer.smaller": { zh: "缩小字号", en: "Smaller text" },
  "viewer.larger": { zh: "放大字号", en: "Larger text" },
  "viewer.autoCount": { zh: "自动计数", en: "Auto Count" },
  "viewer.autoCountTitle": {
    zh: "对框内区域自动计数（H&E / IHC）",
    en: "Auto-count inside this region (H&E / IHC)",
  },
  "viewer.editLabel": { zh: "编辑标签", en: "Edit label" },
  "viewer.editLabelNote": { zh: "编辑标签 / 备注", en: "Edit label / note" },
  "viewer.label": { zh: "标签", en: "Label" },
  "viewer.note": { zh: "备注", en: "Note" },
  "viewer.color": { zh: "标注颜色", en: "Annotation color" },
  "viewer.deleteTitle": { zh: "删除 (Delete)", en: "Delete (Delete)" },
  "viewer.delete": { zh: "删除", en: "Delete" },

  /* ---------------------------------------------------- annotation panel */
  "panel.title": { zh: "标注与测量", en: "Annotations & Measurements" },
  "panel.searchPlaceholder": {
    zh: "搜索标注名称 / 数值…",
    en: "Search annotation name / value…",
  },
  "panel.searchAria": { zh: "搜索标注", en: "Search annotations" },
  "panel.autoCount": { zh: "框选自动计数", en: "Draw ROI & Auto Count" },
  "panel.autoCountTitle": {
    zh: "框选 ROI 自动计数（H&E / IHC）",
    en: "Draw ROI for auto count (H&E / IHC)",
  },
  "panel.hideAll": { zh: "隐藏全部", en: "Hide all" },
  "panel.showAll": { zh: "显示全部", en: "Show all" },
  "panel.hideAllAria": { zh: "隐藏全部标注", en: "Hide all annotations" },
  "panel.showAllAria": { zh: "显示全部标注", en: "Show all annotations" },
  "panel.closeAria": { zh: "关闭标注面板", en: "Close annotation panel" },
  "panel.filter.all": { zh: "全部", en: "All" },
  "panel.filter.measure": { zh: "测量", en: "Measure" },
  "panel.filter.shape": { zh: "形状", en: "Shapes" },
  "panel.filter.count": { zh: "计数", en: "Count" },
  "panel.filter.text": { zh: "文字", en: "Text" },
  "panel.countStats": { zh: "计数统计", en: "Count Summary" },
  "panel.total": { zh: "合计", en: "Total" },
  "panel.uncategorized": { zh: "未分类", en: "Uncategorized" },
  "panel.emptyTitle": { zh: "暂无标注", en: "No annotations yet" },
  "panel.emptyHint": {
    zh: "使用工具栏的测量或标注工具在切片上绘制",
    en: "Use a measuring or annotation tool in the toolbar to draw on the slide",
  },
  "panel.noMatch": { zh: "没有匹配的标注", en: "No matching annotations" },
  "panel.type.measure": { zh: "测量", en: "Measure" },
  "panel.type.distance": { zh: "测距", en: "Distance" },
  "panel.type.angle": { zh: "角度", en: "Angle" },
  "panel.type.rect": { zh: "矩形", en: "Rectangle" },
  "panel.type.polygon": { zh: "多边形", en: "Polygon" },
  "panel.type.ellipse": { zh: "椭圆", en: "Ellipse" },
  "panel.type.polyline": { zh: "折线", en: "Polyline" },
  "panel.type.arrow": { zh: "箭头", en: "Arrow" },
  "panel.type.freehand": { zh: "手绘", en: "Freehand" },
  "panel.type.text": { zh: "文字", en: "Text" },
  "panel.type.count": { zh: "计数", en: "Count" },
  "panel.type.shape": { zh: "形状", en: "Shape" },
  "panel.type.annotation": { zh: "标注", en: "Annotation" },
  "panel.rename": { zh: "重命名", en: "Rename" },
  "panel.color": { zh: "修改颜色", en: "Change color" },
  "panel.colorTitle": { zh: "颜色 {c}", en: "Color {c}" },
  "panel.dblClickRename": { zh: "{name}（双击重命名）", en: "{name} (double-click to rename)" },
  "panel.namePlaceholder": { zh: "名称 / 备注", en: "Name / note" },
  "panel.editNameAria": { zh: "编辑标注名称", en: "Edit annotation name" },
  "panel.showAnnotation": { zh: "显示标注", en: "Show annotation" },
  "panel.hideAnnotation": { zh: "隐藏标注", en: "Hide annotation" },
  "panel.jumpAria": { zh: "定位到标注", en: "Jump to annotation" },
  "panel.jumpTitle": { zh: "定位到标注中心", en: "Jump to annotation center" },
  "panel.deleteAnnotation": { zh: "删除标注", en: "Delete annotation" },
  "panel.confirmClear": { zh: "确定清空全部 {n} 条标注？", en: "Clear all {n} annotations?" },
  "panel.confirmIrreversible": { zh: "此操作不可撤销。", en: "This cannot be undone." },
  "panel.confirmClearBtn": { zh: "确认清空", en: "Clear All" },
  "panel.exportCsv": { zh: "导出 CSV", en: "Export CSV" },
  "panel.exportCsvTitle": {
    zh: "导出为 CSV 表格（可用 Excel 打开）",
    en: "Export as CSV table (opens in Excel)",
  },
  "panel.exportGeoJson": { zh: "导出 GeoJSON", en: "Export GeoJSON" },
  "panel.exportGeoJsonTitle": { zh: "导出为 GeoJSON", en: "Export as GeoJSON" },
  "panel.importGeoJson": { zh: "导入 GeoJSON", en: "Import GeoJSON" },
  "panel.importGeoJsonTitle": { zh: "导入 GeoJSON", en: "Import GeoJSON" },
  "panel.clear": { zh: "清空", en: "Clear" },
  "panel.clearTitle": { zh: "清空全部标注", en: "Clear all annotations" },

  /* ------------------------------------------------------------ autocount */
  "autocount.title": { zh: "框内自动计数", en: "Auto Count in ROI" },
  "autocount.roi": { zh: "当前 ROI", en: "Current ROI" },
  "autocount.closeAria": { zh: "关闭自动计数面板", en: "Close auto-count panel" },
  "autocount.closeTitle": { zh: "关闭 (Esc)", en: "Close (Esc)" },
  "autocount.he": { zh: "H&E 细胞核", en: "H&E Nuclei" },
  "autocount.ihc": { zh: "IHC 免疫组化 (H-DAB)", en: "IHC (H-DAB)" },
  "autocount.detected": { zh: "检出数", en: "Detected" },
  "autocount.analyzing": { zh: "正在分析", en: "Analyzing" },
  "autocount.area": { zh: "区域面积", en: "Area" },
  "autocount.density": { zh: "细胞密度", en: "Density" },
  "autocount.elapsed": { zh: "耗时", en: "Time" },
  "autocount.analyzingRoi": { zh: "正在分析 ROI…", en: "Analyzing ROI…" },
  "autocount.positive": { zh: "阳性", en: "Positive" },
  "autocount.negative": { zh: "阴性", en: "Negative" },
  "autocount.positiveRate": { zh: "阳性率", en: "Positive rate" },
  "autocount.sensitivity": { zh: "灵敏度", en: "Sensitivity" },
  "autocount.minDiameter": { zh: "最小核直径", en: "Min nucleus diameter" },
  "autocount.maxDiameter": { zh: "最大核直径", en: "Max nucleus diameter" },
  "autocount.split": { zh: "粘连拆分", en: "Split touching" },
  "autocount.dabThreshold": { zh: "DAB 阳性阈值", en: "DAB positive threshold" },
  "autocount.hint": {
    zh: "提示：算法检出后可手动点选删改或用计数工具(C)补点",
    en: "Tip: after detection you can manually edit points or use the Count tool (C) to add more",
  },
  "autocount.reset": { zh: "重置", en: "Reset" },
  "autocount.resetTitle": { zh: "恢复默认参数", en: "Restore defaults" },
  "autocount.apply": { zh: "采纳 ({total})", en: "Apply ({total})" },

  /* --------------------------------------------------------- adjustments */
  "adjust.button": { zh: "调整", en: "Adjust" },
  "adjust.buttonTitle": { zh: "图像显示调整 / 旋转与翻转", en: "Image adjustments / rotate & flip" },
  "adjust.aria": { zh: "图像显示与视图旋转", en: "Image display and view rotation" },
  "adjust.dialogAria": { zh: "图像显示调整", en: "Image adjustments" },
  "adjust.applied": { zh: "已应用视图变换", en: "View transform applied" },
  "adjust.preset": { zh: "预设", en: "Presets" },
  "adjust.resetAll": { zh: "全部重置", en: "Reset All" },
  "adjust.brightness": { zh: "亮度", en: "Brightness" },
  "adjust.contrast": { zh: "对比度", en: "Contrast" },
  "adjust.gamma": { zh: "Gamma", en: "Gamma" },
  "adjust.saturation": { zh: "饱和度", en: "Saturation" },
  "adjust.transform": { zh: "旋转与翻转", en: "Rotate & Flip" },
  "adjust.freeAngle": { zh: "自由角度", en: "Free angle" },
  "adjust.hFlip": { zh: "水平翻转", en: "Flip Horizontal" },
  "adjust.vFlip": { zh: "垂直翻转", en: "Flip Vertical" },
  "adjust.resetTransform": { zh: "重置视图变换", en: "Reset View Transform" },
  "adjust.rotCcwTitle": { zh: "逆时针旋转 90°（[）", en: "Rotate 90° counter-clockwise ([)" },
  "adjust.rotCwTitle": { zh: "顺时针旋转 90°（]）", en: "Rotate 90° clockwise (])" },
  "adjust.rotCcw": { zh: "旋转 −90°", en: "Rotate −90°" },
  "adjust.rotCw": { zh: "旋转 +90°", en: "Rotate +90°" },
  "adjust.preset.default": { zh: "默认", en: "Default" },
  "adjust.preset.he": { zh: "H&E 增强", en: "H&E Enhance" },
  "adjust.preset.contrast": { zh: "高对比", en: "High Contrast" },
  "adjust.preset.gray": { zh: "灰度", en: "Grayscale" },

  /* ----------------------------------------------------------------- app */
  "app.openingSlide": { zh: "正在打开切片…", en: "Opening slide…" },
  "app.openingLibrary": { zh: "正在读取切片库…", en: "Reading slide library…" },
  "app.openFailed": { zh: "无法打开这张切片", en: "Could not open this slide" },
  "app.changeDataDir": { zh: "更换数据目录", en: "Change Data Folder" },
  "app.pickDataDir": { zh: "选择数据目录", en: "Choose Data Folder" },
  "app.openSlideFile": { zh: "打开切片文件", en: "Open Slide File" },
  "app.rescan": { zh: "重新扫描", en: "Rescan" },
  "app.clearAnnotations": { zh: "清除标注 ({n})", en: "Clear Annotations ({n})" },
  "app.confirmClearTitle": { zh: "清除本切片的全部标注？", en: "Clear all annotations on this slide?" },
  "app.confirmClearSubtitle": { zh: "{n} 条标注将被删除", en: "{n} annotation(s) will be deleted" },
  "app.confirmClearBody": {
    zh: "清除后，本次会话内可以按 Ctrl+Z 撤销；关闭程序后无法恢复。",
    en: "You can undo with Ctrl+Z during this session; closing the app makes it permanent.",
  },
  "app.clear": { zh: "清除", en: "Clear" },
  "app.dropTitle": { zh: "松开以打开切片文件或目录", en: "Drop slide file or folder to open" },
  "app.dropHint": {
    zh: "支持的切片文件会直接打开；拖入文件夹则切换为数据目录",
    en: "Supported slide files open directly; a dropped folder becomes the data folder",
  },
  "app.left": { zh: "左侧", en: "Left" },
  "app.right": { zh: "右侧", en: "Right" },
  "app.focused": { zh: "当前聚焦", en: "Focused" },
  "app.locked": { zh: "配准已锁定", en: "Locked" },
  "app.freeAlign": { zh: "自由对齐", en: "Free Align" },
  "app.lockedTitle": {
    zh: "两侧按切片空间配准联动",
    en: "Panes stay registered in slide space",
  },
  "app.freeAlignTitle": { zh: "两侧独立自由对齐", en: "Panes move independently" },
  "app.resetAlign": { zh: "重置对齐", en: "Reset" },
  "app.resetAlignTitle": {
    zh: "两侧组织居中并按共同缩放对齐",
    en: "Center both tissues at a common scale",
  },
  "app.marqueeHint": { zh: "拖动框选导出区域 · Esc 取消", en: "Drag to select an export area · Esc to cancel" },
  "app.welcomeDesc": {
    zh: "选择一个包含切片文件的数据目录，支持 .mrxs、.svs、.ndpi、.tif 等 OpenSlide 格式。目录只读，瓦片按需读取。",
    en: "Choose a data folder containing slide files (.mrxs, .svs, .ndpi, .tif and other OpenSlide formats). The folder is read-only; tiles load on demand.",
  },
  "app.welcomeNoRoot": {
    zh: "目录及其子文件夹中的切片文件会被自动识别；也可以直接打开单个切片文件，或把文件 / 目录拖进窗口。",
    en: "Slides in the folder and its subfolders are detected automatically; you can also open a single slide file or drag a file / folder into the window.",
  },
  "app.welcomeEmpty": {
    zh: "该目录下没有找到可识别的切片文件，可以尝试直接打开单个切片文件。",
    en: "No recognizable slide files were found in this folder; try opening a single slide file.",
  },
  "app.textEditTitle": { zh: "编辑文字标注", en: "Edit Text Annotation" },
  "app.textCountTitle": { zh: "编辑计数标签", en: "Edit Count Label" },
  "app.textShapeTitle": { zh: "编辑标注标签 / 备注", en: "Edit Annotation Label / Note" },
  "app.textAddRight": { zh: "添加文字标注（右侧）", en: "Add Text Annotation (Right)" },
  "app.textAdd": { zh: "添加文字标注", en: "Add Text Annotation" },
  "app.textSubtitle": {
    zh: "文字标注生成后可拖动位置、调整字号与颜色",
    en: "Text annotations can be dragged, resized, and recolored after creation",
  },
  "app.textPlaceholderEdit": { zh: "标签 / 备注…", en: "Label / note…" },
  "app.textPlaceholderAdd": { zh: "备注内容…", en: "Note text…" },

  /* -------------------------------------------------------------- toasts */
  "toast.settingsSaveFailed": { zh: "设置保存失败：", en: "Failed to save settings: " },
  "toast.settingsReadFailed": { zh: "设置读取失败：", en: "Failed to read settings: " },
  "toast.settingsCorrupt": {
    zh: "设置文件损坏，已另存为：{path}。本次使用默认设置。",
    en: "Settings file was corrupted and saved as: {path}. Defaults are in use.",
  },
  "toast.annotationsCorrupt": {
    zh: "标注文件损坏，已另存为：{path}。本次从空标注开始，旧文件没有被覆盖。",
    en: "Annotation file was corrupted and saved as: {path}. Starting with no annotations; the old file was not overwritten.",
  },
  "toast.annotationsSaveFailed": { zh: "标注保存失败：", en: "Failed to save annotations: " },
  "toast.annotationsReadFailed": { zh: "标注读取失败：", en: "Failed to read annotations: " },
  "toast.autoCountRoiPrompt": {
    zh: "拖动框选要自动计数的 ROI 区域",
    en: "Drag to select the ROI to auto-count",
  },
  "toast.autoCountApplied": {
    zh: "已写入 {n} 个计数点（密度 {density} /mm²），可手动增删或 Ctrl+Z 撤销",
    en: "Added {n} count points (density {density} /mm²); edit manually or undo with Ctrl+Z",
  },
  "toast.tileReadFailed": {
    zh: "切片数据读取失败：{msg}。请确认数据目录仍然可用，然后点「重新扫描」。",
    en: "Failed to read slide data: {msg}. Check that the data folder is still available, then click \"Rescan\".",
  },
  "toast.noMarquee": {
    zh: "没有可用的框选区域，请重新框选",
    en: "No marquee area available; draw one again",
  },
  "toast.exportNoImage": {
    zh: "导出失败：没能生成图像（区域可能超过 2500 万像素，请缩小框选范围或选择更低倍率）",
    en: "Export failed: could not generate the image (the area may exceed 25 million pixels; select a smaller region or a lower magnification)",
  },
  "toast.copiedClipboard": { zh: "已复制到剪贴板", en: "Copied to clipboard" },
  "toast.copyFailed": { zh: "复制到剪贴板失败：", en: "Failed to copy to clipboard: " },
  "toast.exported": { zh: "图像已导出", en: "Image exported" },
  "toast.exportFailed": { zh: "导出失败：", en: "Export failed: " },
  "toast.openSlideFailed": { zh: "无法打开切片文件：", en: "Could not open slide file: " },
  "toast.openDialogFailed": { zh: "无法打开文件对话框：", en: "Could not open file dialog: " },
  "toast.cleared": { zh: "已清除 {n} 条标注", en: "Cleared {n} annotations" },
  "toast.clearedDesc": {
    zh: "本次会话内可按 Ctrl+Z 撤销",
    en: "Undo with Ctrl+Z during this session",
  },
  "toast.noMeasureScale": {
    zh: "这张切片没有比例标定，无法测量距离",
    en: "This slide has no scale calibration; distance measurement is unavailable",
  },
  "toast.csvFilter": { zh: "CSV 表格", en: "CSV table" },
  "toast.csvExported": { zh: "CSV 已导出", en: "CSV exported" },
  "toast.csvFailed": { zh: "CSV 导出失败：", en: "CSV export failed: " },
  "toast.geojsonExported": { zh: "GeoJSON 已导出", en: "GeoJSON exported" },
  "toast.geojsonFailed": { zh: "GeoJSON 导出失败：", en: "GeoJSON export failed: " },
  "toast.importNeedSlide": {
    zh: "请先打开一张切片再导入标注",
    en: "Open a slide before importing annotations",
  },
  "toast.imported": { zh: "已导入 {n} 条标注", en: "Imported {n} annotation(s)" },
  "toast.importWarnings": {
    zh: "有 {n} 条警告：{warnings}",
    en: "{n} warning(s): {warnings}",
  },
  "toast.importFailed": { zh: "导入失败：", en: "Import failed: " },
  "toast.importEmpty": {
    zh: "文件中没有可导入的标注",
    en: "The file has no importable annotations",
  },
  "toast.openFileTitle": { zh: "打开切片文件", en: "Open slide file" },
  "toast.filterSlide": { zh: "数字病理切片", en: "Digital pathology slides" },
  "toast.pickDataDirTitle": { zh: "选择切片数据目录", en: "Choose slide data folder" },
} as const;

export type DictKey = keyof typeof DICT;

export function resolveLocale(pref: string | undefined | null, navLang?: string): Locale {
  if (pref === "zh") return "zh";
  if (pref === "en") return "en";
  const lang = (
    navLang ??
    (typeof navigator !== "undefined" ? navigator.language : undefined) ??
    "zh"
  ).toLowerCase();
  return lang.startsWith("zh") ? "zh" : "en";
}

export function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    vars[key] !== undefined ? String(vars[key]) : match,
  );
}

export function tr(locale: Locale, zh: string, en: string): string {
  return locale === "zh" ? zh : en;
}

export function translate(
  locale: Locale,
  key: DictKey,
  vars?: Record<string, string | number>,
): string {
  return interpolate(DICT[key][locale], vars);
}

export function setDocumentLang(locale: Locale): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
}

const NORMALIZE_PREF = (v: string | null | undefined): LangPref =>
  v === "zh" || v === "en" || v === "system" ? v : "system";

function readStoredPref(): LangPref {
  try {
    if (typeof localStorage === "undefined") return "system";
    return NORMALIZE_PREF(localStorage.getItem(LANG_STORAGE_KEY));
  } catch {
    return "system";
  }
}

/** Display label for the built-in count categories (data stays unchanged). */
export function countCategoryLabel(locale: Locale, name: string): string {
  if (locale === "zh") return name;
  switch (name) {
    case "阳性":
      return "Positive";
    case "阴性":
      return "Negative";
    case "核分裂":
      return "Mitosis";
    case "其他":
      return "Other";
    case "细胞核":
      return "Nuclei";
    case "默认":
      return "Default";
    default:
      return name;
  }
}

export interface I18nContextValue {
  locale: Locale;
  langPref: LangPref;
  setLangPref: (pref: LangPref) => void;
  t: (key: DictKey, vars?: Record<string, string | number>) => string;
  L: (zh: string, en: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [langPref, setLangPrefState] = useState<LangPref>(() => readStoredPref());
  const [locale, setLocale] = useState<Locale>(() => resolveLocale(readStoredPref()));

  useEffect(() => {
    const next = resolveLocale(langPref);
    setLocale(next);
    setDocumentLang(next);
    if (langPref !== "system" || typeof window === "undefined") return;
    const onLangChange = () => {
      const l = resolveLocale("system");
      setLocale(l);
      setDocumentLang(l);
    };
    window.addEventListener("languagechange", onLangChange);
    return () => window.removeEventListener("languagechange", onLangChange);
  }, [langPref]);

  const setLangPref = useCallback((pref: LangPref) => {
    const clean = NORMALIZE_PREF(pref);
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(LANG_STORAGE_KEY, clean);
    } catch {
      /* storage unavailable: still switch for this session */
    }
    setLangPrefState(clean);
    const next = resolveLocale(clean);
    setLocale(next);
    setDocumentLang(next);
  }, []);

  const t = useCallback(
    (key: DictKey, vars?: Record<string, string | number>) => translate(locale, key, vars),
    [locale],
  );
  const L = useCallback((zh: string, en: string) => tr(locale, zh, en), [locale]);

  const value = useMemo<I18nContextValue>(
    () => ({ locale, langPref, setLangPref, t, L }),
    [locale, langPref, setLangPref, t, L],
  );

  return createElement(I18nContext.Provider, { value }, children);
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useI18n must be used within I18nProvider");
  return ctx;
}
