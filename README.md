# TT SlideViewer 2.0

[中文文档](README.zh-CN.md)

A fast, offline Windows desktop viewer for **whole-slide images (WSI)** in digital pathology. Built with **Tauri v2 + React 19 + TypeScript + a hand-rolled Canvas 2D engine**, it reads `.mrxs`, `.svs`, `.ndpi`, `.scn`, `.bif`, `.tif` and more through a dynamically loaded **OpenSlide 4.0.1 engine** (`libopenslide-1.dll`, LGPL-2.1). It streams tiles by coordinate and adds **Label/Macro & metadata viewing, standard objective magnification presets, a full measurement and cell-counting suite, CSV/GeoJSON import/export, ROI export, rotation & flip, dual-pane registration with annotations on both panes, and image display adjustments**.

Tech stack: Tauri v2 + React 19 + TypeScript + Vite 5 + Tailwind CSS + lucide-react + Canvas 2D. **No Python, no local HTTP server, no sidecar process.**

| Slide library | Deep zoom | Dark theme |
|---|---|---|
| ![Slide library](docs/screenshots/01-slide-library.png) | ![Deep zoom](docs/screenshots/03-deep-zoom-nuclei.png) | ![Dark theme](docs/screenshots/10-dark-theme.png) |

| Settings & image quality | Annotations | Dual-pane compare |
|---|---|---|
| ![Settings](docs/screenshots/08-settings.png) | ![Annotations](docs/screenshots/07-annotations-done.png) | ![Dual pane](docs/screenshots/09-dual-pane.png) |

> Screenshots were taken with an earlier version; UI details follow 2.0.

