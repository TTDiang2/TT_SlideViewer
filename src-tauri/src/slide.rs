//! A single slide opened through OpenSlide, plus tile and thumbnail access.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use image::imageops::FilterType;

use crate::openslide::{self, OpenSlideHandle};

pub const TILE_SIZE: u32 = 256;

/// Serialises heavy thumbnail generation across all slides, so opening a
/// library of slides does not spike memory and I/O all at once.
static THUMB_GATE: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone)]
pub struct SlideLevel {
    pub level: u8,
    pub width: u64,
    pub height: u64,
    pub downsample: f64,
    pub cols: u32,
    pub rows: u32,
}

pub struct Slide {
    pub id: String,
    pub key: String,
    pub name: String,
    pub path: PathBuf,
    pub vendor: String,
    pub mpp_x: f64,
    pub mpp_y: f64,
    pub objective_power: f64,
    pub bg_color: [u8; 3],
    pub w0: u64,
    pub h0: u64,
    pub bbox0: [u64; 4],
    pub levels: Vec<SlideLevel>,
    pub associated_images: Vec<String>,
    pub properties: HashMap<String, String>,
    pub size_bytes: u64,
    handle: OpenSlideHandle,
    thumb_cache: Mutex<HashMap<String, (u32, u32, Vec<u8>)>>,
}

pub fn strip_extended_prefix(s: &str) -> String {
    #[cfg(windows)]
    {
        if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{rest}");
        }
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            return rest.to_string();
        }
    }
    s.to_string()
}

pub fn normalize_path_id(path: &Path) -> String {
    let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    strip_extended_prefix(&resolved.to_string_lossy())
}

fn dir_size(dir: &Path) -> u64 {
    let mut total = 0u64;
    let Ok(rd) = fs::read_dir(dir) else { return 0 };
    for ent in rd.flatten() {
        let p = ent.path();
        match ent.metadata() {
            Ok(m) if m.is_dir() => total = total.saturating_add(dir_size(&p)),
            Ok(m) => total = total.saturating_add(m.len()),
            Err(_) => {}
        }
    }
    total
}

fn compute_size_bytes(path: &Path) -> u64 {
    let own = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let is_mrxs = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("mrxs"))
        .unwrap_or(false);
    if is_mrxs {
        let mut total = own;
        if let (Some(parent), Some(stem)) = (path.parent(), path.file_stem()) {
            let dir = parent.join(stem);
            if dir.is_dir() {
                total = total.saturating_add(dir_size(&dir));
            }
        }
        total
    } else {
        own
    }
}

fn prop<'a>(props: &'a HashMap<String, String>, name: &str) -> Option<&'a str> {
    if let Some(v) = props.get(name) {
        return Some(v.as_str());
    }
    props
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

fn parse_hex_color(s: &str) -> Option<[u8; 3]> {
    let t = s.trim().trim_start_matches('#');
    if t.len() != 6 || !t.is_ascii() {
        return None;
    }
    let r = u8::from_str_radix(&t[0..2], 16).ok()?;
    let g = u8::from_str_radix(&t[2..4], 16).ok()?;
    let b = u8::from_str_radix(&t[4..6], 16).ok()?;
    Some([r, g, b])
}

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

fn fallback_key(name: &str, size: u64, w0: u64, h0: u64) -> String {
    let mut h = fnv1a64(name.as_bytes());
    for part in [size, w0, h0] {
        h ^= fnv1a64(&part.to_le_bytes());
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{h:016x}")
}

fn parse_positive_f64(props: &HashMap<String, String>, key: &str) -> f64 {
    prop(props, key)
        .and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v >= 0.0)
        .unwrap_or(0.0)
}

fn parse_bbox(props: &HashMap<String, String>, w0: u64, h0: u64) -> [u64; 4] {
    let parse = |key: &str| -> Option<u64> {
        prop(props, key).and_then(|v| v.trim().parse::<u64>().ok())
    };
    let Some(bw) = parse("openslide.bounds-width") else {
        return [0, 0, w0, h0];
    };
    let Some(bh) = parse("openslide.bounds-height") else {
        return [0, 0, w0, h0];
    };
    if bw == 0 || bh == 0 {
        return [0, 0, w0, h0];
    }
    let bx = parse("openslide.bounds-x").unwrap_or(0).min(w0);
    let by = parse("openslide.bounds-y").unwrap_or(0).min(h0);
    let bw = bw.min(w0.saturating_sub(bx)).max(1);
    let bh = bh.min(h0.saturating_sub(by)).max(1);
    [bx, by, bw, bh]
}

