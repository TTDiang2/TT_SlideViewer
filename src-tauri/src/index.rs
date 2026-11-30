//! MIRAX (`Pannoramic`) slide index parser.
//!
//! `Index.dat` is a 325-byte header followed by flat 16-byte little-endian
//! records, one per JPEG tile.  Two cyclic field layouts are used, and the
//! layout is selected per *data file*:
//!
//!   layout A: [key][offset][length][fileno]
//!   layout B: [length][fileno][key][offset]
//!
//! The stored `length` is unreliable (it describes the previous tile), so
//! lengths are recomputed from neighbouring offsets and trimmed at EOI.
//!
//! A data file's zoom level is derived from the 2-adic valuation of its tile
//! keys: level-`k` keys are multiples of `2^k`, and about half of them are not
//! multiples of `2^(k+1)`, so the histogram mode is the level.  This is more
//! robust than a fixed fileno table, which differs from slide to slide.
//!
//! Nothing about the scan's geometry is assumed.  The width of the tile grid
//! comes from `IMAGENUMBER_X` in Slidedat.ini, the tile size from the tiles
//! themselves (their JPEG headers), and the number of pyramid levels from
//! what the index contains.  The values of the scan this app was developed
//! with are only the fallback for when none of that is available.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

/// Layout of the scan this app was developed against - a fallback only.
pub const DEFAULT_TILE_W: u32 = 303;
pub const DEFAULT_TILE_H: u32 = 253;
pub const DEFAULT_GRID_W: u32 = 296;
pub const DEFAULT_GRID_H: u32 = 792;

/// More pyramid levels than any scanner produces; bounds every shift.
const MAX_LEVELS: usize = 16;
const HEADER_LEN: usize = 325;
const PROBE: u64 = 4096;
/// Bytes read from a tile to find its pixel size in the JPEG header.
const DIMS_PROBE: usize = 8192;
/// Largest tile (in either dimension) that is taken seriously.
const MAX_TILE_DIM: u32 = 8192;

#[derive(Clone, Copy, Debug)]
pub struct TileRef {
    pub x: u32,
    pub y: u32,
    pub file: u32,
    pub offset: u64,
    pub len: u32,
}

#[derive(Default)]
pub struct Level {
    pub tiles: Vec<TileRef>,
    lookup: HashMap<u64, u32>,
    /// level pixel dimensions (before scaling back to layer 0)
    pub w: u64,
    pub h: u64,
}

impl Level {
    pub fn get(&self, x: u32, y: u32) -> Option<&TileRef> {
        self.lookup
            .get(&((y as u64) << 32 | x as u64))
            .map(|i| &self.tiles[*i as usize])
    }
}

/// How the scan was acquired: the camera splits one photo into
/// `divisions` x `divisions` tiles, so the tiles inside a photo never overlap -
/// only tiles that come from *different* photos can, i.e. every
/// `divisions`-th tile boundary.
#[derive(Clone, Debug, Default)]
pub struct StitchInfo {
    /// `CameraImageDivisionsPerSide`; 0 or 1 means "unknown / no structure"
    pub divisions: u32,
}

pub struct SlideIndex {
    /// index 0 == layer 0 (highest resolution). Missing levels are empty.
    pub levels: Vec<Level>,
    /// layer-0 micrometres per pixel as the scanner recorded them; 0 = unknown
    pub mpp0: f64,
    pub stitch: StitchInfo,
    /// tile size in pixels, the same at every level
    pub tile_w: u32,
    pub tile_h: u32,
    /// width and height of the tile-number grid the index keys are counted in
    pub grid_w: u32,
    pub grid_h: u32,
    /// layer-0 canvas size derived from the level-0 tile extent
    pub w0: u64,
    pub h0: u64,
    /// layer-0 bounding box of the tissue (x, y, w, h)
    pub bbox0: [u64; 4],
}

fn v2(mut n: u32) -> u32 {
    let mut v = 0;
    while n > 0 && n % 2 == 0 {
        n /= 2;
        v += 1;
    }
    v
}

fn soi(b: &[u8], i: usize) -> bool {
    i + 3 <= b.len() && b[i] == 0xFF && b[i + 1] == 0xD8 && b[i + 2] == 0xFF
}

/// A handful of 4 KiB windows spread over a data file, enough to validate
/// offsets without reading hundreds of megabytes into memory.
struct Probe {
    size: u64,
    chunks: Vec<(u64, Vec<u8>)>,
}

impl Probe {
    fn read(path: &Path, offsets: &[u64]) -> Option<Probe> {
        let size = fs::metadata(path).ok()?.len();
        let mut f = File::open(path).ok()?;
        let mut chunks = Vec::new();
        for off in offsets {
            let base = off.saturating_sub(2048);
            let take = PROBE.min(size.saturating_sub(base));
            if take < 4 {
                continue;
            }
            let mut b = vec![0u8; take as usize];
            if f.seek(SeekFrom::Start(base)).is_ok() && f.read_exact(&mut b).is_ok() {
                chunks.push((base, b));
            }
        }
        Some(Probe { size, chunks })
    }

