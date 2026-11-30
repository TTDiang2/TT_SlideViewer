//! IPC commands exposed to the frontend.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State, ipc::Response};

use crate::seam;
use crate::slide::Slide;
use crate::store;

/* --------------------------------------------------------------- state */

#[derive(Default)]
pub struct Store {
    slides: HashMap<String, Arc<Slide>>,
}

/// Parsed slides, shared by every command.
pub struct AppState {
    pub store: Mutex<Store>,
}

impl AppState {
    fn lock(&self) -> MutexGuard<'_, Store> {
        // A poisoned lock only means a thread panicked while holding it. The
        // map itself is still consistent (nothing inside can panic), so the
        // app must not become unusable because of it.
        self.store.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The parsed slide with this id, parsing it now if this is the first time.
    /// The lock is held to look the slide up or to insert it - never while
    /// parsing, so one slide being read does not hold up tile requests.
    fn get(&self, id: &str) -> Result<Arc<Slide>, String> {
        if let Some(s) = self.lock().slides.get(id).cloned() {
            return Ok(s);
        }
        let dir = PathBuf::from(id);
        if !dir.join("Index.dat").exists() {
            return Err(format!("不是有效的切片目录: {id}"));
        }
        let slide = Arc::new(Slide::open(&dir)?);
        let mut store = self.lock();
        // another command may have parsed the same slide in the meantime
        Ok(store.slides.entry(id.to_string()).or_insert(slide).clone())
    }
}

/// Run blocking work on the blocking pool and flatten the join result, so the
/// async workers stay free for tile requests.
async fn blocking<T, F>(work: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(work).await {
        Ok(result) => result,
        Err(e) => Err(format!("后台任务失败: {e}")),
    }
}

/// Run a computation that could in principle panic, and turn the panic into an
/// error: the process survives, and the caller is told instead of being left
/// with a promise that never settles.
fn guarded<T, F>(what: &str, work: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String>,
{
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(work)) {
        Ok(result) => result,
        Err(payload) => Err(format!("{what}时发生内部错误: {}", panic_message(payload.as_ref()))),
    }
}

fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "未知原因".to_string()
    }
}

/* --------------------------------------------------------------- names */