impl Slide {
    pub fn open(path: &Path) -> Result<Slide, String> {
        let canonical = fs::canonicalize(path)
            .map_err(|e| format!("无法访问切片 {}: {e}", path.display()))?;
        if !canonical.is_file() {
            return Err(format!("不是有效的切片文件: {}", path.display()));
        }
        let id = strip_extended_prefix(&canonical.to_string_lossy());
        let vendor = openslide::library()
            .map(|lib| lib.detect_vendor(&canonical))
            .unwrap_or_default();
        let handle = OpenSlideHandle::open(&canonical)?;
        let count = handle.level_count();
        if count <= 0 {
            return Err(format!("OpenSlide 没有读取到任何层级: {}", path.display()));
        }
        let mut levels = Vec::with_capacity(count as usize);
        for i in 0..count {
            let Some((w, h)) = handle.level_dimensions(i) else {
                continue;
            };
            let downsample = handle.level_downsample(i);
            let cols = w.div_ceil(TILE_SIZE as u64);
            let rows = h.div_ceil(TILE_SIZE as u64);
            levels.push(SlideLevel {
                level: u8::try_from(i).map_err(|_| "层级数量超出范围".to_string())?,
                width: w,
                height: h,
                downsample,
                cols: u32::try_from(cols).unwrap_or(u32::MAX),
                rows: u32::try_from(rows).unwrap_or(u32::MAX),
            });
        }
        let Some(first) = levels.first() else {
            return Err(format!("OpenSlide 没有有效的层级尺寸: {}", path.display()));
        };
        let (w0, h0) = (first.width, first.height);
        let properties = handle.properties();
        let associated_images = handle.associated_image_names();
        let name = canonical
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| id.clone());
        let size_bytes = compute_size_bytes(&canonical);
        let key = prop(&properties, "openslide.quickhash-1")
            .filter(|s| !s.trim().is_empty())
            .or_else(|| prop(&properties, "mirax.GENERAL.SLIDE_ID").filter(|s| !s.trim().is_empty()))
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|| fallback_key(&name, size_bytes, w0, h0));

        let mpp_x = parse_positive_f64(&properties, "openslide.mpp-x");
        let mpp_y = parse_positive_f64(&properties, "openslide.mpp-y");
        let objective_power = parse_positive_f64(&properties, "openslide.objective-power");
        let bg_color = prop(&properties, "openslide.background-color")
            .and_then(parse_hex_color)
            .unwrap_or([255, 255, 255]);
        let bbox0 = parse_bbox(&properties, w0, h0);

        Ok(Slide {
            id,
            key,
            name,
            path: canonical,
            vendor,
            mpp_x,
            mpp_y,
            objective_power,
            bg_color,
            w0,
            h0,
            bbox0,
            levels,
            associated_images,
            properties,
            size_bytes,
            handle,
            thumb_cache: Mutex::new(HashMap::new()),
        })
    }

    pub fn level_count(&self) -> usize {
        self.levels.len()
    }

    pub fn tile_count(&self) -> usize {
        self.levels
            .iter()
            .map(|l| l.cols as usize * l.rows as usize)
            .sum()
    }

    /// Read one 256x256 tile and encode it as JPEG (quality 90).
    pub fn read_tile_jpeg(&self, level: usize, gx: u32, gy: u32) -> Option<Vec<u8>> {
        let lv = self.levels.get(level)?;
        if gx >= lv.cols || gy >= lv.rows {
            return None;
        }
        let lx = gx as u64 * TILE_SIZE as u64;
        let ly = gy as u64 * TILE_SIZE as u64;
        if lx >= lv.width || ly >= lv.height {
            return None;
        }
        let tw = (lv.width - lx).min(TILE_SIZE as u64) as u32;
        let th = (lv.height - ly).min(TILE_SIZE as u64) as u32;
        // OpenSlide's read_region takes x/y in LEVEL-0 coordinates.
        let x0 = (lx as f64 * lv.downsample).round() as i64;
        let y0 = (ly as f64 * lv.downsample).round() as i64;
        let raw = self
            .handle
            .read_region_raw(x0, y0, lv.level as i32, tw as i64, th as i64)
            .ok()?;
        let rgb = openslide::argb_premul_to_rgb(&raw, self.bg_color);
        let img = image::RgbImage::from_raw(tw, th, rgb)?;
        let mut buf = Vec::with_capacity(16 * 1024);
        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 90);
        enc.encode_image(&img).ok()?;
        Some(buf)
    }

    /// Read an arbitrary region as RGBA.  `x0`/`y0` are in level-0
    /// coordinates; `width`/`height` are in pixels of `level`.
    pub fn read_region_rgba(
        &self,
        level: usize,
        x0: i64,
        y0: i64,
        width: u32,
        height: u32,
    ) -> Result<(u32, u32, Vec<u8>), String> {
        if width == 0 || height == 0 {
            return Err("区域宽高不能为 0".to_string());
        }
        if (width as u64).saturating_mul(height as u64) > 25_000_000 {
            return Err(format!(
                "请求区域过大 ({width}x{height}，上限 25 百万像素)"
            ));
        }
        if level >= self.levels.len() {
            return Err(format!(
                "层级 {level} 不存在（共 {} 层）",
                self.levels.len()
            ));
        }
        self.handle.read_region_rgba(
            x0,
            y0,
            level as i32,
            width as i64,
            height as i64,
            self.bg_color,
        )
    }

    fn resize_rgba(
        w: u32,
        h: u32,
        rgba: Vec<u8>,
        max_dim: u32,
        filter: FilterType,
    ) -> Option<(u32, u32, Vec<u8>)> {
        if max_dim == 0 || (w <= max_dim && h <= max_dim) {
            return Some((w, h, rgba));
        }
        let img = image::RgbaImage::from_raw(w, h, rgba)?;
        let scale = max_dim as f64 / w.max(h) as f64;
        let nw = ((w as f64 * scale).round() as u32).max(1);
        let nh = ((h as f64 * scale).round() as u32).max(1);
        let small = image::imageops::resize(&img, nw, nh, filter);
        Some((nw, nh, small.into_raw()))
    }

    /// Read a named associated image (label, macro, thumbnail), optionally
    /// downscaled so its longest side is at most `max_dim` (0 = full size).
    pub fn associated_image(
        &self,
        name: &str,
        max_dim: u32,
    ) -> Option<(u32, u32, Vec<u8>)> {
        let (w, h, rgba) = self.handle.read_associated_image(name, self.bg_color)?;
        Self::resize_rgba(w, h, rgba, max_dim, FilterType::Triangle)
    }

    fn build_thumbnail(&self, kind: &str) -> Option<(u32, u32, Vec<u8>)> {
        const MAX_DIM: u32 = 512;
        if kind == "list" || kind == "preview" {
            if let Some(t) = self.associated_image("thumbnail", MAX_DIM) {
                return Some(t);
            }
            // Fallback: pick the coarsest level that still has a meaningful
            // size (>= 512px on its longest side), else the coarsest level.
            let (idx, lv) = self
                .levels
                .iter()
                .enumerate()
                .rev()
                .find(|(_, l)| l.width.max(l.height) >= 512)
                .or_else(|| self.levels.iter().enumerate().next_back())?;
            let ds = if lv.downsample > 0.0 { lv.downsample } else { 1.0 };
            let rw = ((self.bbox0[2] as f64) / ds).ceil().max(1.0) as u64;
            let rh = ((self.bbox0[3] as f64) / ds).ceil().max(1.0) as u64;
            let rw = rw.min(lv.width).max(1) as u32;
            let rh = rh.min(lv.height).max(1) as u32;
            let (w, h, rgba) = self
                .read_region_rgba(idx, self.bbox0[0] as i64, self.bbox0[1] as i64, rw, rh)
                .ok()?;
            return Self::resize_rgba(w, h, rgba, MAX_DIM, FilterType::Triangle);
        }
        if kind == "minimap" {
            // Full slide (0..w0, 0..h0) so the minimap viewport aligns.
            let pick = self
                .levels
                .iter()
                .enumerate()
                .find(|(_, l)| {
                    let m = l.width.max(l.height);
                    m <= 2048 && m >= 256
                })
                .map(|(i, _)| i)
                .or_else(|| {
                    self.levels
                        .iter()
                        .enumerate()
                        .find(|(_, l)| l.width.max(l.height) <= 2048)
                        .map(|(i, _)| i)
                })
                .unwrap_or_else(|| self.levels.len().saturating_sub(1));
            let mut idx = pick.min(self.levels.len().saturating_sub(1));
            while idx + 1 < self.levels.len()
                && self.levels[idx].width.saturating_mul(self.levels[idx].height) > 6_000_000
            {
                idx += 1;
            }
            let lv = &self.levels[idx];
            let (w, h, rgba) = self
                .read_region_rgba(idx, 0, 0, lv.width as u32, lv.height as u32)
                .ok()?;
            return Self::resize_rgba(w, h, rgba, MAX_DIM, FilterType::Triangle);
        }
        None
    }

    pub fn thumbnail(&self, kind: &str) -> Option<(u32, u32, Vec<u8>)> {
        if let Ok(cache) = self.thumb_cache.lock() {
            if let Some(hit) = cache.get(kind) {
                return Some(hit.clone());
            }
        }
        let _gate = THUMB_GATE.lock().unwrap_or_else(|e| e.into_inner());
        if let Ok(cache) = self.thumb_cache.lock() {
            if let Some(hit) = cache.get(kind) {
                return Some(hit.clone());
            }
        }
        let result = self.build_thumbnail(kind);
        if let Some(v) = &result {
            if let Ok(mut cache) = self.thumb_cache.lock() {
                cache.insert(kind.to_string(), v.clone());
            }
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jpeg_ok(b: &[u8]) -> bool {
        b.len() > 128 && b[0] == 0xFF && b[1] == 0xD8 && b[b.len() - 2] == 0xFF && b[b.len() - 1] == 0xD9
    }

    #[test]
    fn real_mirax_slide_opens_and_serves_tiles() {
        let Ok(env_path) = std::env::var("TT_SLIDE_TEST_SLIDE") else {
            return;
        };
        let path = Path::new(&env_path);
        if !path.exists() {
            return;
        }
        let slide = Slide::open(path).expect("open real slide");
        assert!(!slide.name.is_empty());
        assert!(!slide.levels.is_empty(), "level count");
        assert!(!slide.key.is_empty());
        assert!(slide.w0 > 0 && slide.h0 > 0);
        assert!(slide.size_bytes > 0);
        assert!(!slide.id.starts_with(r"\\?\"), "id: {}", slide.id);
        let lv0 = &slide.levels[0];
        let jpeg = slide
            .read_tile_jpeg(0, lv0.cols / 2, lv0.rows / 2)
            .expect("level 0 tile");
        assert!(jpeg_ok(&jpeg), "level 0 tile JPEG markers");
        let last = slide.levels.len() - 1;
        let jl = slide.read_tile_jpeg(last, 0, 0).expect("coarsest tile");
        assert!(jl.len() > 128);
        assert_eq!(jl[0], 0xFF);
        assert_eq!(jl[1], 0xD8);
        let (tw, th, trgba) = slide.thumbnail("list").expect("list thumb");
        assert!(tw > 0 && th > 0 && trgba.len() == (tw * th * 4) as usize);
        let (mw, mh, mrgba) = slide.thumbnail("minimap").expect("minimap");
        assert!(mw > 0 && mh > 0 && mrgba.len() == (mw * mh * 4) as usize);
        let (rw, rh, rrgba) = slide.read_region_rgba(0, 0, 0, 64, 64).expect("region");
        assert_eq!((rw, rh), (64, 64));
        assert_eq!(rrgba.len(), 64 * 64 * 4);
        assert!(slide.read_region_rgba(0, 0, 0, 10_000, 10_000).is_err());
        assert!(slide.read_region_rgba(99, 0, 0, 16, 16).is_err());
    }
}
