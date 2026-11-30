# TT SlideViewer

[中文文档](README.zh-CN.md)

A fast, offline Windows desktop viewer for **MIRAX (3DHISTECH Pannoramic) digital pathology slides** stored as raw `.dat` tile data. Built with **Tauri v2 + React**, it parses `Index.dat` directly, streams JPEG tiles by coordinate, and renders a 9-level pyramid on a hand-rolled Canvas 2D engine — with camera-photo stitch correction, µm-accurate measurement, persistent annotations and PNG export.

| Slide library | Deep zoom (L0, 206%, 0.274 µm/px) | Dark theme |
|---|---|---|
| ![Slide library](docs/screenshots/01-slide-library.png) | ![Deep zoom](docs/screenshots/03-deep-zoom-nuclei.png) | ![Dark theme](docs/screenshots/10-dark-theme.png) |

| Settings & image quality | Annotations | Dual-pane compare |
|---|---|---|
| ![Settings](docs/screenshots/08-settings.png) | ![Annotations](docs/screenshots/07-annotations-done.png) | ![Dual pane](docs/screenshots/09-dual-pane.png) |

> The screenshots were taken with 1.2. In 1.3 only details differ: toolbar buttons carry their shortcut, the sidebar's site tabs and tooth filter sit on two rows, and the title bar has a shortcut-help button.

> **Installer size: about 2 MB.** No backend process, no local HTTP server, no sidecar — closing the window is a full exit.

**Status:** a usable engineering release, not validated clinical software. It has been tested on one scanner's slides only, the installer is not code-signed, and the UI is Chinese only. See [Known limitations](#known-limitations) and the [disclaimer](#disclaimer).

## Why another viewer?

The source slides come with a **broken `.mrxs` file** (its bytes are actually a renamed preview JPEG, starting `FF D8` instead of `MRXS`). OpenSlide/QuPath readers fail on it. This app ignores `.mrxs` entirely and reads the raw tile store instead. [OpenSeadragon] was also ruled out: it assumes a uniform square-tile grid, while MIRAX tiles are not square and levels 0–4 are sparse — a custom Canvas engine keeps full control.

## Features

- **Stitch correction** — the image appears at once; the scanner's photo overlaps are measured in the background and removed in place. Can be switched off, cleared per slide (and stays cleared), corrected by hand, or run for a whole folder. **Clearing can be undone.**
- **One undo history** — annotations and stitch operations share `Ctrl+Z` / `Ctrl+Shift+Z` for the session.
- **Shape annotations** — rectangle / arrow / freehand / text. Click to select (an arrow by its shaft, a rectangle by its edge, a stroke by its line), drag to move, add a caption, `Delete` to remove.
- **Measurement** — two-point lines with a live µm/mm readout, computed on the corrected image; endpoints can be dragged and numbered ticks placed along the line. Plus an adaptive scale bar.
- **Image quality** — standard / high (default) / ultra, controlling level-selection supersampling.
- **Slide library** — thumbnail per case, instant search, filter by site (palate/gingiva) and tooth (G1–G8). Folders that cannot be read are reported, not silently dropped.
- **Viewer** — wheel/double-click zoom anchored at the cursor, drag or arrow-key pan, **hold Space to pan from any tool**, automatic level switching with coarse-first fallback (no blank flashes).
- **Minimap** — bottom-right overview with a live viewport rectangle, click to jump.
- **PNG export** — current view or marquee region at the current level's native resolution.
- **Dual-pane compare** — side-by-side slides with a draggable splitter; **both panes are stitch-corrected** and zoom/pan sync both ways. Annotations and measurements live in the left pane.
- **"Last position"** — with this default zoom, each slide reopens where it was left.
- **Status bar** — level, zoom, layer-0 coordinate under the cursor, cache hit rate and size (both optional).
- **Themes** — light / dark / follow system.
- **Frameless window** — custom title bar, 8-direction resize hot zones, single instance, remembered geometry, minimum 1024×680.

Deliberately out of scope (would OOM or exceed the brief): whole-slide export, fluorescence, Z-stacks, cloud upload, AI analysis.

## Getting started

### Install

Grab `TT SlideViewer_<ver>_x64-setup.exe` from [Releases] (NSIS, per-user, no UAC prompt) or build it yourself. The installer is **not code-signed**: SmartScreen will show an "unknown publisher" warning the first time.

```bash
npm install
npm run release
# → src-tauri/target/release/bundle/nsis/TT SlideViewer_<ver>_x64-setup.exe
```

Requirements to build: Node.js ≥ 18, Rust stable (MSVC), Windows 10/11. The installer bootstraps WebView2 automatically on machines that lack it (requires internet once).

#### Versioning

`package.json` is the single source of truth for the version; `src-tauri/tauri.conf.json` points at it (`"version": "../package.json"`), and `src-tauri/Cargo.toml` is kept in sync automatically.

`npm run release` bumps the **patch** number *before* the bundler starts, so the installer file name always matches the build:

```bash
npm run release                          # 1.1.0 → 1.1.1 → 1.1.2 …
node scripts/bump-version.mjs set 1.2.0  # pin an exact version (next build ships 1.2.0)
node scripts/bump-version.mjs minor      # 1.2.0, or major
```

