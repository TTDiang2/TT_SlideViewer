//! IPC commands exposed to the frontend.

use std::cmp::Ordering;
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State, ipc::Response};

use crate::slide::Slide;
use crate::store;

/* --------------------------------------------------------------- state */

/// Maximum number of slides kept open at once; older entries are closed so
/// Windows directory handles are released.
pub const MAX_OPEN_SLIDES: usize = 10;

/// Slide extensions understood by OpenSlide that the library accepts.
pub const SUPPORTED_EXTENSIONS: &[&str] = &[
    "mrxs", "svs", "ndpi", "scn", "bif", "vms", "vmu", "tif", "tiff", "svslide",
];

pub fn is_supported_slide(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| SUPPORTED_EXTENSIONS.iter().any(|s| s.eq_ignore_ascii_case(e)))
        .unwrap_or(false)
}

#[derive(Default)]
pub struct Store {
    slides: HashMap<String, Arc<Slide>>,
    order: VecDeque<String>,
}

impl Store {
    fn touch(&mut self, id: &str) {
        if let Some(pos) = self.order.iter().position(|x| x == id) {
            self.order.remove(pos);
        }
        self.order.push_back(id.to_string());
    }

    fn insert(&mut self, slide: Arc<Slide>) -> Arc<Slide> {
        let id = slide.id.clone();
        if let Some(existing) = self.slides.get(&id).cloned() {
            self.touch(&id);
            return existing;
        }
        self.slides.insert(id.clone(), slide.clone());
        self.touch(&id);
        self.evict();
        slide
    }

    fn evict(&mut self) {
        while self.slides.len() > MAX_OPEN_SLIDES {
            let Some(old) = self.order.pop_front() else {
                break;
            };
            self.slides.remove(&old);
        }
    }

    fn retain_root(&mut self, root: &Path) {
        let root_norm = crate::slide::normalize_path_id(root);
        let root_path = Path::new(&root_norm);
        let remove: Vec<String> = self
            .slides
            .iter()
            .filter(|(_, s)| !Path::new(&s.id).starts_with(root_path))
            .map(|(k, _)| k.clone())
            .collect();
        for id in remove {
            self.slides.remove(&id);
            self.order.retain(|x| x != &id);
        }
    }
}

/// Parsed slides, shared by every command.
pub struct AppState {
    pub store: Mutex<Store>,
}

impl AppState {
    fn lock(&self) -> MutexGuard<'_, Store> {
        // A poisoned lock only means a thread panicked while holding it. The
        // map itself is still consistent, so the app must not become unusable.
        self.store.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The opened slide with this id, opening it now if it is not cached.
    /// The lock is never held while OpenSlide parses a new slide.
    fn get(&self, id: &str) -> Result<Arc<Slide>, String> {
        let norm_id = crate::slide::strip_extended_prefix(id);
        {
            let mut st = self.lock();
            if let Some(s) = st.slides.get(&norm_id).cloned() {
                st.touch(&norm_id);
                return Ok(s);
            }
        }
        if !is_supported_slide(Path::new(&norm_id)) {
            return Err(format!("不支持的切片格式: {norm_id}"));
        }
        let slide = Arc::new(Slide::open(Path::new(&norm_id))?);
        let mut st = self.lock();
        Ok(st.insert(slide))
    }