**Status — Maintenance Mode:** Version `2.0` is feature-complete and the project is now in **maintenance mode** — only bug fixes and critical compatibility patches are accepted, with no major new feature roadmap (no deep-learning segmentation models, no custom slide decoders beyond OpenSlide, no cloud collaboration). The UI supports **Chinese / English switching**; the Windows installer is unsigned. **For research and teaching only — not for clinical diagnosis.** See [Positioning](#positioning-vs-qupath), [Known limitations](#7-known-limitations), and the [disclaimer](#disclaimer).

### Positioning (vs. QuPath)

TT SlideViewer is deliberately scoped as a **lightweight, offline Windows WSI viewer that needs no JVM, no Python, and launches with a double-click** (~5 MB installer with OpenSlide 4.0.1 bundled).

- **Good fit for TT SlideViewer**: fast daily browsing of `.mrxs / .svs / .ndpi / .tif` slides, side-by-side registered comparison, publication-ready ROI screenshots with scale bars and overlays, routine length/area/angle measurement with GeoJSON/CSV export, and instant classic stain-deconvolution (Ruifrok-Johnston + DoG) nuclei/IHC preview;
- **Better fit for QuPath**: when you need batch scripting, deep-learning nuclear segmentation (Cellpose / StarDist / InstanSeg), multiplex fluorescence, or full quantitative pathology pipelines, use [QuPath](https://qupath.github.io/).

---

## 1. Getting started

Requirements: Node.js ≥ 18, npm, Rust stable (MSVC), Windows 10/11 (the installer bootstraps WebView2 automatically when missing).

```bash
npm install
npm run tauri dev    # development (Vite HMR + incremental Rust build)
npm run release      # package (bumps patch version; keeps sources/crate/installer in sync)
```

Installer output (NSIS, per-user, no UAC prompt):

```
src-tauri/target/release/bundle/nsis/TT SlideViewer_<ver>_x64-setup.exe
```

Checks and tests:

```bash
npm run typecheck                                    # TypeScript
npm test                                             # Vitest: coords/rotation/flip, image adjustments, annotation I/O, geometry, queues
npm run build                                        # production frontend build
cd src-tauri && cargo test                           # Rust unit tests (OpenSlide binding, storage, commands)
```

GitHub Actions runs the same checks. Pushing a `v*` tag builds the installer and opens a **draft** release for manual review.

### Opening slides

- **Data root**: pick a folder in the app; supported slide files are discovered automatically. The sidebar offers search, site tabs and tooth filters.
- **Single file**: open one slide file directly from the sidebar or welcome card (for `.mrxs`, keep the companion dataset files alongside it).
- **Drag and drop**: drop a slide file to open it, or a folder to scan it as the data root.
- **Recent files** are remembered locally.
- The data root is strictly **read-only**; settings, annotations and exports go to the app data directory or user-chosen paths.

---

## 2. Formats and engine

| Item | Detail |
|---|---|
| Engine | OpenSlide **4.0.1**, loaded at runtime from `libopenslide-1.dll` (`src-tauri/src/openslide.rs`) |
| DLL lookup | `OPENSLIDE_DLL_PATH` env var → executable directory → `resources/` and adjacent locations |
| License | OpenSlide is **LGPL-2.1**; full text in `src-tauri/resources/OPENSLIDE-LICENSE.txt` |
| Formats | `.mrxs`, `.svs`, `.ndpi`, `.scn`, `.bif`, `.vms`, `.vmu`, `.tif` / `.tiff`, `.svslide` |
| Pyramid | Real levels, actual `downsample` ratios, tile size and grid reported per slide; the renderer picks the best level for the current scale |
| Stitching | **Native zero-seam output**: OpenSlide returns already-stitched tiles in slide coordinates; no legacy MIRAX photo-overlap measurement or seam panel is needed |
| Calibration | Per-slide µm/px (`mpp`); slides without calibration still display, but length/area measurement and scale bars are disabled |

> 2.0 completely replaces the old direct `Index.dat` parser and no longer uses `seams.json`, `SeamPanel`, `useSeams`, `seam.rs` or `index.rs`. Older notes claiming that `.mrxs` is broken or that OpenSlide cannot open MIRAX files are obsolete and have been removed.

App data lives in `%APPDATA%\com.tt.slideviewer\`:

| File | Contents |
|---|---|
| `settings.json` | Data root, cache budget, default zoom, theme, quality, status bar toggles |
| `annotations.json` | One unified annotation store keyed by stable `slide.key`; shared by left and right panes through one save queue |
| `views.json` | Remembered centre and scale per slide for "last position" |

Writes go to a temporary file, are flushed, then replace the old file (kept as `.bak`). Unparseable files are never overwritten: they are renamed to `<name>.corrupt-<timestamp>` and reported in the UI.

---

## 3. Features

### 3.1 Viewing and navigation
- Wheel/double-click zoom anchored at the cursor; drag or arrow-key pan; hold `Space` to pan from any tool; double-click fits the slide.
- Automatic level selection, coarse-ancestor fallback while loading (no blank flashes), rAF + dirty-flag rendering.
- Three quality presets: standard / high (default) / ultra, controlling level supersampling.
- Minimap with a live viewport **quad** that reflects rotation and flips; click to jump.
- **Rotation and flip**: unified affine viewport transform with free-angle rotation (`[` / `]` rotate ±90°, `Shift+0` resets), horizontal/vertical flips; tiles, overlays, hit testing and annotation dragging all stay consistent.
- **Image display adjustments**: brightness, contrast, gamma and saturation with live GPU preview on the tile canvas only; presets Default / H&E enhance / High contrast / Greyscale. Export applies the same pixel operations in the same order as the screen preview.
- Light / dark / system themes; custom frameless title bar, 8-direction resize hot zones, single instance, minimum 1024×680.

### 3.2 Slide information
- **Label / Macro and metadata viewer**: press `I` or use the title-bar info button to inspect vendor, objective power, dimensions, levels, MPP, associated Label / Macro images and the OpenSlide property table.
- **Standard objective magnification presets**: `MagPresetBar` offers 2×/4×/10×/20×/40×/100× style jumps based on the slide's objective power, plus fit, 100% actual size and zoom buttons.

### 3.3 Measurement and annotations
- **Distance measurement** with live µm/mm readout, draggable endpoints, numbered ticks along the line, and an adaptive scale bar (1/2/5 × 10ⁿ).
- **Full measurement toolkit**: measure `M`, rectangle area `R`, polygon area `G`, ellipse area `O`, polyline length `L`, angle `N`, arrow `A`, freehand `P`, text `T`.
- **Cell counting**: `C` drops markers with category colours (nucleus / positive / negative / mitosis / other), category summaries and editable labels.
- **ROI auto-counting**: select a rect/polygon ROI or use `框选自动计数`; H&E nuclei and IHC H-DAB modes with live preview while adjusting sensitivity, nucleus diameter, split strength and DAB threshold, one-click adopt into editable count markers, and CSV summaries with density/positive rate.
- **Editing**: select, drag, adjust geometry handles, edit colours/captions, delete; per-annotation visibility and global hide; undo/redo with per-slide history.
- **Annotation panel**: list, selection/jump, rename, colour, visibility, clear all and counts.
- **CSV / GeoJSON import and export**: measurements and counts to CSV; full annotation import/export as GeoJSON with units, category and styling.

### 3.4 Export
- **ROI export**: current view or marquee selection, target level, PNG / JPEG.
- Optional annotation overlays and adaptive scale bar; save to disk or copy to clipboard.
- Display adjustments are applied to exported pixels so exports match the screen.

### 3.5 Dual-pane compare and registration
- Side-by-side slides with a draggable splitter; the right slide can be switched at any time.
- **Registration lock**: the floating pill bar at the top centre toggles 「配准已锁定 / Registration locked」 and 「自由对齐 / Free align」. Locking computes the slide-space relation from the pane centres, scale ratio and angle delta; moving either pane while locked updates the other accordingly.
- **Free align** leaves panes independent.
- **Reset alignment** centres both slides on their tissue bbox with a common fit scale, clears rotation/flips, and resets the registration offset.
- **Annotations on both panes**: click a pane to focus it. Tools, annotation panel, status bar, magnification bar, undo/redo, text dialog, clearing, import/export and delete all target the focused pane. Both panes share the same `annotations.json` store but keep separate per-slide keys and undo histories.
- Subtle header badges: left shows the slice name with an active indicator; right has the slide switcher with an active indicator.

### 3.6 Out of scope
Whole-slide flattened export, multiplex fluorescence, Z-stacks, cloud upload, AI analysis.

---

## 4. Architecture

```
┌──────────────────────────────────────────────────┐
│ Tauri window (single process)                     │
│  WebView (React)            Rust core            │
│  ┌────────────────┐ invoke  ┌──────────────────┐ │
│  │ Canvas engine  │ ──────► │ OpenSlide 4.0.1  │ │
│  │ UI / annots    │ ◄────── │ runtime binding, │ │
│  └────────────────┘  binary │ tiles, metadata  │ │
│                              └────────┬─────────┘ │
└───────────────────────────────────────┼───────────┘
                                        ▼
                      libopenslide-1.dll / WSI files (read-only)
```

- `src-tauri/src/openslide.rs` resolves OpenSlide entry points at runtime (tiles, associated images, properties); `slide.rs` wraps slide handles and info; `commands.rs` exposes IPC; `store.rs` handles safe persistence.
- Tiles travel over `tauri::ipc::Response` as raw bytes (no base64), capped at 256 tiles / 12 MiB per batch; the frontend sweeps in 128-tile strips and dedupes in-flight requests.
- `src-tauri/src/cell_detect.rs` implements pure-Rust stain deconvolution (H&E / IHC H-DAB) and multi-scale DoG ROI cell/nuclei detection.
- `TileCache` (`src/lib/tileCache.ts`) decodes to `ImageBitmap` and evicts LRU entries with `bmp.close()`.
- Renderer (`src/components/ViewerCanvas.tsx`): dual canvas (tiles + annotation overlay), DPR-aware backing store, affine rotation/flip, pixel snapping at multiples of 90° and smoothed half-pixel overlap otherwise, GPU filter preview. Overlay and hit testing share the affine math in `src/lib/coords.ts`.
- Annotation store (`src/hooks/useSlide.ts`): single `annotations.json`, debounced serialized `SaveQueue`, keyed API for primary/secondary panes and per-key undo history.

---

## 5. Keyboard shortcuts

The same table is available in-app with `F1` or `?`. While an input is focused, keys go to the input.

| Key | Action |
|---|---|
| wheel / double-click | zoom at the cursor |
| drag · arrow keys | pan (`Shift` + arrows: larger step) |
| hold `Space` + drag | pan from any tool |
| `+` / `=` · `-` / `_` | zoom in / out (×1.35) |
| `0` | fit slide to window |
| `[` / `]` | rotate focused pane -90° / +90° |
| `Shift` + `0` | reset rotation and flips on focused pane |
| `F` | toggle fullscreen |
| `V` | toggle dual-pane compare (click a pane to focus) |
| `H` | pan |
| `M` | measure distance |
| `G` · `O` · `L` · `N` | polygon area · ellipse area · polyline length · angle |
| `C` | count marker |
| `R` · `A` · `P` · `T` | rectangle · arrow · freehand · text |
| `I` | slide info / Label / Macro / metadata |
| `Enter` / double-click | finish polygon or polyline |
| `Ctrl`+`Z` | undo on focused pane |
| `Ctrl`+`Shift`+`Z` / `Ctrl`+`Y` | redo |
| `Delete` / `Backspace` | delete selected annotation on focused pane |
| `Esc` | cancel current action / close popover, back to pan |
| `Ctrl`+`S` | export focused pane view |
| `F1` / `?` | this table |

Pressing the active tool's key returns to pan. Rotation, flips and display adjustments are also available in the top-right adjustments popover.

---

## 6. Project structure

```
tt-slideviewer/
├─ README.md / README.zh-CN.md
├─ CHANGELOG.md
├─ docs/screenshots/             # README screenshots (anonymous demo data)
├─ docs/SEAM_CORRECTION.md       # archived legacy MIRAX seam notes (unused in 2.0)
├─ src/
│  ├─ App.tsx                    # app shell: settings, shortcuts, export, dual registration, focus
│  ├─ components/
│  │  ├─ ViewerCanvas.tsx        # Canvas engine, rotation/flip, filters, overlays, export
│  │  ├─ AdjustmentsPopover.tsx  # display adjustments + rotation/flip popover
│  │  ├─ AnnotationPanel.tsx     # annotation list, stats, import/export
│  │  ├─ AutoCountPanel.tsx      # ROI auto cell/nuclei counting panel
│  │  ├─ ExportDialog.tsx        # ROI / overlays / format / clipboard export
│  │  ├─ SlideMetaModal.tsx      # Label / Macro and metadata viewer
│  │  ├─ Minimap.tsx             # rotated viewport quad minimap
│  │  ├─ ToolBar.tsx             # toolbar and objective magnification presets
│  │  ├─ ShortcutHelp.tsx        # shortcut table
│  │  ├─ SplitPane.tsx           # dual-pane splitter
│  │  ├─ StatusBar.tsx / TitleBar.tsx / SettingsDialog.tsx / SlideList.tsx / ResizeHandles.tsx
│  │  └─ ui/                     # shared UI (MorphingDialog, SpringSelect, ...)
│  ├─ hooks/
│  │  ├─ useSlide.ts             # slide list/info + keyed annotation store and undo history
│  │  └─ useViews.ts             # "last position"
│  └─ lib/
│     ├─ coords.ts               # affine viewport math, level picking, visible AABB, scale bar
│     ├─ imageAdjust.ts          # gamma LUT, pixel adjustments, presets
│     ├─ geometry.ts / annotationDraw.ts / annotationIO.ts
│     ├─ magnification.ts / slideKey.ts / saveQueue.ts / tileCache.ts
│     ├─ ipc.ts                  # invoke wrappers + binary frame parser
│     └─ toastQueue.ts / theme.ts / types.ts / utils.ts
└─ src-tauri/
   ├─ resources/libopenslide-1.dll
   ├─ resources/OPENSLIDE-LICENSE.txt
   └─ src/
      ├─ main.rs / lib.rs
      ├─ openslide.rs            # OpenSlide 4.0.1 runtime binding
      ├─ slide.rs                # slide handle, info, region reads
      ├─ cell_detect.rs          # pure-Rust stain deconvolution & ROI cell counter
      ├─ commands.rs             # IPC commands
      └─ store.rs                # safe app-data persistence
```

---

## 7. Known limitations

- **Format support follows OpenSlide 4.0.1**: corrupt slides, missing companion files (for example `.mrxs` without its dataset folder) or unsupported compression cannot be opened.
- **UI language & platform**: supports Chinese and English UI switching (via the title bar toggle or Settings: System / 简体中文 / English); Windows only.
- **Unsigned installer & Windows SmartScreen**: the Windows installer is not code-signed. On first launch, Windows SmartScreen will display *"Windows protected your PC / Unknown publisher"*. Click **"More info" → "Run anyway"** to proceed, or verify the SHA256 digest on the Release page / build locally from source with `npm run tauri build`.
- **Installation on a clean machine is not fully tested**: automatic WebView2 bootstrap, mixed-DPI multi-monitor setups and Windows 10.
- **Process memory exceeds the cache budget**: the status bar counts tile bitmaps only; WebView2 and decoding add overhead. Lower the cache budget on memory-constrained machines.
- **Rotated-view export**: ROI export reads the axis-aligned layer-0 bounding box of the visible region without baking screen rotation/flip into pixels; display adjustments are applied.
- **Dual registration is a 2D affine approximation**: locking uses centre offset, scale ratio and angle delta; flips are not part of the registration relation and reset alignment clears them.

## Privacy

This repository does **not** contain any patient data. Case names in screenshots use anonymous identifiers; no clinical information or original slide names are committed.

## Disclaimer

This software is provided "as is", **for research and teaching only — not for clinical diagnosis**, without any warranty. Follow your institution's rules on the use and display of digital slides of human specimens.

## License

- This project: [MIT](LICENSE)
- OpenSlide (`libopenslide-1.dll`): [LGPL-2.1](src-tauri/resources/OPENSLIDE-LICENSE.txt)