The bump has to happen before `tauri build` starts: Tauri resolves `tauri.conf.json` once, at launch, and the installer name comes from that snapshot. Running `npx tauri build` directly therefore builds the *current* version without incrementing it — use `npm run release` for shipping builds.

A version that has never shipped is left untouched by the bump, so a manually pinned version is not silently incremented before it reaches a user. The number is shown in **Settings → About**.

#### Tests and CI

```bash
npm run typecheck          # TypeScript
npm test                   # unit tests: coordinates, stitch geometry, the toast queue
cd src-tauri && cargo test # index parsing, safe storage, overlap measurement
```

GitHub Actions runs the same commands on every push to `main` and on pull requests. Pushing a `v*` tag builds the installer and opens a **draft** release, to be checked by hand before publishing.

### Prepare data

The app mounts a **data root** folder — read-only, never modified:

```
DATA_ROOT/                     ← select this folder in the app
├─ Case 01 G1 Palate/          ← one folder per slide, any name
│  ├─ Index.dat                ★ required — tile index table
│  ├─ Slidedat.ini             scan parameters (µm/px)
│  └─ Data0000.dat … Data0021.dat   raw JPEG tile streams
├─ Case 02 G2 Palate/
└─ …
```

- The app scans the **direct children** of the selected folder; a child counts as a slide iff it contains `Index.dat`.
- **ZIP archives are not mounted directly** — extract to a real folder first, then select the parent folder.
- `.mrxs` files are ignored (they are broken in this dataset and never read by the app).
- Slide folders must not be nested inside each other.
- The app **never writes to the data root** — settings, annotations and exports live in the app data directory and user-chosen paths.

Three ways to point the app at your data root (first match wins):

1. In-app: “Change folder” button or Settings dialog
2. `TT_SLIDE_DATA_ROOT` environment variable
3. Auto-detect: a `DATA/` folder next to the executable (up to 4 levels up) or in the working directory

### Validate your data

```bash
cd src-tauri
cargo run --release --example validate -- <DATA_ROOT> [--anonymize] [--seams]
```

Parses every slide, checks the level pyramid and each tile's JPEG SOI/EOI markers, prints a per-slide table. `--anonymize` leaves the folder names out of the output; `--seams` also measures every slide's photo boundaries. **Run it before trusting the app on a new batch of slides** — everything below was measured on one dataset.

## Data format notes

Facts about this MIRAX flavor (measured on 16 slides / ~249k tiles), implemented in `src-tauri/src/index.rs`:

- `Index.dat`: 325-byte header, then 16-byte little-endian records — four `u32` fields in **two rotated layouts** (`[key, offset, length, fileno]` vs `[length, fileno, key, offset]`), decided per data file by counting which position holds a plausible `fileno`.
- The stored `length` is unreliable; lengths are recomputed from neighbouring offsets and trimmed at the EOI marker.
- **Level inference**: no fixed fileno→level table (it differs between slides). Instead the 2-adic valuation histogram of keys decides — level-k keys are multiples of 2^k, ~half of them not of 2^(k+1).
- **Coordinates**: `t = key >> level; x = t % IMAGENUMBER_X; y = t / IMAGENUMBER_X`. `IMAGENUMBER_X` (296 here) comes from each slide's own `Slidedat.ini`; it is **not** the per-level column count. Tile (x, y) at level k covers layer-0 pixels `[x·tileW·2^k, y·tileH·2^k]`.
- Levels 0–4 are **sparse** (only tissue tiles are stored); 5–8 are full rectangles. Tiles must be placed by (x, y), never by file order.
- **Geometry is read per slide, not hard-coded.** Tile size comes from each tile's own JPEG header (303×253 here), the grid width and the photo block size from `Slidedat.ini`, the number of levels from the index. µm/px comes from `MICROMETER_PER_PIXEL_X`; if a slide does not state it, the value is unknown and **measurement is disabled for that slide** rather than borrowing another slide's number.
- A tile that decodes to the wrong size is skipped and reported, an out-of-range level is an error — neither ends the process.
- Level 0 is ~4.3 gigapixels (~12.8 GB uncompressed RGB) — compositing the whole slide is forbidden by design; tiles are streamed per viewport.

## Stitch correction

Each MIRAX camera photo is an 8×8 block of tiles. Photos overlap by ~126–137 layer-0 px (~35 µm) at their edges; the stored tiles do not overlap (`IMAGE_OVERLAP_MICROMETERS_X/Y = 0`). A uniform tile grid therefore redraws that band at every eighth boundary.

**The file gives the positions; only the width is measured.** `CameraImageDivisionsPerSide = 8` in `Slidedat.ini` fixes where a seam can be (after tile 7, 15, 23 …). The one unknown is how many pixels each boundary repeats, which the app measures in the background (~2–5 s) while the image is already on screen. The result is a single layer-0 table per slide, saved and reused; every other level is derived from it.