    fn magic_at(&self, off: u64) -> Option<bool> {
        for (base, bytes) in &self.chunks {
            if off >= *base && off + 3 <= *base + bytes.len() as u64 {
                return Some(soi(bytes, (off - base) as usize));
            }
        }
        None
    }

    fn nearest_soi_delta(&self, off: u64) -> Option<i64> {
        for (base, bytes) in &self.chunks {
            if off >= *base && off < *base + bytes.len() as u64 {
                let mut best: Option<i64> = None;
                for i in 0..bytes.len().saturating_sub(2) {
                    if soi(bytes, i) {
                        let d = (base + i as u64) as i64 - off as i64;
                        if best.map_or(true, |b| d.abs() < b.abs()) {
                            best = Some(d);
                        }
                    }
                }
                return best;
            }
        }
        None
    }
}

/// Read up to `len` bytes starting at `offset`, stopping at the end of the file.
fn read_window(f: &mut File, offset: u64, len: usize) -> Option<Vec<u8>> {
    f.seek(SeekFrom::Start(offset)).ok()?;
    let mut b = vec![0u8; len];
    let mut filled = 0usize;
    while filled < b.len() {
        match f.read(&mut b[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(_) => return None,
        }
    }
    b.truncate(filled);
    Some(b)
}

/// Pixel size from a JPEG's SOFn marker, without decoding the image.
pub fn jpeg_dimensions(b: &[u8]) -> Option<(u32, u32)> {
    if b.len() < 4 || b[0] != 0xFF || b[1] != 0xD8 {
        return None;
    }
    let mut i = 2;
    while i + 4 <= b.len() {
        if b[i] != 0xFF {
            return None;
        }
        let marker = b[i + 1];
        if marker == 0xFF {
            // fill byte
            i += 1;
            continue;
        }
        i += 2;
        // standalone markers carry no length
        if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        // end of image, or image data: no frame header in what was read
        if marker == 0xD9 || marker == 0xDA {
            return None;
        }
        let len = u16::from_be_bytes([*b.get(i)?, *b.get(i + 1)?]) as usize;
        if len < 2 {
            return None;
        }
        let frame = (0xC0..=0xCF).contains(&marker) && marker != 0xC4 && marker != 0xC8 && marker != 0xCC;
        if frame {
            if i + 7 > b.len() {
                return None;
            }
            let height = u16::from_be_bytes([b[i + 3], b[i + 4]]) as u32;
            let width = u16::from_be_bytes([b[i + 5], b[i + 6]]) as u32;
            return Some((width, height));
        }
        i += len;
    }
    None
}

/// `Slidedat.ini` as `(section, key) -> value`, with section and key in lower case.
pub type Ini = HashMap<(String, String), String>;

fn read_ini(dir: &Path) -> Ini {
    let mut out = HashMap::new();
    let Ok(text) = fs::read_to_string(dir.join("Slidedat.ini")) else {
        return out;
    };
    let mut section = String::new();
    for raw in text.lines() {
        // the file starts with a byte-order mark, which is not whitespace
        let line = raw.trim().trim_start_matches('\u{feff}').trim();
        if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix('[') {
            if let Some(end) = rest.find(']') {
                section = rest[..end].trim().to_ascii_lowercase();
            }
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            out.insert((section.clone(), k.trim().to_ascii_lowercase()), v.trim().to_string());
        }
    }
    out
}

fn ini_u32(ini: &Ini, section: &str, key: &str) -> Option<u32> {
    ini.get(&(section.to_ascii_lowercase(), key.to_ascii_lowercase()))?
        .trim()
        .parse::<u32>()
        .ok()
}

fn ini_f64(ini: &Ini, section: &str, key: &str) -> Option<f64> {
    ini.get(&(section.to_ascii_lowercase(), key.to_ascii_lowercase()))?
        .trim()
        .replace(',', ".")
        .parse::<f64>()
        .ok()
}

fn ini_u32_any(ini: &Ini, key: &str) -> Option<u32> {
    ini.iter()
        .find(|((_, k), _)| k.eq_ignore_ascii_case(key))
        .and_then(|(_, v)| v.trim().parse::<u32>().ok())
}

/// Read the acquisition structure from Slidedat.ini.
pub fn stitch_from_ini(ini: &Ini) -> StitchInfo {
    let mut out = StitchInfo::default();
    if let Some(n) = ini_u32(ini, "GENERAL", "CameraImageDivisionsPerSide") {
        out.divisions = n.max(1);
    }
    out
}

/// Layer-0 micrometres per pixel; `None` when the scan does not say.
pub fn mpp_from_ini(ini: &Ini) -> Option<f64> {
    let v = ini_f64(ini, "LAYER_0_LEVEL_0_SECTION", "MICROMETER_PER_PIXEL_X")?;
    (v > 0.0).then_some(v)
}

/// What Slidedat.ini declares about the scan's layout.
struct Declared {
    grid_w: Option<u32>,
    grid_h: Option<u32>,
    tile: Option<(u32, u32)>,
}

fn declared_from_ini(ini: &Ini) -> Declared {
    let tile = match (
        ini_u32(ini, "LAYER_0_LEVEL_0_SECTION", "DIGITIZER_WIDTH"),
        ini_u32(ini, "LAYER_0_LEVEL_0_SECTION", "DIGITIZER_HEIGHT"),
    ) {
        (Some(w), Some(h)) => Some((w, h)),
        // older scans only state the camera image size, which holds `divisions` x `divisions` tiles
        _ => {
            let divisions = ini_u32(ini, "GENERAL", "CameraImageDivisionsPerSide").unwrap_or(1).max(1);
            match (
                ini_u32_any(ini, "COMPRESSED_STITCHING_ORIG_CAMERA_TILE_WIDTH"),
                ini_u32_any(ini, "COMPRESSED_STITCHING_ORIG_CAMERA_TILE_HEIGHT"),
            ) {
                (Some(w), Some(h)) if w % divisions == 0 && h % divisions == 0 => Some((w / divisions, h / divisions)),
                _ => None,
            }
        }
    };
    Declared {
        grid_w: ini_u32(ini, "GENERAL", "IMAGENUMBER_X").filter(|w| *w > 0),
        grid_h: ini_u32(ini, "GENERAL", "IMAGENUMBER_Y").filter(|h| *h > 0),
        tile: tile.filter(|(w, h)| plausible_tile(*w, *h)),
    }
}

fn plausible_tile(w: u32, h: u32) -> bool {
    (8..=MAX_TILE_DIM).contains(&w) && (8..=MAX_TILE_DIM).contains(&h)
}

/// The size seen most often among the sampled tiles.
fn most_common_size(sizes: &[(u32, u32)]) -> Option<(u32, u32)> {
    let mut counts: HashMap<(u32, u32), usize> = HashMap::new();
    for s in sizes {
        *counts.entry(*s).or_insert(0) += 1;
    }
    counts
        .into_iter()
        .max_by_key(|(_, n)| *n)
        .map(|(size, _)| size)
}

pub fn parse(dir: &Path) -> Result<SlideIndex, String> {
    let buf = fs::read(dir.join("Index.dat")).map_err(|e| format!("读取 Index.dat 失败: {e}"))?;
    if buf.len() < HEADER_LEN + 16 {
        return Err("Index.dat 尺寸异常".into());
    }
    let ini = read_ini(dir);
    let declared = declared_from_ini(&ini);
    let grid_w = declared.grid_w.unwrap_or(DEFAULT_GRID_W);
    let grid_h = declared.grid_h.unwrap_or(DEFAULT_GRID_H);
    // Any valid key is below grid_w * grid_h * 2^level; this only keeps
    // absurd records out of the histogram.
    let max_key = grid_w as u64 * grid_h as u64 * (1u64 << (MAX_LEVELS - 1));

    let mut files: Vec<(u32, String)> = Vec::new();
    for ent in fs::read_dir(dir).map_err(|e| format!("读取目录失败: {e}"))?.flatten() {
        let name = ent.file_name().to_string_lossy().to_string();
        let lower = name.to_lowercase();
        if let Some(num) = lower
            .strip_prefix("data")
            .and_then(|s| s.strip_suffix(".dat"))
        {
            if let Ok(n) = num.parse::<u32>() {
                files.push((n, name));
            }
        }
    }
    files.sort_by_key(|(n, _)| *n);
    let known: Vec<u32> = files.iter().map(|(n, _)| *n).collect();

    let mut recs: Vec<[u32; 4]> = Vec::with_capacity(buf.len() / 16);
    let mut o = HEADER_LEN;
    while o + 16 <= buf.len() {
        recs.push([
            u32::from_le_bytes([buf[o], buf[o + 1], buf[o + 2], buf[o + 3]]),
            u32::from_le_bytes([buf[o + 4], buf[o + 5], buf[o + 6], buf[o + 7]]),
            u32::from_le_bytes([buf[o + 8], buf[o + 9], buf[o + 10], buf[o + 11]]),
            u32::from_le_bytes([buf[o + 12], buf[o + 13], buf[o + 14], buf[o + 15]]),
        ]);
        o += 16;
    }

    /// (level, x, y, file, offset, len)
    type Tile = (usize, u32, u32, u32, u64, u32);
    let mut all: Vec<Tile> = Vec::new();
    let mut sizes: Vec<(u32, u32)> = Vec::new();

    for no in &known {
        // layout: fileno fields are tiny, offsets never are
        let (mut a, mut b) = (0u32, 0u32);
        for r in &recs {
            if r[3] == *no {
                a += 1;
            }
            if r[1] == *no {
                b += 1;
            }
        }
        if a == 0 && b == 0 {
            continue;
        }
        let layout_a = a >= b;
        let mut list: Vec<(u32, u64)> = Vec::new();
        for r in &recs {
            let (key, off) = if layout_a {
                (r[0], r[1] as u64)
            } else {
                (r[2], r[3] as u64)
            };
            let fileno = if layout_a { r[3] } else { r[1] };
            if fileno != *no || key as u64 >= max_key || off < 256 {
                continue;
            }
            list.push((key, off));
        }
        if list.len() < 3 {
            continue;
        }

        let name = files.iter().find(|(n, _)| n == no).map(|(_, s)| s.clone());
        let Some(name) = name else { continue };
        let path = dir.join(&name);
        let step = (list.len() / 20).max(1);
        let mut sample: Vec<u64> = Vec::new();
        let mut i = 0;
        while i < list.len() && sample.len() < 20 {
            sample.push(list[i].1);
            i += step;
        }
        let Some(probe) = Probe::read(&path, &sample) else {
            continue;
        };

        let hits = sample.iter().filter(|o| probe.magic_at(**o) == Some(true)).count();
        let mut delta = 0i64;
        if hits * 2 < sample.len() {
            let mut votes: HashMap<i64, u32> = HashMap::new();
            for off in &sample {
                if let Some(d) = probe.nearest_soi_delta(*off) {
                    *votes.entry(d).or_insert(0) += 1;
                }
            }
            if let Some((d, n)) = votes.into_iter().max_by_key(|(_, v)| *v) {
                // A real shift (e.g. a truncated file header) is consistent and
                // small; random text/XML data files produce scattered votes.
                if n * 2 >= sample.len() as u32 && d.abs() <= 8192 {
                    delta = d;
                }
            }
        }
        // Reject data files that are not actually tile stores (preview images,
        // scan-log XML, ...).  Only a majority of sampled offsets needs to
        // carry a JPEG SOI after the shift is applied.
        let good = sample
            .iter()
            .filter(|o| {
                let t = **o as i64 + delta;
                t >= 0 && probe.magic_at(t as u64) == Some(true)
            })
            .count();
        if good * 2 < sample.len() {
            continue;
        }

        let mut hist: HashMap<u32, u32> = HashMap::new();
        for (key, _) in &list {
            if *key > 0 {
                *hist.entry(v2(*key)).or_insert(0) += 1;
            }
        }
        // Keys of level-k tiles are multiples of 2^k; roughly half of them are
        // *not* multiples of 2^(k+1).  When the histogram is flat between k and
        // k+1 (small files), the true level is the smallest v whose count is at
        // least half of the peak - taking the peak itself can pick k+1.
        let peak = hist.values().copied().max().unwrap_or(0);
        let level = hist
            .iter()
            .filter(|(_, c)| **c * 2 >= peak)
            .map(|(l, _)| *l as usize)
            .min()
            .unwrap_or(0);
        if level >= MAX_LEVELS {
            continue;
        }

        let mut fixed: Vec<(u32, u64)> = Vec::new();
        for (key, off) in list {
            let t = off as i64 + delta;
            if t < 256 || t as u64 >= probe.size {
                continue;
            }
            fixed.push((key, t as u64));
        }
        fixed.sort_by_key(|(_, o)| *o);

        // The tile size is read from the tiles themselves; three per file is
        // enough to notice a scanner that uses another one.
        if let Ok(mut f) = File::open(&path) {
            for at in [0usize, fixed.len() / 2, fixed.len().saturating_sub(1)] {
                let Some((_, off)) = fixed.get(at) else { continue };
                if let Some(bytes) = read_window(&mut f, *off, DIMS_PROBE) {
                    if let Some(size) = jpeg_dimensions(&bytes) {
                        if plausible_tile(size.0, size.1) {
                            sizes.push(size);
                        }
                    }
                }
            }
        }

        let grid_w64 = grid_w as u64;
        for (i, (key, off)) in fixed.iter().enumerate() {
            let next = fixed.get(i + 1).map(|(_, o)| *o).unwrap_or(probe.size);
            let len = next.saturating_sub(*off).min(4_000_000) as u32;
            if len < 64 {
                continue;
            }
            let t = *key >> level;
            let x = t % grid_w;
            let y = t / grid_w;
            if x >= grid_w || y >= grid_h || u64::from(t) >= grid_w64 * grid_h as u64 {
                continue;
            }
            // Keys of level-k tiles are multiples of 2^k; anything else is a
            // stray record and would land on the wrong grid cell.
            if *key & ((1u32 << level) - 1) != 0 {
                continue;
            }
            all.push((level, x, y, *no, *off, len));
        }
    }

    let top = all.iter().map(|t| t.0).max().unwrap_or(0);
    let (tile_w, tile_h) = most_common_size(&sizes)
        .or(declared.tile)
        .unwrap_or((DEFAULT_TILE_W, DEFAULT_TILE_H));
    let (tw, th) = (tile_w as u64, tile_h as u64);

    let mut levels: Vec<Level> = (0..=top).map(|_| Level::default()).collect();
    for (level, x, y, file, offset, len) in all {
        let lv = &mut levels[level];
        let slot = (y as u64) << 32 | x as u64;
        if lv.lookup.contains_key(&slot) {
            continue;
        }
        let idx = lv.tiles.len() as u32;
        lv.lookup.insert(slot, idx);
        lv.tiles.push(TileRef {
            x,
            y,
            file,
            offset,
            len,
        });
        lv.w = lv.w.max((x as u64 + 1) * tw);
        lv.h = lv.h.max((y as u64 + 1) * th);
    }

    let finest = levels
        .iter()
        .position(|l| !l.tiles.is_empty())
        .ok_or_else(|| "未解析到任何切片".to_string())?;
    let base = &levels[finest];
    let sc = 1u64 << finest;
    let (mut x0, mut y0, mut x1, mut y1) = (u64::MAX, u64::MAX, 0u64, 0u64);
    for t in &base.tiles {
        let px = t.x as u64 * tw;
        let py = t.y as u64 * th;
        x0 = x0.min(px);
        y0 = y0.min(py);
        x1 = x1.max(px + tw);
        y1 = y1.max(py + th);
    }
    Ok(SlideIndex {
        w0: base.w * sc,
        h0: base.h * sc,
        bbox0: [x0 * sc, y0 * sc, (x1 - x0) * sc, (y1 - y0) * sc],
        mpp0: mpp_from_ini(&ini).unwrap_or(0.0),
        stitch: stitch_from_ini(&ini),
        tile_w,
        tile_h,
        grid_w,
        grid_h,
        levels,
    })
}

#[cfg(test)]
pub(crate) mod testdata {
    //! Bytes that look like a slide, for tests that must run without any
    //! real scan: private data never enters this repository.

    use std::fs;
    use std::io::Write;
    use std::path::Path;
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::HEADER_LEN;

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    /// A private directory holding only throw-away bytes; removed when dropped.
    pub struct TempDir(pub std::path::PathBuf);

    impl TempDir {
        pub fn new() -> TempDir {
            let dir = std::env::temp_dir().join(format!(
                "tt-slideviewer-test-{}-{}",
                std::process::id(),
                COUNTER.fetch_add(1, Ordering::Relaxed)
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).expect("create temp dir");
            TempDir(dir)
        }
    }

    impl Default for TempDir {
        fn default() -> Self {
            TempDir::new()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// Appends tile records for one data file to the directory's Index.dat
    /// (creating the file with its header if needed) and writes the data file.
    ///
    /// Each entry of 'tiles' is (x, y, tile bytes). Records are written in
    /// "layout A": [key][offset][length][fileno].
    pub fn write_tile_file(
        dir: &Path,
        fileno: u32,
        level: usize,
        grid_w: u32,
        layout_a: bool,
        tiles: &[(u32, u32, Vec<u8>)],
    ) {
        let mut data = vec![0u8; 256];
        let mut records: Vec<u8> = Vec::new();
        for (x, y, bytes) in tiles {
            let offset = data.len() as u64;
            data.extend_from_slice(bytes);
            let key = (x + y * grid_w) << level;
            let fields = if layout_a {
                [key, offset as u32, bytes.len() as u32, fileno]
            } else {
                [bytes.len() as u32, fileno, key, offset as u32]
            };
            for f in fields {
                records.extend_from_slice(&f.to_le_bytes());
            }
        }
        let index_path = dir.join("Index.dat");
        let mut index = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&index_path)
            .expect("open index");
        if !fs::metadata(&index_path).map(|m| m.len() > 0).unwrap_or(false) {
            index.write_all(&vec![0u8; HEADER_LEN]).expect("write header");
        }
        index.write_all(&records).expect("write records");
        fs::write(dir.join(format!("Data{fileno:04}.dat")), data).expect("write data");
    }

    /// The head of a baseline JPEG up to its frame header: APP0, one
    /// quantisation table, then SOF0 carrying the size. Not decodable, which
    /// is all the index parser needs.
    pub fn jpeg_head(width: u16, height: u16) -> Vec<u8> {
        let mut b = vec![0xFF, 0xD8];
        b.extend_from_slice(&[0xFF, 0xE0, 0x00, 0x04, 0x4A, 0x46]); // APP0, length 4, "JF"
        b.extend_from_slice(&[0xFF, 0xDB]); // DQT
        b.extend_from_slice(&67u16.to_be_bytes()); // length 67
        b.extend(std::iter::repeat(1u8).take(65));
        b.extend_from_slice(&[0xFF, 0xC0]); // SOF0
        b.extend_from_slice(&17u16.to_be_bytes()); // length 17
        b.push(8); // sample precision
        b.extend_from_slice(&height.to_be_bytes());
        b.extend_from_slice(&width.to_be_bytes());
        b.extend_from_slice(&[3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]);
        b.extend(std::iter::repeat(0u8).take(200));
        b
    }

    /// A deterministic, non-periodic texture with structure at several scales.
    ///
    /// Not a sum of sines: those have a razor-thin autocorrelation peak that
    /// falls between the samples of the detector's coarse lag search, and an
    /// alias peak at a multiple of the dominant period - real tissue has
    /// neither.
    fn texture(x: i64, y: i64) -> u8 {
        let (x, y) = (x as f32, y as f32);
        // Structure of 16 and 8 pixels only: fine enough to survive the
        // detector's high-pass filter, coarse enough to survive JPEG.
        let v = 128.0
            + 100.0 * (value_noise(x, y, 16.0, 1) - 0.5)
            + 45.0 * (value_noise(x, y, 8.0, 2) - 0.5);
        v.clamp(0.0, 255.0) as u8
    }

    /// A hash of integer coordinates, uniformly spread over [0, 1).
    fn hash(ix: i64, iy: i64, seed: u64) -> f32 {
        let mut z = (ix as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)
            ^ (iy as u64).wrapping_mul(0xC2B2_AE3D_27D4_EB4F)
            ^ seed.wrapping_mul(0x1656_67B1_9E37_79F9);
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^= z >> 31;
        (z >> 40) as f32 / 16_777_216.0
    }

    /// Smooth noise: a hash grid of the given cell size, interpolated.
    fn value_noise(x: f32, y: f32, cell: f32, seed: u64) -> f32 {
        let (gx, gy) = ((x / cell).floor(), (y / cell).floor());
        let (tx, ty) = (x / cell - gx, y / cell - gy);
        // smoothstep, so neighbouring cells meet without a crease
        let (tx, ty) = (tx * tx * (3.0 - 2.0 * tx), ty * ty * (3.0 - 2.0 * ty));
        let (ix, iy) = (gx as i64, gy as i64);
        let top = hash(ix, iy, seed) + (hash(ix + 1, iy, seed) - hash(ix, iy, seed)) * tx;
        let bottom =
            hash(ix, iy + 1, seed) + (hash(ix + 1, iy + 1, seed) - hash(ix, iy + 1, seed)) * tx;
        top + (bottom - top) * ty
    }

    fn encode_jpeg(tw: u32, th: u32, pixel: impl Fn(i32, i32) -> [u8; 3]) -> Vec<u8> {
        let mut rgb = image::RgbImage::new(tw, th);
        for y in 0..th as i32 {
            for x in 0..tw as i32 {
                rgb.put_pixel(x as u32, y as u32, image::Rgb(pixel(x, y)));
            }
        }
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 88)
            .encode(&rgb, tw, th, image::ExtendedColorType::Rgb8)
            .expect("encode jpeg");
        out
    }

    /// A scan made of real JPEG tiles with one duplicated photo boundary.
    ///
    /// Nine tile columns x three rows at layer 0, tiles of tw x th pixels, one
    /// photo spanning eight tiles. Columns 0-6 are blank slide; columns 7 and
    /// 8 carry texture, and column 8 starts 'overlap' pixels before the end of
    /// column 7 - exactly what a scanner that advanced too little records.
    pub fn synthetic_scan(dir: &Path, tw: u32, th: u32, overlap: u32) {
        assert!(overlap < tw - 16, "the overlap must leave room in the tile");
        let blank = encode_jpeg(tw, th, |_, _| [250, 250, 248]);
        let (x0, y0) = (80i64, 128i64);
        let mut tiles: Vec<(u32, u32, Vec<u8>)> = Vec::new();
        for row in 0..3i64 {
            for col in 0..9i64 {
                let bytes = if col >= 7 {
                    // column 8 is shifted back by the overlap
                    let shift = if col == 8 { overlap as i64 } else { 0 };
                    encode_jpeg(tw, th, |x, y| {
                        let g = texture(x0 + col * tw as i64 - shift + x as i64, y0 + row * th as i64 + y as i64);
                        [g, g, g]
                    })
                } else {
                    blank.clone()
                };
                tiles.push(((x0 + col) as u32, (y0 + row) as u32, bytes));
            }
        }
        write_tile_file(dir, 5, 0, 296, true, &tiles);
        fs::write(
            dir.join("Slidedat.ini"),
            "[GENERAL]\nIMAGENUMBER_X = 296\nIMAGENUMBER_Y = 792\nCameraImageDivisionsPerSide = 8\n[LAYER_0_LEVEL_0_SECTION]\nMICROMETER_PER_PIXEL_X = 0.25\n",
        )
        .expect("write ini");
    }
}

#[cfg(test)]
mod tests {
    use super::testdata::{TempDir, jpeg_head, write_tile_file};
    use super::*;

    use std::collections::HashMap;
    use std::fs;

    fn ini(text: &str) -> Ini {
        let dir = TempDir::new();
        fs::write(dir.0.join("Slidedat.ini"), text).expect("write ini");
        read_ini(&dir.0)
    }

    #[test]
    fn valuation_of_powers_of_two() {
        assert_eq!(v2(0), 0);
        assert_eq!(v2(1), 0);
        assert_eq!(v2(2), 1);
        assert_eq!(v2(12), 2);
        assert_eq!(v2(1 << 31), 31);
    }

    #[test]
    fn ini_handles_byte_order_mark_sections_and_case() {
        let ini = ini("\u{feff}[GENERAL]\r\nIMAGENUMBER_X = 296\r\nCameraImageDivisionsPerSide = 8\r\n[LAYER_0_LEVEL_0_SECTION]\r\nDIGITIZER_WIDTH = 303\r\n; comment = 1\r\nno_equals_sign\r\nMICROMETER_PER_PIXEL_X = 0,5\r\n");
        assert_eq!(ini_u32(&ini, "general", "imagenumber_x"), Some(296));
        assert_eq!(ini_u32(&ini, "General", "CAMERAIMAGEDIVISIONSPERSIDE"), Some(8));
        assert_eq!(ini_u32(&ini, "LAYER_0_LEVEL_0_SECTION", "digitizer_width"), Some(303));
        assert_eq!(ini_u32(&ini, "GENERAL", "DIGITIZER_WIDTH"), None, "keys are scoped to their section");
        assert!(!ini.values().any(|v| v == "1"), "comments are skipped");
        assert_eq!(ini_f64(&ini, "LAYER_0_LEVEL_0_SECTION", "MICROMETER_PER_PIXEL_X"), Some(0.5));
    }

    #[test]
    fn stitch_and_calibration_come_from_the_ini_or_are_unknown() {
        let full = ini("[GENERAL]\nCameraImageDivisionsPerSide = 8\n[LAYER_0_LEVEL_0_SECTION]\nMICROMETER_PER_PIXEL_X = 0.25\n");
        assert_eq!(stitch_from_ini(&full).divisions, 8);
        assert_eq!(mpp_from_ini(&full), Some(0.25));

        let empty = HashMap::new();
        assert_eq!(stitch_from_ini(&empty).divisions, 0);
        assert_eq!(mpp_from_ini(&empty), None, "an uncalibrated scan must not inherit another scan's value");

        let zero = ini("[LAYER_0_LEVEL_0_SECTION]\nMICROMETER_PER_PIXEL_X = 0\n");
        assert_eq!(mpp_from_ini(&zero), None);
    }

    #[test]
    fn tile_size_is_read_from_the_jpeg_header() {
        assert_eq!(jpeg_dimensions(&jpeg_head(303, 253)), Some((303, 253)));
        assert_eq!(jpeg_dimensions(&jpeg_head(256, 256)), Some((256, 256)));
        assert_eq!(jpeg_dimensions(&jpeg_head(100, 73)), Some((100, 73)));
        assert_eq!(jpeg_dimensions(&[]), None);
        assert_eq!(jpeg_dimensions(b"not a jpeg at all, really not"), None);
        // a progressive frame (SOF2) counts as well
        let mut progressive = jpeg_head(200, 100);
        progressive[79] = 0xC2;
        assert_eq!(jpeg_dimensions(&progressive), Some((200, 100)));
    }

    #[test]
    fn most_common_size_wins() {
        let sizes = [(303, 253), (303, 253), (256, 256), (303, 253)];
        assert_eq!(most_common_size(&sizes), Some((303, 253)));
        assert_eq!(most_common_size(&[]), None);
    }

    #[test]
    fn declared_tile_falls_back_to_the_camera_image_divided_by_its_tiles() {
        let from_camera = ini("[GENERAL]\nCameraImageDivisionsPerSide = 8\n[NONHIERLAYER_1_LEVEL_0_SECTION]\nCOMPRESSED_STITCHING_ORIG_CAMERA_TILE_WIDTH = 2424\nCOMPRESSED_STITCHING_ORIG_CAMERA_TILE_HEIGHT = 2024\n");
        assert_eq!(declared_from_ini(&from_camera).tile, Some((303, 253)));
        assert_eq!(declared_from_ini(&from_camera).grid_w, None);

        let nonsense = ini("[LAYER_0_LEVEL_0_SECTION]\nDIGITIZER_WIDTH = 2\nDIGITIZER_HEIGHT = 90000\n");
        assert_eq!(declared_from_ini(&nonsense).tile, None, "implausible sizes are ignored");
    }

    fn sample_coords() -> Vec<(u32, u32)> {
        (80..92).map(|x| (x, 128)).collect()
    }

    #[test]
    fn parse_reads_a_synthetic_slide_in_either_record_layout() {
        for layout_a in [true, false] {
            let dir = TempDir::new();
            let head = jpeg_head(303, 253);
            let tiles: Vec<(u32, u32, Vec<u8>)> =
                sample_coords().into_iter().map(|(x, y)| (x, y, head.clone())).collect();
            write_tile_file(&dir.0, 5, 0, 296, layout_a, &tiles);
            let idx = parse(&dir.0).expect("parse");

            assert_eq!(idx.levels.len(), 1, "one level in the index, one level out");
            assert_eq!(idx.levels[0].tiles.len(), 12);
            assert!(idx.levels[0].get(80, 128).is_some(), "layout A = {layout_a}");
            assert!(idx.levels[0].get(91, 128).is_some());
            assert!(idx.levels[0].get(79, 128).is_none());
            assert_eq!((idx.tile_w, idx.tile_h), (303, 253), "taken from the tiles, not assumed");
            assert_eq!((idx.grid_w, idx.grid_h), (296, 792), "the fallback when the ini says nothing");
            assert_eq!(idx.levels[0].w, 92 * 303);
            assert_eq!(idx.mpp0, 0.0, "uncalibrated");
            let tile = idx.levels[0].get(80, 128).unwrap();
            assert_eq!(tile.offset, 256, "the first tile starts where the data does");
            assert_eq!(tile.len as usize, jpeg_head(303, 253).len());
        }
    }

    #[test]
    fn grid_width_comes_from_the_ini() {
        let dir = TempDir::new();
        fs::write(
            dir.0.join("Slidedat.ini"),
            "[GENERAL]\nIMAGENUMBER_X = 300\nIMAGENUMBER_Y = 600\n[LAYER_0_LEVEL_0_SECTION]\nMICROMETER_PER_PIXEL_X = 0.5\n",
        )
        .expect("write ini");
        let head = jpeg_head(256, 256);
        let tiles: Vec<(u32, u32, Vec<u8>)> = (10..22).map(|x| (x, 7, head.clone())).collect();
        write_tile_file(&dir.0, 5, 0, 300, true, &tiles);
        let idx = parse(&dir.0).expect("parse");

        assert_eq!((idx.grid_w, idx.grid_h), (300, 600));
        assert_eq!((idx.tile_w, idx.tile_h), (256, 256));
        // with the wrong stride every x would decode as garbage
        assert!(idx.levels[0].get(10, 7).is_some());
        assert!(idx.levels[0].get(21, 7).is_some());
        assert_eq!(idx.levels[0].tiles.len(), 12);
        assert_eq!(idx.mpp0, 0.5);
    }

    #[test]
    fn levels_are_counted_not_assumed() {
        let dir = TempDir::new();
        let head = jpeg_head(303, 253);
        let many: Vec<(u32, u32, Vec<u8>)> =
            sample_coords().into_iter().map(|(x, y)| (x, y, head.clone())).collect();
        let few: Vec<(u32, u32, Vec<u8>)> = [(40, 64), (41, 64), (42, 64)]
            .into_iter()
            .map(|(x, y)| (x, y, head.clone()))
            .collect();
        write_tile_file(&dir.0, 14, 0, 296, true, &many);
        write_tile_file(&dir.0, 13, 1, 296, false, &many);
        write_tile_file(&dir.0, 12, 2, 296, true, &few);
        let idx = parse(&dir.0).expect("parse");

        assert_eq!(idx.levels.len(), 3);
        assert_eq!(idx.levels[0].tiles.len(), 12);
        assert_eq!(idx.levels[1].tiles.len(), 12, "keys shifted by one level decode to the same cells");
        assert!(idx.levels[1].get(80, 128).is_some());
        assert_eq!(idx.levels[2].tiles.len(), 3);
    }

    #[test]
    fn a_directory_without_tiles_is_an_error() {
        let dir = TempDir::new();
        fs::write(dir.0.join("Index.dat"), vec![0u8; HEADER_LEN + 64]).expect("write index");
        assert!(parse(&dir.0).is_err());
    }
}