    /// Open up to `MAX_OPEN_SLIDES` uncached slides ahead of time.
    fn warm(&self, ids: &[String]) {
        let mut warmed = 0usize;
        for id in ids {
            if warmed >= MAX_OPEN_SLIDES {
                break;
            }
            if self.lock().slides.contains_key(id) {
                continue;
            }
            if !is_supported_slide(Path::new(id)) {
                continue;
            }
            if let Ok(slide) = Slide::open(Path::new(id)) {
                self.lock().insert(Arc::new(slide));
                warmed += 1;
            }
        }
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

/// Split a slide name into (case number, site, tooth).
///
/// The case number is the first pure-digit token; when there is none it is
/// left empty rather than guessing a filename fragment.
fn split_name(name: &str) -> (String, String, String) {
    let parts: Vec<&str> = name.split_whitespace().collect();
    let case_no = parts
        .iter()
        .find(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
        .map(|s| s.to_string())
        .unwrap_or_default();
    let mut site = String::new();
    let mut tooth = String::new();
    for p in parts.iter().rev() {
        let lower = p.to_lowercase();
        if p.contains('腭')
            || p.contains('龈')
            || lower.contains("palate")
            || lower.contains("gingiva")
        {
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

#[derive(Debug, Clone, PartialEq, Eq)]
enum NatPart {
    Num(String),
    Text(String),
}

impl NatPart {
    fn num(raw: &str) -> NatPart {
        let trimmed = raw.trim_start_matches('0');
        NatPart::Num(if trimmed.is_empty() {
            "0".to_string()
        } else {
            trimmed.to_string()
        })
    }
}

impl Ord for NatPart {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self, other) {
            (NatPart::Num(a), NatPart::Num(b)) => a.len().cmp(&b.len()).then_with(|| a.cmp(b)),
            (NatPart::Text(a), NatPart::Text(b)) => a.cmp(b),
            (NatPart::Num(_), NatPart::Text(_)) => Ordering::Less,
            (NatPart::Text(_), NatPart::Num(_)) => Ordering::Greater,
        }
    }
}

impl PartialOrd for NatPart {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// Split a filename into alternating text and numeric chunks so `2 foo`
/// sorts before `10 foo`, `Case_2` before `Case_10`, and `S24-001` before
/// `S24-002`.
fn natural_sort_key(name: &str) -> Vec<NatPart> {
    let mut parts = Vec::new();
    let chars: Vec<char> = name.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i].is_ascii_digit() {
            let start = i;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            let raw: String = chars[start..i].iter().collect();
            parts.push(NatPart::num(&raw));
        } else {
            let start = i;
            while i < chars.len() && !chars[i].is_ascii_digit() {
                i += 1;
            }
            let raw: String = chars[start..i].iter().collect();
            parts.push(NatPart::Text(raw.to_lowercase()));
        }
    }
    parts
}

#[derive(Serialize)]
pub struct SlideMeta {
    pub id: String,
    pub key: String,
    pub name: String,
    pub case_no: String,
    pub site: String,
    pub tooth: String,
    pub vendor: String,
    pub objective_power: f64,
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
    pub downsample: f64,
}

#[derive(Serialize)]
pub struct SlideInfo {
    pub id: String,
    pub name: String,
    pub case_no: String,
    pub site: String,
    pub tooth: String,
    pub key: String,
    pub vendor: String,
    /// layer-0 micrometres per pixel; 0 when the scan does not say
    pub mpp: f64,
    pub mpp_y: f64,
    pub objective_power: f64,
    /// layer-0 canvas
    pub width: u64,
    pub height: u64,
    /// tissue bounding box in layer-0 pixels
    pub bbox: [u64; 4],
    pub levels: Vec<LevelInfo>,
    pub size_mb: u64,
    pub tile_w: u32,
    pub tile_h: u32,
    pub grid_w: u32,
    pub grid_h: u32,
    pub associated_images: Vec<String>,
    pub properties: HashMap<String, String>,
}

fn meta_of(s: &Slide) -> SlideMeta {
    let (case_no, site, tooth) = split_name(&s.name);
    SlideMeta {
        id: s.id.clone(),
        key: s.key.clone(),
        name: s.name.clone(),
        case_no,
        site,
        tooth,
        vendor: s.vendor.clone(),
        objective_power: s.objective_power,
        levels: s.levels.len(),
        tiles: s.tile_count(),
        mpp: s.mpp_x,
        width: s.bbox0[2],
        height: s.bbox0[3],
        size_mb: s.size_bytes / (1024 * 1024),
    }
}

fn info_of(s: &Slide) -> SlideInfo {
    let (case_no, site, tooth) = split_name(&s.name);
    let levels = s
        .levels
        .iter()
        .map(|l| LevelInfo {
            level: l.level,
            tiles: l.cols as usize * l.rows as usize,
            width: l.width,
            height: l.height,
            mpp: if s.mpp_x > 0.0 {
                s.mpp_x * l.downsample
            } else {
                0.0
            },
            downsample: l.downsample,
        })
        .collect();
    let (grid_w, grid_h) = s
        .levels
        .first()
        .map(|l| (l.cols, l.rows))
        .unwrap_or((0, 0));
    SlideInfo {
        id: s.id.clone(),
        name: s.name.clone(),
        case_no,
        site,
        tooth,
        key: s.key.clone(),
        vendor: s.vendor.clone(),
        mpp: s.mpp_x,
        mpp_y: s.mpp_y,
        objective_power: s.objective_power,
        width: s.w0,
        height: s.h0,
        bbox: s.bbox0,
        levels,
        size_mb: s.size_bytes / (1024 * 1024),
        tile_w: crate::slide::TILE_SIZE,
        tile_h: crate::slide::TILE_SIZE,
        grid_w,
        grid_h,
        associated_images: s.associated_images.clone(),
        properties: s.properties.clone(),
    }
}

/* --------------------------------------------------------------- slides */

/// A folder or file under the data root that looks like a slide but could
/// not be opened.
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

fn list_slides_blocking(app: &AppState, root: &Path) -> Result<ListSlidesResult, String> {
    if !root.is_dir() {
        return Err(format!("目录不存在: {}", root.display()));
    }
    let canonical = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    app.lock().retain_root(&canonical);

    let mut files: Vec<PathBuf> = Vec::new();
    let mut skipped: Vec<SkippedSlide> = Vec::new();
    for ent in fs::read_dir(&canonical)
        .map_err(|e| format!("读取目录失败: {e}"))?
        .flatten()
    {
        let p = ent.path();
        let name = ent.file_name().to_string_lossy().into_owned();
        if p.is_file() {
            if is_supported_slide(&p) {
                files.push(p);
            }
        } else if p.is_dir() {
            if !p.join("Index.dat").exists() && !p.join("Slidedat.ini").exists() {
                continue;
            }
            // When `<name>.mrxs` sits next to `<name>/`, the folder is that
            // slide's data directory, not a broken standalone slide.
            let matching_mrxs = canonical.join(format!("{name}.mrxs"));
            if matching_mrxs.is_file() {
                continue;
            }
            if canonical
                .join(format!("{name}.MRXS"))
                .is_file()
            {
                continue;
            }
            skipped.push(SkippedSlide {
                name,
                reason: "缺少同名的 .mrxs 入口文件（MIRAX 需要 .mrxs 文件与同名文件夹配对）".into(),
            });
        }
    }
    files.sort_by(|a, b| {
        let ka = natural_sort_key(&a.file_name().unwrap_or_default().to_string_lossy());
        let kb = natural_sort_key(&b.file_name().unwrap_or_default().to_string_lossy());
        ka.cmp(&kb).then_with(|| a.cmp(b))
    });

    let mut slides = Vec::new();
    for file in files {
        let name = file
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let id = crate::slide::strip_extended_prefix(&file.to_string_lossy());
        match app.get(&id) {
            Ok(s) => slides.push(meta_of(&s)),
            Err(e) => skipped.push(SkippedSlide { name, reason: e }),
        }
    }
    skipped.sort_by(|a, b| {
        natural_sort_key(&a.name)
            .cmp(&natural_sort_key(&b.name))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(ListSlidesResult { slides, skipped })
}

#[tauri::command]
pub async fn list_slides(
    state: State<'_, Arc<AppState>>,
    root: String,
) -> Result<ListSlidesResult, String> {
    let app = state.inner().clone();
    blocking(move || list_slides_blocking(&app, Path::new(&root))).await
}

/// Open one slide file chosen by the user and report its metadata.
#[tauri::command]
pub async fn open_slide_file(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<SlideMeta, String> {
    let app = state.inner().clone();
    blocking(move || {
        let p = Path::new(&path);
        if !p.is_file() {
            return Err(format!("文件不存在: {path}"));
        }
        if !is_supported_slide(p) {
            return Err(format!("不支持的切片格式: {path}"));
        }
        let s = app.get(&path)?;
        Ok(meta_of(&s))
    })
    .await
}

/// Warm the slide cache in the background so opening a slide is instant.
#[tauri::command]
pub async fn warm_slides(
    state: State<'_, Arc<AppState>>,
    ids: Vec<String>,
) -> Result<(), String> {
    let app = state.inner().clone();
    blocking(move || {
        app.warm(&ids);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn slide_info(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<SlideInfo, String> {
    let app = state.inner().clone();
    blocking(move || {
        let s = app.get(&id)?;
        Ok(info_of(&s))
    })
    .await
}

/// Tiles a batch returns at most; the frontend sweeps larger regions in strips.
const MAX_TILES_PER_BATCH: u32 = 256;
/// Hard cap on the encoded IPC tile frame (~12 MB).
const MAX_BYTES_PER_BATCH: usize = 12 * 1024 * 1024;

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
    let app = state.inner().clone();
    blocking(move || {
        let slide = app.get(&id)?;
        let mut frame: Vec<u8> = Vec::with_capacity(4096);
        frame.extend_from_slice(&0u32.to_le_bytes());
        let mut count = 0u32;
        if let Some(lv) = slide.levels.get(level as usize) {
            if lv.cols > 0 && lv.rows > 0 {
                let (mut a, mut b) = (x0, y0);
                let (mut c, mut d) = (x1, y1);
                if a > c {
                    std::mem::swap(&mut a, &mut c);
                }
                if b > d {
                    std::mem::swap(&mut b, &mut d);
                }
                a = a.min(lv.cols - 1);
                c = c.min(lv.cols - 1);
                b = b.min(lv.rows - 1);
                d = d.min(lv.rows - 1);
                'outer: for y in b..=d {
                    for x in a..=c {
                        if count >= MAX_TILES_PER_BATCH {
                            break 'outer;
                        }
                        let jpeg = guarded("读取切片", || {
                            Ok(slide.read_tile_jpeg(level as usize, x, y))
                        })
                        .ok()
                        .flatten();
                        let Some(bytes) = jpeg else { continue };
                        if frame.len() + 12 + bytes.len() > MAX_BYTES_PER_BATCH {
                            break 'outer;
                        }
                        frame.extend_from_slice(&x.to_le_bytes());
                        frame.extend_from_slice(&y.to_le_bytes());
                        frame.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
                        frame.extend_from_slice(&bytes);
                        count += 1;
                    }
                }
            }
        }
        frame[0..4].copy_from_slice(&count.to_le_bytes());
        Ok(Response::new(frame))
    })
    .await
}

/// Returns `[u32 width][u32 height][RGBA pixels]`.
#[tauri::command]
pub async fn read_region(
    state: State<'_, Arc<AppState>>,
    id: String,
    level: u8,
    x0: i64,
    y0: i64,
    width: u32,
    height: u32,
) -> Result<Response, String> {
    let app = state.inner().clone();
    blocking(move || {
        let slide = app.get(&id)?;
        let (w, h, px) = guarded("读取区域", || {
            slide.read_region_rgba(level as usize, x0, y0, width, height)
        })?;
        let mut out = Vec::with_capacity(px.len() + 8);
        out.extend_from_slice(&w.to_le_bytes());
        out.extend_from_slice(&h.to_le_bytes());
        out.extend_from_slice(&px);
        Ok(Response::new(out))
    })
    .await
}

/// Automatic cell/nuclei detection inside a polygon ROI.
#[tauri::command]
pub async fn detect_cells(
    state: State<'_, Arc<AppState>>,
    id: String,
    params: crate::cell_detect::CellDetectParams,
) -> Result<crate::cell_detect::CellDetectResult, String> {
    let app = state.inner().clone();
    blocking(move || {
        let slide = app.get(&id)?;
        guarded("自动细胞计数", || {
            crate::cell_detect::detect_cells(&slide, &params)
        })
    })
    .await
}

/// Returns `[u32 width][u32 height][RGBA pixels]` for a thumbnail.
#[tauri::command]
pub async fn slide_thumb(
    state: State<'_, Arc<AppState>>,
    id: String,
    kind: String,
) -> Result<Response, String> {
    let app = state.inner().clone();
    blocking(move || {
        let slide = app.get(&id)?;
        let thumb = guarded("生成缩略图", || Ok(slide.thumbnail(&kind)))?;
        Ok(match thumb {
            Some((w, h, px)) => {
                let mut out = Vec::with_capacity(px.len() + 8);
                out.extend_from_slice(&w.to_le_bytes());
                out.extend_from_slice(&h.to_le_bytes());
                out.extend_from_slice(&px);
                Response::new(out)
            }
            None => Response::new(Vec::new()),
        })
    })
    .await
}

/// Returns `[u32 width][u32 height][RGBA pixels]` for an associated image
/// (`label`, `macro`, `thumbnail`), downscaled to at most 1600px.
#[tauri::command]
pub async fn slide_associated_image(
    state: State<'_, Arc<AppState>>,
    id: String,
    name: String,
) -> Result<Response, String> {
    let app = state.inner().clone();
    blocking(move || {
        let slide = app.get(&id)?;
        let img = guarded("读取附加图像", || Ok(slide.associated_image(&name, 1600)))?;
        Ok(match img {
            Some((w, h, px)) => {
                let mut out = Vec::with_capacity(px.len() + 8);
                out.extend_from_slice(&w.to_le_bytes());
                out.extend_from_slice(&h.to_le_bytes());
                out.extend_from_slice(&px);
                Response::new(out)
            }
            None => Response::new(Vec::new()),
        })
    })
    .await
}

fn has_supported_slide(dir: &Path) -> bool {
    fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .any(|e| e.path().is_file() && is_supported_slide(&e.path()))
        })
        .unwrap_or(false)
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
        candidates.push(cwd.join("data"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("DATA"));
            candidates.push(parent.join("data"));
        }
    }
    for c in candidates {
        if c.is_dir() && has_supported_slide(&c) {
            return Some(c.to_string_lossy().to_string());
        }
    }
    None
}

/* --------------------------------------------------------------- exports */

fn validate_export_path(path: &Path, allowed: &[&str], kind: &str) -> Result<(), String> {
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(format!("{kind}路径不能包含 .."));
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !allowed.contains(&ext.as_str()) {
        let shown = if ext.is_empty() {
            "(无扩展名)".to_string()
        } else {
            ext
        };
        return Err(format!("不支持的{kind}格式: {shown}"));
    }
    Ok(())
}

#[tauri::command]
pub async fn save_export(path: String, bytes_b64: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    validate_export_path(&p, &["png", "jpg", "jpeg"], "图像")?;
    blocking(move || {
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(bytes_b64.trim())
            .map_err(|e| format!("图像解码失败: {e}"))?;
        if let Some(parent) = p.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
            }
        }
        // No backup copy: this is a file the user chose to write, not a store.
        store::write_atomic(&p, &bytes, false).map_err(|e| format!("写入失败: {e}"))?;
        Ok(p.to_string_lossy().to_string())
    })
    .await
}

#[tauri::command]
pub async fn save_text_export(path: String, content: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    validate_export_path(&p, &["csv", "geojson", "json"], "文本导出")?;
    blocking(move || {
        if let Some(parent) = p.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
            }
        }
        store::write_atomic(&p, content.as_bytes(), false).map_err(|e| format!("写入失败: {e}"))?;
        Ok(p.to_string_lossy().to_string())
    })
    .await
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
pub async fn save_annotations(app: AppHandle, json: String) -> Result<(), String> {
    blocking(move || {
        // Validate before writing: text from the frontend never reaches the disk unchecked.
        let value =
            store::parse_json(&json).map_err(|e| format!("标注不是合法的 JSON，未保存: {e}"))?;
        let path = data_dir(&app)?.join("annotations.json");
        store::write_json(&path, &value)
            .map_err(|e| format!("写入标注失败 ({}): {e}", path.display()))
    })
    .await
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
    /// UI language: "zh" | "en" | "system" (empty = system)
    #[serde(default)]
    pub lang: String,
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
pub async fn save_settings(app: AppHandle, settings: Settings) -> Result<(), String> {
    blocking(move || {
        let path = data_dir(&app)?.join("settings.json");
        store::write_json(&path, &settings)
            .map_err(|e| format!("写入设置失败 ({}): {e}", path.display()))
    })
    .await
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
pub async fn save_views(app: AppHandle, json: String) -> Result<(), String> {
    blocking(move || {
        let value =
            store::parse_json(&json).map_err(|e| format!("视图记录不是合法的 JSON，未保存: {e}"))?;
        let path = data_dir(&app)?.join("views.json");
        // A cache: compact, and no need to keep a backup of the previous version.
        store::write_atomic(&path, value.to_string().as_bytes(), false)
            .map_err(|e| format!("写入视图记录失败 ({}): {e}", path.display()))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn split(name: &str) -> (String, String, String) {
        split_name(name)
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
    fn names_without_digits_do_not_fabricate_a_case_number() {
        assert_eq!(split("control A5"), (String::new(), String::new(), String::new()));
        assert_eq!(split("biopsy"), (String::new(), String::new(), String::new()));
        assert_eq!(split(""), (String::new(), String::new(), String::new()));
        // several numbers: the first pure-digit token wins
        assert_eq!(split("H&E 2024 11 5 sample"), ("2024".into(), String::new(), String::new()));
        // "S24-001" has no pure-digit token
        assert_eq!(split("S24-001"), (String::new(), String::new(), String::new()));
    }

    #[test]
    fn site_and_tooth_detection_do_not_over_reach() {
        // "Gingiva" contains a "g" but is not a tooth; a lone "G" is not either
        assert_eq!(split("3 G 腭"), ("3".into(), "腭".into(), String::new()));
        assert_eq!(split("GA12 sample"), (String::new(), String::new(), String::new()));
    }

    #[test]
    fn natural_sort_orders_numbers_numerically() {
        let mut names = vec![
            "10 foo",
            "2 foo",
            "Case_10",
            "Case_2",
            "S24-002",
            "S24-001",
            "Case_1",
        ];
        names.sort_by_key(|n| natural_sort_key(n));
        assert_eq!(
            names,
            vec![
                "2 foo",
                "10 foo",
                "Case_1",
                "Case_2",
                "Case_10",
                "S24-001",
                "S24-002"
            ]
        );
        assert!(natural_sort_key("2 foo") < natural_sort_key("10 foo"));
        assert!(natural_sort_key("Case_2") < natural_sort_key("Case_10"));
        assert!(natural_sort_key("S24-001") < natural_sort_key("S24-002"));
    }

    #[test]
    fn older_settings_files_gain_the_new_fields_with_their_defaults() {
        let old: Settings = serde_json::from_str(r#"{"root":"D:/slides","cache_mb":400,"default_zoom":"fit","theme":"light","quality":"standard"}"#).expect("parse");
        assert_eq!(old.root, "D:/slides");
        assert!(old.show_status, "the status bar stays visible for existing users");
        assert!(!old.show_cache, "diagnostics stay hidden");
        assert_eq!(old.lang, "", "older settings default to system language");

        let empty: Settings = serde_json::from_str("{}").expect("parse");
        assert_eq!((empty.cache_mb, empty.default_zoom.as_str()), (400, "fit"));
        assert_eq!(serde_json::to_string(&empty).expect("serialise"), r#"{"root":"","cache_mb":400,"default_zoom":"fit","theme":"","quality":"","show_status":true,"show_cache":false,"lang":""}"#);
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
    fn export_paths_reject_traversal_and_unknown_extensions() {
        assert!(validate_export_path(Path::new(r"C:\out\a.png"), &["png"], "图像").is_ok());
        assert!(validate_export_path(Path::new(r"C:\out\A.JPEG"), &["png", "jpg", "jpeg"], "图像").is_ok());
        assert!(validate_export_path(Path::new(r"C:\out\a.exe"), &["png"], "图像").is_err());
        assert!(validate_export_path(Path::new(r"C:\out\a.csv"), &["csv", "json"], "文本").is_ok());
        assert!(validate_export_path(Path::new(r"C:\out\a.txt"), &["csv", "json"], "文本").is_err());
        assert!(validate_export_path(Path::new(r"C:\out\..\a.png"), &["png"], "图像").is_err());
        assert!(validate_export_path(Path::new("../a.png"), &["png"], "图像").is_err());
    }

    #[test]
    fn lru_cache_evicts_oldest_and_caps_open_slides() {
        let Ok(env_dir) = std::env::var("TT_SLIDE_TEST_DIR") else {
            return;
        };
        let data = Path::new(&env_dir);
        let Ok(rd) = fs::read_dir(data) else { return };
        let mut files: Vec<PathBuf> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_file() && is_supported_slide(p))
            .collect();
        files.sort();
        if files.len() <= MAX_OPEN_SLIDES {
            return;
        }
        let mut store = Store::default();
        let mut ids = Vec::new();
        for p in files.iter().take(MAX_OPEN_SLIDES + 3) {
            let slide = Arc::new(Slide::open(p).expect("open slide"));
            let id = slide.id.clone();
            ids.push(id);
            store.insert(slide);
            assert!(store.slides.len() <= MAX_OPEN_SLIDES);
        }
        assert_eq!(store.slides.len(), MAX_OPEN_SLIDES);
        // The first three opened were evicted.
        for id in &ids[..3] {
            assert!(!store.slides.contains_key(id), "oldest slide should be evicted");
        }
        // The newest is present, and touching a cached slide protects it.
        let newest = ids.last().unwrap().clone();
        assert!(store.slides.contains_key(&newest));
        let survivor = ids[ids.len() - MAX_OPEN_SLIDES].clone();
        assert!(store.slides.contains_key(&survivor));
        store.touch(&survivor);
        // Inserting one more evicts the least recently used, not `survivor`.
        let extra = files
            .iter()
            .skip(MAX_OPEN_SLIDES + 3)
            .find_map(|p| Slide::open(p).ok())
            .or_else(|| Slide::open(&files[0]).ok());
        if let Some(s) = extra {
            store.insert(Arc::new(s));
            assert!(store.slides.len() <= MAX_OPEN_SLIDES);
            assert!(store.slides.contains_key(&survivor), "touched slide survives");
        }
        // Changing root evicts slides not under the new root.
        let empty_root = std::env::temp_dir();
        store.retain_root(&empty_root);
        assert!(store
            .slides
            .values()
            .all(|s| s.path.starts_with(&empty_root)));
    }
}