Rendering converts each boundary to an exact fractional position and draws every tile as multiple `{s0,s1,d0,d1}` segments that omit the duplicated band, so destination edges touch exactly and level-to-level transitions stay continuous. Measurement lengths are computed on the corrected image: a line across a photo boundary does not include the band that was removed. Per-tile translation is deliberately not used — it opens gaps on the perpendicular tile grid.

The full write-up — data structures, the three rules that keep the grid consistent, and where the approach does not apply — is in **[docs/SEAM_CORRECTION.md](docs/SEAM_CORRECTION.md)** (Chinese).

## Architecture

One process, no sidecar:

```
┌───────────────────────────────────────────────┐
│  Tauri window (the only process)              │
│  WebView (React)           Rust core          │
│  ┌───────────────┐  invoke  ┌────────────────┐ │
│  │ Canvas engine  │ ───────► │ index parse    │ │
│  │ UI / annots    │ ◄─────── │ tile seek+read │ │
│  └───────────────┘  binary  └───────┬────────┘ │
└─────────────────────────────────────┼──────────┘
                                      ▼
                               DATA_ROOT/*.dat
```

- Tiles travel over `tauri::ipc::Response` as **raw bytes** (no base64): `[u32 count]{[u32 x][u32 y][u32 len][jpeg bytes]}*`, little-endian, ≤600 tiles per batch.
- The frontend decodes tiles into `ImageBitmap`s and keeps an LRU cache (default 400 MB budget, `bmp.close()` on evict).
- Renderer: dual canvas (tiles + annotation overlay), rAF + dirty-flag, DPR-aware backing store, coarse-ancestor fallback while zooming. Tiles are drawn as multiple source/destination segments that omit the photo-overlap bands.
- **App data** lives in `%APPDATA%\com.tt.slideviewer\`: `settings.json`, `annotations.json`, `seams.json` and `views.json` (remembered positions; safe to delete). Every write goes to a temporary file first, is flushed, then replaces the old one, which is kept as `.bak`. A file that cannot be parsed is never overwritten: it is renamed to `<name>.corrupt-<timestamp>`, the app starts from an empty one and says so in the UI.

## Keyboard shortcuts

The same table is in the app (`F1` or `?`). While an input field has the focus, every key goes to that field.

| Key | Action |
|---|---|
| wheel / double-click | zoom at the cursor |
| drag · `↑` `↓` `←` `→` | pan (`Shift` + arrow: larger step) |
| hold `Space` + drag | pan from any tool |
| `+` / `=` · `-` / `_` | zoom in / out (×1.35) |
| `0` | fit slide to window |
| `F` | toggle fullscreen |
| `V` | toggle dual-pane compare |
| `H` · `M` · `R` · `A` · `P` · `T` | pan · measure · rectangle · arrow · pen · text |
| `Ctrl`+`Z` | undo the last step (annotation or stitch operation) |
| `Ctrl`+`Shift`+`Z` / `Ctrl`+`Y` | redo |
| `Delete` / `Backspace` | delete the selected annotation, or the last one |
| `Esc` | cancel the current action, back to panning |
| `Ctrl`+`S` | export the current view as PNG |
| `F1` / `?` | this table |

Pressing the key of the active tool returns to panning.

## Known limitations

- **Tested on one dataset.** Every measurement in this README comes from 16 slides off a single scanner (3DHISTECH Pannoramic). Nothing is known about other models or other MIRAX versions. Where the structure fields are missing or differ, no stitch correction is applied and the raw grid is shown.
- **The overlap width is measured, not read.** Where a seam sits comes from `Slidedat.ini`; how many pixels it repeats is estimated from pixel correlation. Strongly periodic textures can fool it (seen on a synthetic texture, not on real tissue). The vendor position table in `Data0015.dat` is not parsed. If tissue looks torn or doubled at a photo boundary, correct it by hand in the stitch panel or switch correction off for that slide.
- **The installer is not code-signed** (SmartScreen warning).
- **Installation was not tested on a clean machine** — the automatic WebView2 bootstrap, mixed-DPI multi-monitor setups and Windows 10 are untested.
- **Memory is higher than the cache budget.** The "cache" figure in the status bar is the size of the tile bitmaps themselves; measured, each cached MB costs about 3 MB of process memory. In 10-minute browsing sessions the processes' working set levelled off at ~1.25–1.3 GB with the cache partly filled and at ~1.5–1.65 GB with the 400 MB budget full, then stayed flat; the rest is WebView2 itself. On a machine short of RAM, lower the cache budget in Settings.
- **Chinese UI only; Windows only.**
- In dual-pane compare, annotations and measurements are made in the left pane only.
- The screenshots were taken with 1.2.

## Privacy

This repository does **not** contain any patient data. Case names in the screenshots are replaced with anonymous identifiers such as `3 · G3 Palate`; no clinical information or original slide names are committed.

## Disclaimer

This software is provided "as is", **for research and teaching only — not for clinical diagnosis**, and without any warranty. Follow your institution's rules on the use and display of digital slides of human specimens.

## License

[MIT](LICENSE)

[OpenSeadragon]: https://openseadragon.github.io/
[Releases]: https://github.com/TTDiang2/TT_SlideViewer/releases