/// Split a slide folder name into (case number, site, tooth).
fn split_name(name: &str) -> (String, String, String) {
    let parts: Vec<&str> = name.split_whitespace().collect();
    // Case number: prefer a pure-digit token, fall back to the first token.
    let case_no = parts
        .iter()
        .find(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
        .or_else(|| parts.first())
        .map(|s| s.to_string())
        .unwrap_or_default();
    let mut site = String::new();
    let mut tooth = String::new();
    for p in parts.iter().rev() {
        let lower = p.to_lowercase();
        if p.contains('腭') || p.contains('龈') || lower.contains("palate") || lower.contains("gingiva") {
            site = p.to_string();
            break;
        }
    }
    for p in &parts {
        let up = p.to_uppercase();
        if up.len() >= 2 && up.starts_with('G') && up[1..].chars().all(|c| c.is_ascii_digit()) {
            tooth = up;
            break;
        }
    }
    (case_no, site, tooth)
}

#[derive(Serialize)]
pub struct SlideMeta {
    pub id: String,
    pub name: String,
    pub case_no: String,
    pub site: String,
    pub tooth: String,
    pub levels: usize,
    pub tiles: usize,
    pub mpp: f64,
    pub width: u64,
    pub height: u64,
    pub size_mb: u64,
}

#[derive(Serialize)]
pub struct LevelInfo {
    pub level: u8,
    pub tiles: usize,
    pub width: u64,
    pub height: u64,
    pub mpp: f64,
}

#[derive(Serialize)]
pub struct SlideInfo {
    pub id: String,
    pub name: String,
    pub case_no: String,
    pub site: String,
    pub tooth: String,
    /// layer-0 micrometres per pixel; 0 when the scan does not say
    pub mpp: f64,
    /// layer-0 canvas
    pub width: u64,
    pub height: u64,
    /// tissue bounding box in layer-0 pixels
    pub bbox: [u64; 4],
    pub levels: Vec<LevelInfo>,
    pub size_mb: u64,
    /// Layout of this scan, read from Slidedat.ini and the tiles
    pub tile_w: u32,
    pub tile_h: u32,
    pub grid_w: u32,
    pub grid_h: u32,
}

fn meta_of(s: &Slide) -> SlideMeta {
    let (case_no, site, tooth) = split_name(&s.name);
    SlideMeta {
        id: s.id.clone(),
        name: s.name.clone(),
        case_no,
        site,
        tooth,
        levels: s.level_count(),
        tiles: s.tile_count(),
        mpp: s.index.mpp0,
        width: s.index.bbox0[2],
        height: s.index.bbox0[3],
        size_mb: s.file_size() / (1024 * 1024),
    }
}

/* --------------------------------------------------------------- slides */

/// A folder under the data root that looks like a slide but could not be opened.
#[derive(Serialize)]
pub struct SkippedSlide {
    pub name: String,
    pub reason: String,
}

#[derive(Serialize, Default)]
pub struct ListSlidesResult {
    pub slides: Vec<SlideMeta>,
    pub skipped: Vec<SkippedSlide>,
}

fn sort_key(p: &Path) -> u32 {
    p.file_name()
        .and_then(|s| s.to_string_lossy().split_whitespace().next().map(|t| t.to_string()))
        .and_then(|t| t.parse::<u32>().ok())
        .unwrap_or(u32::MAX)
}

fn list_slides_blocking(app: &AppState, root: &Path) -> Result<ListSlidesResult, String> {
    if !root.is_dir() {
        return Err(format!("目录不存在: {}", root.display()));
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    let mut skipped: Vec<SkippedSlide> = Vec::new();
    for ent in fs::read_dir(root).map_err(|e| format!("读取目录失败: {e}"))?.flatten() {
        let p = ent.path();
        if !p.is_dir() {
            continue;
        }
        if p.join("Index.dat").exists() {
            candidates.push(p);
        } else if p.join("Slidedat.ini").exists() {
            // Looks like a slide but cannot be opened as one. It must be
            // reported: a slide that just disappears from the library sends
            // the user looking for a problem that is not theirs.
            skipped.push(SkippedSlide {
                name: ent.file_name().to_string_lossy().into_owned(),
                reason: "缺少 Index.dat".into(),
            });
        }
    }
    candidates.sort_by_key(|p| sort_key(p));
    let mut slides = Vec::new();
    for dir in candidates {
        let name = dir.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let id = dir.to_string_lossy().into_owned();
        match app.get(&id) {
            Ok(s) => slides.push(meta_of(&s)),
            Err(e) => skipped.push(SkippedSlide { name, reason: e }),
        }
    }
    skipped.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(ListSlidesResult { slides, skipped })
}

#[tauri::command]
pub async fn list_slides(state: State<'_, Arc<AppState>>, root: String) -> Result<ListSlidesResult, String> {
    let app = state.inner().clone();
    blocking(move || list_slides_blocking(&app, Path::new(&root))).await
}

/// Warm the parse cache in the background so opening a slide is instant.
#[tauri::command]
pub async fn warm_slides(state: State<'_, Arc<AppState>>, ids: Vec<String>) -> Result<(), String> {
    let app = state.inner().clone();
    blocking(move || {
        for id in ids {
            if app.lock().slides.contains_key(&id) {
                continue;
            }
            // Failures were already reported by list_slides (or will be by
            // slide_info when the slide is opened); warming is best effort.
            if let Ok(s) = Slide::open(Path::new(&id)) {
                app.lock().slides.entry(id).or_insert_with(|| Arc::new(s));
            }
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn slide_info(state: State<'_, Arc<AppState>>, id: String) -> Result<SlideInfo, String> {
    let app = state.inner().clone();
    blocking(move || {
        let s = app.get(&id)?;
        let (case_no, site, tooth) = split_name(&s.name);
        let levels = s
            .index
            .levels
            .iter()
            .enumerate()
            .filter(|(_, l)| !l.tiles.is_empty())
            .map(|(i, l)| LevelInfo {
                level: i as u8,
                tiles: l.tiles.len(),
                width: l.w,
                height: l.h,
                mpp: s.index.mpp0 * (1u64 << i) as f64,
            })
            .collect();
        Ok(SlideInfo {
            id: s.id.clone(),
            name: s.name.clone(),
            case_no,
            site,
            tooth,
            mpp: s.index.mpp0,
            width: s.index.w0,
            height: s.index.h0,
            bbox: s.index.bbox0,
            levels,
            size_mb: s.file_size() / (1024 * 1024),
            tile_w: s.index.tile_w,
            tile_h: s.index.tile_h,
            grid_w: s.index.grid_w,
            grid_h: s.index.grid_h,
        })
    })
    .await
}

/// Tiles a batch returns at most; the frontend sweeps larger regions in strips.
const MAX_TILES_PER_BATCH: u32 = 600;

#[tauri::command]
pub async fn get_tiles(
    state: State<'_, Arc<AppState>>,
    id: String,
    level: u8,
    x0: u32,
    y0: u32,
    x1: u32,
    y1: u32,
) -> Result<Response, String> {
    let slide = state.inner().get(&id)?;
    let mut frame: Vec<u8> = Vec::with_capacity(4096);
    frame.extend_from_slice(&0u32.to_le_bytes());
    let mut count = 0u32;
    // A level the slide does not have simply has no tiles.
    if let Some(lv) = slide.index.levels.get(level as usize) {
        let (mut a, mut b) = (x0, y0);
        let (mut c, mut d) = (x1, y1);
        if a > c {
            std::mem::swap(&mut a, &mut c);
        }
        if b > d {
            std::mem::swap(&mut b, &mut d);
        }
        // Clamp to the tiles that exist at this level: a request for a
        // gigantic empty rectangle must not be walked cell by cell.
        let (max_x, max_y) = (lv.w / slide.index.tile_w as u64, lv.h / slide.index.tile_h as u64);
        a = (a as u64).min(max_x) as u32;
        c = (c as u64).min(max_x) as u32;
        b = (b as u64).min(max_y) as u32;
        d = (d as u64).min(max_y) as u32;
        'outer: for y in b..=d {
            for x in a..=c {
                if count >= MAX_TILES_PER_BATCH {
                    break 'outer;
                }
                let Some(t) = lv.get(x, y) else { continue };
                let Some(bytes) = slide.read_tile(t) else { continue };
                frame.extend_from_slice(&x.to_le_bytes());
                frame.extend_from_slice(&y.to_le_bytes());
                frame.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
                frame.extend_from_slice(&bytes);
                count += 1;
            }
        }
    }
    frame[0..4].copy_from_slice(&count.to_le_bytes());
    Ok(Response::new(frame))
}

/// Returns `[u32 width][u32 height][RGBA pixels]` for a coarse composite.
#[tauri::command]
pub async fn slide_thumb(state: State<'_, Arc<AppState>>, id: String, kind: String) -> Result<Response, String> {
    let app = state.inner().clone();
    // Compositing a level decodes dozens of JPEGs. On an async worker that
    // delays every tile request behind it at start-up, when the whole
    // library asks for its thumbnails at once.
    blocking(move || Ok(app.get(&id)?.thumbnail(&kind)))
        .await
        .map(|composite| match composite {
            Some((w, h, px)) => {
                let mut out = Vec::with_capacity(px.len() + 8);
                out.extend_from_slice(&w.to_le_bytes());
                out.extend_from_slice(&h.to_le_bytes());
                out.extend_from_slice(&px);
                Response::new(out)
            }
            None => Response::new(Vec::new()),
        })
}

#[tauri::command]
pub fn default_root() -> Option<String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(v) = std::env::var("TT_SLIDE_DATA_ROOT") {
        candidates.push(PathBuf::from(v));
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut p = exe.clone();
        for _ in 0..4 {
            if let Some(parent) = p.parent() {
                p = parent.to_path_buf();
                candidates.push(p.join("DATA"));
                candidates.push(p.join("data"));
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("DATA"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("DATA"));
        }
    }
    for c in candidates {
        if c.is_dir()
            && fs::read_dir(&c)
                .map(|rd| {
                    rd.flatten()
                        .any(|e| e.path().is_dir() && e.path().join("Index.dat").exists())
                })
                .unwrap_or(false)
        {
            return Some(c.to_string_lossy().to_string());
        }
    }
    None
}

#[tauri::command]
pub fn save_export(path: String, bytes_b64: String) -> Result<String, String> {
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(bytes_b64.trim())
        .map_err(|e| format!("图像解码失败: {e}"))?;
    let p = PathBuf::from(&path);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    // No backup copy: this is a file the user chose to write, not a store.
    store::write_atomic(&p, &bytes, false).map_err(|e| format!("写入失败: {e}"))?;
    Ok(p.to_string_lossy().to_string())
}

/* --------------------------------------------------------------- stores */

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位应用数据目录: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建应用数据目录: {e}"))?;
    Ok(dir)
}

/// A store was unreadable and has been moved aside to `recovered_from`; the
/// app started from defaults.
#[derive(Serialize)]
pub struct Recovered {
    pub recovered_from: Option<String>,
}

fn recovered(aside: &Option<PathBuf>) -> Recovered {
    Recovered {
        recovered_from: aside.as_ref().map(|p| p.to_string_lossy().into_owned()),
    }
}

#[derive(Serialize)]
pub struct AnnotationsLoad {
    pub json: String,
    pub recovered_from: Option<String>,
}

#[tauri::command]
pub fn load_annotations(app: AppHandle) -> Result<AnnotationsLoad, String> {
    let path = data_dir(&app)?.join("annotations.json");
    let loaded = store::read_json::<serde_json::Value>(&path)
        .map_err(|e| format!("读取标注失败 ({}): {e}", path.display()))?;
    // Anything that is valid JSON is passed on; the frontend knows the shape.
    let json = if loaded.value.is_null() {
        "{}".to_string()
    } else {
        loaded.value.to_string()
    };
    Ok(AnnotationsLoad {
        json,
        recovered_from: recovered(&loaded.recovered_from).recovered_from,
    })
}

#[tauri::command]
pub fn save_annotations(app: AppHandle, json: String) -> Result<(), String> {
    // Validate before writing: text from the frontend never reaches the disk unchecked.
    let value = store::parse_json(&json).map_err(|e| format!("标注不是合法的 JSON，未保存: {e}"))?;
    let path = data_dir(&app)?.join("annotations.json");
    store::write_json(&path, &value).map_err(|e| format!("写入标注失败 ({}): {e}", path.display()))
}

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct Settings {
    #[serde(default)]
    pub root: String,
    #[serde(default = "default_cache")]
    pub cache_mb: u32,
    #[serde(default = "default_zoom")]
    pub default_zoom: String,
    /// "light" | "dark" | "system" (empty = system)
    #[serde(default)]
    pub theme: String,
    /// "standard" | "high" | "ultra" - how early the finest level is used
    #[serde(default)]
    pub quality: String,
    /// show the bottom status bar
    #[serde(default = "default_true")]
    pub show_status: bool,
    /// show tile-cache hit rate and size in the status bar
    #[serde(default)]
    pub show_cache: bool,
}

fn default_cache() -> u32 {
    400
}
fn default_zoom() -> String {
    "fit".into()
}
fn default_true() -> bool {
    true
}

#[derive(Serialize)]
pub struct SettingsLoad {
    pub settings: Settings,
    pub recovered_from: Option<String>,
}

#[tauri::command]
pub fn load_settings(app: AppHandle) -> Result<SettingsLoad, String> {
    let path = data_dir(&app)?.join("settings.json");
    let loaded = store::read_json::<Settings>(&path)
        .map_err(|e| format!("读取设置失败 ({}): {e}", path.display()))?;
    Ok(SettingsLoad {
        settings: loaded.value,
        recovered_from: recovered(&loaded.recovered_from).recovered_from,
    })
}

#[tauri::command]
pub fn save_settings(app: AppHandle, settings: Settings) -> Result<(), String> {
    let path = data_dir(&app)?.join("settings.json");
    store::write_json(&path, &settings).map_err(|e| format!("写入设置失败 ({}): {e}", path.display()))
}

#[derive(Serialize)]
pub struct ViewsLoad {
    pub json: String,
    pub recovered_from: Option<String>,
}

#[tauri::command]
pub fn load_views(app: AppHandle) -> Result<ViewsLoad, String> {
    let path = data_dir(&app)?.join("views.json");
    let loaded = store::read_json::<serde_json::Value>(&path)
        .map_err(|e| format!("读取视图记录失败 ({}): {e}", path.display()))?;
    let json = if loaded.value.is_null() {
        "{}".to_string()
    } else {
        loaded.value.to_string()
    };
    Ok(ViewsLoad {
        json,
        recovered_from: recovered(&loaded.recovered_from).recovered_from,
    })
}

#[tauri::command]
pub fn save_views(app: AppHandle, json: String) -> Result<(), String> {
    let value = store::parse_json(&json).map_err(|e| format!("视图记录不是合法的 JSON，未保存: {e}"))?;
    let path = data_dir(&app)?.join("views.json");
    // A cache: compact, and no need to keep a backup of the previous version.
    store::write_atomic(&path, value.to_string().as_bytes(), false)
        .map_err(|e| format!("写入视图记录失败 ({}): {e}", path.display()))
}

/* --------------------------------------------------------------- seams */

/// Stored stitch-correction configuration.
///
/// `mode` is the global switch: "off" renders the nominal grid (default),
/// "auto" applies the per-slide tables below.  The tables are sparse - only
/// the rows/columns the scanner actually duplicated appear in them - so the
/// UI can list them and the user can edit or drop individual entries.
#[derive(Serialize, Deserialize, Default, Clone)]
pub struct SeamConfig {
    #[serde(default)]
    pub mode: String,
    /// slide id -> one table keyed in layer-0 tiles
    #[serde(default)]
    pub tables: HashMap<String, seam::SeamTable>,
    /// Config layout version.  < 2 means it predates automatic, structure-
    /// driven seam correction, so its "off" was the old default, not a choice.
    #[serde(default)]
    pub cfg_v: u32,
}

#[derive(Serialize)]
pub struct SeamLoad {
    pub config: SeamConfig,
    pub recovered_from: Option<String>,
}

fn seam_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("seams.json"))
}

#[tauri::command]
pub fn seam_config(app: AppHandle) -> Result<SeamLoad, String> {
    let path = seam_path(&app)?;
    let loaded = store::read_json::<SeamConfig>(&path)
        .map_err(|e| format!("读取接缝配置失败 ({}): {e}", path.display()))?;
    Ok(SeamLoad {
        config: loaded.value,
        recovered_from: recovered(&loaded.recovered_from).recovered_from,
    })
}

#[tauri::command]
pub fn seam_save_config(app: AppHandle, config: SeamConfig) -> Result<(), String> {
    let path = seam_path(&app)?;
    store::write_json(&path, &config).map_err(|e| format!("写入接缝配置失败 ({}): {e}", path.display()))
}

/// Measure one level of one slide. Blocks for a few seconds.
#[tauri::command]
pub async fn seam_detect(state: State<'_, Arc<AppState>>, id: String, level: usize) -> Result<seam::SeamTable, String> {
    let app = state.inner().clone();
    blocking(move || {
        let slide = app.get(&id)?;
        guarded("分析接缝", move || seam::detect(&slide, level))
    })
    .await
}

/// Measure one seam the user pointed at. `axis` is "row" or "col", `index` is
/// the tile row/column at `level` whose trailing edge is the seam.
#[tauri::command]
pub async fn seam_measure(
    state: State<'_, Arc<AppState>>,
    id: String,
    level: usize,
    axis: String,
    index: u32,
    fallback: u32,
) -> Result<seam::SeamProbe, String> {
    let app = state.inner().clone();
    blocking(move || {
        let slide = app.get(&id)?;
        guarded("测量接缝", move || seam::measure(&slide, level, &axis, index, fallback))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn split(name: &str) -> (String, String, String) {
        let (a, b, c) = split_name(name);
        (a, b, c)
    }

    #[test]
    fn folder_names_are_split_into_case_tooth_and_site() {
        assert_eq!(split("16 张三 G8 牙龈"), ("16".into(), "牙龈".into(), "G8".into()));
        assert_eq!(split("2 李四 G3 腭"), ("2".into(), "腭".into(), "G3".into()));
        assert_eq!(split("Case 01 G1 Palate"), ("01".into(), "Palate".into(), "G1".into()));
        assert_eq!(split("Case 10 G2 Gingiva"), ("10".into(), "Gingiva".into(), "G2".into()));
        assert_eq!(split("slide 7 palate g12"), ("7".into(), "palate".into(), "G12".into()));
    }

    #[test]
    fn names_without_the_expected_tokens_still_get_a_case_number() {
        // no digits: the first word is the case number, nothing else is guessed
        assert_eq!(split("control A5"), ("control".into(), String::new(), String::new()));
        assert_eq!(split("biopsy"), ("biopsy".into(), String::new(), String::new()));
        assert_eq!(split(""), (String::new(), String::new(), String::new()));
        // several numbers: the first pure-digit token wins
        assert_eq!(split("H&E 2024 11 5 sample"), ("2024".into(), String::new(), String::new()));
    }

    #[test]
    fn site_and_tooth_detection_do_not_over_reach() {
        // "Gingiva" contains a "g" but is not a tooth; a lone "G" is not either
        assert_eq!(split("3 G 腭"), ("3".into(), "腭".into(), String::new()));
        // no pure-digit token: the first word becomes the case number
        assert_eq!(split("GA12 sample"), ("GA12".into(), String::new(), String::new()));
    }

    #[test]
    fn older_settings_files_gain_the_new_fields_with_their_defaults() {
        let old: Settings = serde_json::from_str(r#"{"root":"D:/slides","cache_mb":400,"default_zoom":"fit","theme":"light","quality":"standard"}"#).expect("parse");
        assert_eq!(old.root, "D:/slides");
        assert!(old.show_status, "the status bar stays visible for existing users");
        assert!(!old.show_cache, "diagnostics stay hidden");

        let empty: Settings = serde_json::from_str("{}").expect("parse");
        assert_eq!((empty.cache_mb, empty.default_zoom.as_str()), (400, "fit"));
        assert_eq!(serde_json::to_string(&empty).expect("serialise"), r#"{"root":"","cache_mb":400,"default_zoom":"fit","theme":"","quality":"","show_status":true,"show_cache":false}"#);
    }

    #[test]
    fn a_seam_config_with_obsolete_fields_still_loads() {
        // a file written by an earlier version, carrying fields this one no longer has
        let cfg: SeamConfig = serde_json::from_str(
            r#"{"mode":"auto","cfg_v":2,"shade_mode":"off","shade":{},"tables":{"s1":{"rows0":{"7":132},"cols0":{},"tested":12,"hits":1,"u_row":132,"u_col":0,"level":0,"suspect_rows0":{"9":40},"dx_rows0":{"7":-2},"checked_rows":3}}}"#,
        )
        .expect("parse");
        assert_eq!(cfg.mode, "auto");
        let table = cfg.tables.get("s1").expect("table");
        assert_eq!(table.rows0.get(&7), Some(&132));
        assert!(!table.cleared);
        assert_eq!(table.v, 0, "old tables are re-measured by the frontend");
        // every field is optional, so a partially written table is not fatal
        let partial: SeamConfig = serde_json::from_str(r#"{"tables":{"s":{"rows0":{"3":9}}}}"#).expect("parse");
        assert_eq!(partial.tables["s"].rows0.get(&3), Some(&9));
    }

    #[test]
    fn a_panic_inside_a_command_becomes_an_error() {
        // The default hook would print this deliberate panic to stderr.
        struct Quiet;
        impl Quiet {
            fn arm() -> Quiet {
                std::panic::set_hook(Box::new(|_| {}));
                Quiet
            }
        }
        impl Drop for Quiet {
            fn drop(&mut self) {
                let _ = std::panic::take_hook();
            }
        }
        let _quiet = Quiet::arm();

        let outcome: Result<u8, String> = guarded("测试", || {
            panic!("boom");
            #[allow(unreachable_code)]
            Ok(0)
        });
        let message = outcome.unwrap_err();
        assert!(message.contains("测试时发生内部错误"), "{message}");
        assert!(message.contains("boom"), "{message}");
        assert!(guarded::<u8, _>("测试", || Ok(7)).unwrap() == 7);
    }

    #[test]
    fn slides_sort_by_leading_number_and_nameless_numbers_go_last() {
        let dir = std::env::temp_dir();
        let key = |n: &str| sort_key(&dir.join(n));
        assert_eq!(key("1 a"), 1);
        assert_eq!(key("10 b"), 10);
        assert_eq!(key("Case 03 c"), u32::MAX, "the first word is not a number");
        assert_eq!(key("misc"), u32::MAX);
    }
}
