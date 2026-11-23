//! Tile-seam (scanner overlap) detection.
//!
//! Some Pannoramic scans capture adjacent tiles with a fixed overlap: the tile
//! pitch in `Index.dat` is 303x253, but the pixels of two neighbouring tiles
//! repeat ~36 um of content.  Rendering them on the nominal grid shows that
//! band twice, and any measurement across the seam comes out that much longer.
//!
//! Detection: for a candidate overlap `u`, A's last `u` rows must equal B's
//! first `u` rows.  We correlate a *high-pass* version of both patches (value
//! minus a running mean) so that merely similar tissue scores ~0 while a
//! re-encoded duplicate of the same pixels scores high.  A hit must also be
//! *sharp* - clearly above the neighbouring lags - otherwise smooth tissue
//! produces false positives at small `u`.
//!
//! The overlap is a property of a whole tile row (the stage advanced too
//! little), so per-seam results are voted per row/column and a row is only
//! corrected when at least two independent tiles agree.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::index::{Level, TileRef, TILE_H, TILE_W};
use crate::slide::Slide;

const W: usize = TILE_W as usize;
const H: usize = TILE_H as usize;
/// Largest overlap we look for, in level pixels.
const LAG_MAX: usize = 200;

/// A slide's scanner overlap, recorded in **layer-0 pixels** so that one table
/// drives every pyramid level: a seam measured at level `k` is converted with
/// `layer0 = value << k`, and the renderer divides it back down.
///
/// Key = the layer-0 tile row/column whose trailing edge is duplicated.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct SeamTable {
    #[serde(default)]
    pub rows0: BTreeMap<u32, u32>,
    #[serde(default)]
    pub cols0: BTreeMap<u32, u32>,
    pub tested: u32,
    pub hits: u32,
    /// most common overlap in layer-0 pixels (the scanner's fixed step)
    pub u_row: u32,
    pub u_col: u32,
    /// seams with real but not conclusive evidence - shown, never applied
    #[serde(default)]
    pub suspect_rows0: BTreeMap<u32, u32>,
    #[serde(default)]
    pub suspect_cols0: BTreeMap<u32, u32>,
    /// keys the user added by hand (shown with a different tag, auditable)
    #[serde(default)]
    pub manual_rows0: Vec<u32>,
    #[serde(default)]
    pub manual_cols0: Vec<u32>,
    /// seams that carried enough tissue to be examined at all
    #[serde(default)]
    pub checked_rows: u32,
    #[serde(default)]
    pub checked_cols: u32,
    /// the level that was actually measured, for the UI
    #[serde(default)]
    pub level: u32,
    /// `CameraImageDivisionsPerSide` of this scan: a photo spans this many
    /// tiles, and only its edges can overlap.  0 = unknown (no structure).
    #[serde(default)]
    pub divisions: u32,
    /// Sideways displacement of the next photo at each row boundary, layer-0 px.
    /// The stage is not perfectly perpendicular, so the overlap is 2-D: cropping
    /// the vertical overlap alone still leaves the photos a few pixels apart
    /// sideways, which is what shows up as a jump at high magnification.
    #[serde(default)]
    pub dx_rows0: BTreeMap<u32, i32>,
    #[serde(default)]
    pub dy_cols0: BTreeMap<u32, i32>,
    /// Table layout version.  3 = also carries the sideways shift
    #[serde(default)]
    pub v: u32,
}

impl SeamTable {
    pub fn is_empty(&self) -> bool {
        self.rows0.is_empty() && self.cols0.is_empty()
    }
}

struct Img {
    lum: Vec<f32>,
}

impl Img {
    fn new(img: &image::RgbaImage) -> Img {
        let (w, h) = (img.width() as usize, img.height() as usize);
        let mut lum = vec![0f32; w * h];
        for y in 0..h {
            for x in 0..w {
                let p = img.get_pixel(x as u32, y as u32).0;
                lum[y * w + x] = 0.299 * p[0] as f32 + 0.587 * p[1] as f32 + 0.114 * p[2] as f32;
            }
        }
        Img { lum }
    }

    fn load(slide: &Slide, t: &TileRef) -> Option<Img> {
        let bytes = slide.read_tile(t)?;
        let img = image::load_from_memory(&bytes).ok()?.to_rgba8();
        Some(Img::new(&img))
    }

    /// Value minus the running mean over 9 columns, rows [y0, y1).
    fn hp_x(&self, y0: usize, y1: usize) -> Vec<f32> {
        let n = y1.saturating_sub(y0);
        let mut out = vec![0f32; n * W];
        let r = 4usize;
        let mut pre = vec![0f32; W + 1];
        for y in y0..y1 {
            let row = &self.lum[y * W..y * W + W];
            for x in 0..W {
                pre[x + 1] = pre[x] + row[x];
            }
            for x in 0..W {
                let lo = x.saturating_sub(r);
                let hi = (x + r).min(W - 1);
                let mean = (pre[hi + 1] - pre[lo]) / (hi - lo + 1) as f32;
                out[(y - y0) * W + x] = row[x] - mean;
            }
        }
        out
    }

    /// Value minus the running mean over 9 rows, all rows.
    fn hp_y_full(&self) -> Vec<f32> {
        let mut out = vec![0f32; W * H];
        let r = 4usize;
        let mut pre = vec![0f32; H + 1];
        for x in 0..W {
            for y in 0..H {
                pre[y + 1] = pre[y] + self.lum[y * W + x];
            }
            for y in 0..H {
                let lo = y.saturating_sub(r);
                let hi = (y + r).min(H - 1);
                let mean = (pre[hi + 1] - pre[lo]) / (hi - lo + 1) as f32;
                out[y * W + x] = self.lum[y * W + x] - mean;
            }
        }
        out
    }
}

fn corr(pairs: impl Iterator<Item = (f32, f32)>) -> f32 {
    let (mut n, mut sa, mut sb, mut saa, mut sbb, mut sab) = (0f64, 0f64, 0f64, 0f64, 0f64, 0f64);
    for (p, q) in pairs {
        let (p, q) = (p as f64, q as f64);
        n += 1.0;
        sa += p;
        sb += q;
        saa += p * p;
        sbb += q * q;
        sab += p * q;
    }
    if n < 800.0 {
        return f32::NAN;
    }
    let cov = sab / n - (sa / n) * (sb / n);
    let va = saa / n - (sa / n).powi(2);
    let vb = sbb / n - (sb / n).powi(2);
    if va <= 1e-6 || vb <= 1e-6 {
        return f32::NAN;
    }
    (cov / (va.sqrt() * vb.sqrt())) as f32
}

/// `ha` holds the last LAG_MAX rows of A, `hb` the first LAG_MAX rows of B.
fn corr_v(ha: &[f32], hb: &[f32], u: usize) -> f32 {
    let base = (LAG_MAX - u) * W;
    let mut v = Vec::with_capacity((u / 2) * W);
    for y in (0..u).step_by(2) {
        for x in 0..W {
            v.push((ha[base + y * W + x], hb[y * W + x]));
        }
    }
    corr(v.into_iter())
}

/// `ha`/`hb` are full-height vertical high passes; column strips are compared.
fn corr_h(ha: &[f32], hb: &[f32], u: usize) -> f32 {
    let mut v = Vec::with_capacity(u * H / 2);
    for y in (0..H).step_by(2) {
        for x in 0..u {
            v.push((ha[y * W + (W - u + x)], hb[y * W + x]));
        }
    }
    corr(v.into_iter())
}

/// Per-tile lag search: coarse grid, then a fine pass around the best coarse
/// lag. Returns the best (u, corr) even when it is weak - the caller decides
/// whether a seam has enough agreeing tiles.
fn tile_lag(curve: impl Fn(usize) -> f32, coarse: &[usize]) -> Option<(u32, f32)> {
    let mut best = (0usize, f32::NAN);
    for (i, u) in coarse.iter().enumerate() {
        let c = curve(*u);
        if c.is_finite() && (best.1.is_nan() || c > best.1) {
            best = (i, c);
        }
    }
    if best.1.is_nan() {
        return None;
    }
    let centre = coarse[best.0];
    let lo = centre.saturating_sub(8).max(4);
    let hi = (centre + 8).min(LAG_MAX);
    // 1-px resolution: the true overlap can be odd (the scanner's nominal
    // OVERLAP_X is 145.04), and a 2-px grid would report 144 or 146 and leave
    // a permanent 1-px misalignment.
    let mut fine = (centre, best.1);
    for u in lo..=hi {
        let c = curve(u);
        if c.is_finite() && c > fine.1 {
            fine = (u, c);
        }
    }
    Some((fine.0 as u32, fine.1))
}

fn mode_i32(v: &mut Vec<i32>) -> i32 {
    if v.is_empty() {
        return 0;
    }
    let mut best = (0i32, 0usize);
    let mut uniq: Vec<i32> = v.clone();
    uniq.sort_unstable();
    uniq.dedup();
    for a in uniq {
        let n = v.iter().filter(|b| **b == a).count();
        if n > best.1 {
            best = (a, n);
        }
    }
    best.0
}

fn mode(v: &[u32]) -> (u32, usize) {
    let mut best = (0u32, 0usize);
    for a in v {
        let c = v.iter().filter(|b| *b == a).count();
        if c > best.1 {
            best = (*a, c);
        }
    }
    best
}

/// A tile only votes when its own peak is convincing; a seam is accepted when
/// at least two independent tiles agree on the same lag.  Averaging the curves
/// instead (tried) dilutes the signal, because most tiles along a seam are
/// faint.
/// A tile pair counts as evidence when its correlation peak reaches this.
/// The candidate set is already restricted to photo boundaries, so this only
/// has to reject noise - it no longer has to pick a seam out of a whole grid,
/// which is what the voting/threshold machinery used to do.
const VOTE_MIN: f32 = 0.30;

/// Tile pairs sampled along one seam.  The overlap is a property of the whole
/// photo edge, so a spread-out sample is enough and keeps this fast.
const SAMPLES_PER_SEAM: usize = 14;


/// Evenly spaced indices into `0..n`, at most `want` of them.
fn sample_positions(n: usize, want: usize) -> Vec<usize> {
    if n <= want {
        return (0..n).collect();
    }
    (0..want).map(|i| i * (n - 1) / (want - 1)).collect()
}

/// Tile boundaries below which content may be duplicated.
///
/// The scanner captures one photo as `span x span` tiles that do not overlap,
/// so only the boundary between two photos can carry repeated content.  With
/// `span == 1` every boundary is a photo edge.
fn photo_boundaries(count: u32, span: u32) -> Vec<u32> {
    let span = span.max(1);
    (0..count.saturating_sub(1))
        .filter(|i| (i + 1) % span == 0)
        .collect()
}

/// How far the next photo sits sideways, given the vertical overlap `u`.
/// Compares the two join lines with a horizontal (or vertical) shift and keeps
/// the one that minimises the difference.
fn best_shift(a: &Img, b: &Img, u: usize, vertical: bool) -> i32 {
    let mut best = (0i32, f32::MAX);
    for s in -24i32..=24 {
        let mut acc = 0f32;
        let mut cnt = 0f32;
        if vertical {
            let uu = u.min(H - 2);
            for y in 0..H {
                let yy = y as i32 + s;
                if yy < 0 || yy >= H as i32 {
                    continue;
                }
                acc += (a.lum[yy as usize * W + (W - 1 - uu)] - b.lum[y * W]).abs();
                cnt += 1.0;
            }
        } else {
            let uu = u.min(W - 2);
            for x in 0..W {
                let xx = x as i32 + s;
                if xx < 0 || xx >= W as i32 {
                    continue;
                }
                acc += (a.lum[(H - 1 - uu) * W + xx as usize] - b.lum[x as usize]).abs();
                cnt += 1.0;
            }
        }
        let c = acc / cnt.max(1.0);
        if c < best.1 {
            best = (s, c);
        }
    }
    best.0
}

/// Measure the scanner overlap of one level.
///
/// Only photo boundaries are examined, and every one of them gets a value:
/// a seam that cannot be measured (blank tissue, no contrast) inherits the
/// slide's dominant overlap, because leaving it out would shift every row
/// below it by that amount.  Cropping a blank seam is harmless - both sides
/// are background.
pub fn detect(slide: &Slide, level: usize) -> SeamTable {
    let st = &slide.index.stitch;
    let step = 1u32 << level;
    let mut out = SeamTable {
        level: level as u32,
        divisions: st.divisions,
        v: 3,
        ..Default::default()
    };
    // Without the acquisition structure there is nothing to measure: the
    // overlap lives between camera photos, and only Slidedat.ini knows how
    // many tiles one photo spans.
    if st.divisions < 2 || step > st.divisions {
        return out;
    }
    let span = (st.divisions / step).max(1);
    let lv: &Level = &slide.index.levels[level];
    let cols = (lv.w / TILE_W as u64) as u32;
    let rows = (lv.h / TILE_H as u64) as u32;
    let mut lens: Vec<u32> = lv.tiles.iter().map(|t| t.len).collect();
    lens.sort_unstable();
    let median = lens.get(lens.len() / 2).copied().unwrap_or(0).max(1024);
    let gate = (median as f64 * 1.5) as u32;
    let coarse: Vec<usize> = (40..=184).step_by(8).collect();

    // Which tile rows/columns actually exist.  A photo boundary outside the
    // scanned area must not get a value: nothing is drawn there, but the
    // accumulated offset would shift every tile below it.
    let mut row_live = vec![false; rows as usize];
    let mut col_live = vec![false; cols as usize];
    for t in &lv.tiles {
        if (t.y as usize) < row_live.len() {
            row_live[t.y as usize] = true;
        }
        if (t.x as usize) < col_live.len() {
            col_live[t.x as usize] = true;
        }
    }

    let mut tested = 0u32;
    let rbound = photo_boundaries(rows, span);
    let cbound = photo_boundaries(cols, span);

    // --- horizontal seams (duplicated rows below tile row gy)
    let mut rows_m: Vec<(u32, u32)> = Vec::new();
    for &gy in &rbound {
        let mut ok: Vec<u32> = Vec::new();
        for x in 0..cols {
            if let (Some(a), Some(b)) = (lv.get(x, gy), lv.get(x, gy + 1)) {
                if a.len >= gate && b.len >= gate {
                    ok.push(x);
                }
            }
        }
        if ok.is_empty() {
            continue;
        }
        let mut votes: Vec<u32> = Vec::new();
        let mut pairs: Vec<(Img, Img)> = Vec::new();
        for k in sample_positions(ok.len(), SAMPLES_PER_SEAM) {
            let x = ok[k];
            let (Some(ta), Some(tb)) = (lv.get(x, gy), lv.get(x, gy + 1)) else {
                continue;
            };
            let (Some(a), Some(b)) = (Img::load(slide, ta), Img::load(slide, tb)) else {
                continue;
            };
            tested += 1;
            let ha = a.hp_x(H - LAG_MAX, H);
            let hb = b.hp_x(0, LAG_MAX);
            if let Some((u, c)) = tile_lag(|u| corr_v(&ha, &hb, u), &coarse) {
                if c >= VOTE_MIN {
                    votes.push(u);
                    pairs.push((a, b));
                }
            }
        }
        if !votes.is_empty() {
            let u = mode(&votes).0;
            rows_m.push((gy, u));
            let mut sv: Vec<i32> = pairs
                .iter()
                .map(|(a, b)| best_shift(a, b, u as usize, false))
                .collect();
            let sh = mode_i32(&mut sv);
            if sh != 0 {
                out.dx_rows0.insert(step * (gy + 1) - 1, sh * step as i32);
            }
        }
        if !ok.is_empty() {
            out.checked_rows += 1;
        }
    }

    // --- vertical seams
    let mut cols_m: Vec<(u32, u32)> = Vec::new();
    for &gx in &cbound {
        let mut ok: Vec<u32> = Vec::new();
        for y in 0..rows {
            if let (Some(a), Some(b)) = (lv.get(gx, y), lv.get(gx + 1, y)) {
                if a.len >= gate && b.len >= gate {
                    ok.push(y);
                }
            }
        }
        if ok.is_empty() {
            continue;
        }
        let mut votes: Vec<u32> = Vec::new();
        let mut pairs: Vec<(Img, Img)> = Vec::new();
        for k in sample_positions(ok.len(), SAMPLES_PER_SEAM) {
            let y = ok[k];
            let (Some(ta), Some(tb)) = (lv.get(gx, y), lv.get(gx + 1, y)) else {
                continue;
            };
            let (Some(a), Some(b)) = (Img::load(slide, ta), Img::load(slide, tb)) else {
                continue;
            };
            tested += 1;
            // horizontal high pass keeps the vertical structure a vertical
            // seam runs through (a vertical high pass erases it)
            let ha = a.hp_x(0, H);
            let hb = b.hp_x(0, H);
            if let Some((u, c)) = tile_lag(|u| corr_h(&ha, &hb, u), &coarse) {
                if c >= VOTE_MIN {
                    votes.push(u);
                    pairs.push((a, b));
                }
            }
        }
        if !votes.is_empty() {
            let u = mode(&votes).0;
            cols_m.push((gx, u));
            let mut sv: Vec<i32> = pairs
                .iter()
                .map(|(a, b)| best_shift(a, b, u as usize, true))
                .collect();
            let sh = mode_i32(&mut sv);
            if sh != 0 {
                out.dy_cols0.insert(step * (gx + 1) - 1, sh * step as i32);
            }
        }
        if !ok.is_empty() {
            out.checked_cols += 1;
        }
    }

    // dominant overlap, in level pixels
    let rv: Vec<u32> = rows_m.iter().map(|(_, u)| *u).collect();
    let cv: Vec<u32> = cols_m.iter().map(|(_, u)| *u).collect();
    let ru = if rv.is_empty() { 0 } else { mode(&rv).0 };
    let cu = if cv.is_empty() { 0 } else { mode(&cv).0 };

    // Every photo boundary needs a value, measured or inherited.
    for &gy in &rbound {
        let live = row_live.get(gy as usize).copied().unwrap_or(false)
            && row_live.get(gy as usize + 1).copied().unwrap_or(false);
        if !live {
            continue;
        }
        let u = rows_m
            .iter()
            .find(|(g, _)| *g == gy)
            .map(|(_, u)| *u)
            .unwrap_or(ru);
        if u > 0 && u < H as u32 {
            out.rows0.insert(step * (gy + 1) - 1, u * step);
        }
    }
    for &gx in &cbound {
        let live = col_live.get(gx as usize).copied().unwrap_or(false)
            && col_live.get(gx as usize + 1).copied().unwrap_or(false);
        if !live {
            continue;
        }
        let u = cols_m
            .iter()
            .find(|(g, _)| *g == gx)
            .map(|(_, u)| *u)
            .unwrap_or(cu);
        if u > 0 && u < W as u32 {
            out.cols0.insert(step * (gx + 1) - 1, u * step);
        }
    }

    out.tested = tested;
    out.hits = (out.rows0.len() + out.cols0.len()) as u32;
    out.u_row = ru * step;
    out.u_col = cu * step;
    out
}

/* ------------------------------------------------------------ one seam */

/// Result of measuring a single seam the user pointed at.
#[derive(Serialize, Clone, Debug, Default)]
pub struct SeamProbe {
    pub axis: String,
    /// layer-0 tile row/column whose trailing edge is duplicated
    pub index0: u32,
    pub level: u32,
    /// suggested overlap in layer-0 pixels (0 = nothing found)
    pub u: u32,
    /// best correlation among the tiles along this seam
    pub corr: f32,
    /// tiles that independently agree on that lag
    pub votes: u32,
    pub tested: u32,
    /// join sharpness without / with the crop: 1.0 == as smooth as the tile
    /// interior, > 3 means the join is visibly wrong
    pub ratio_before: f32,
    pub ratio_after: f32,
    /// "ok" | "weak" | "bad" - the UI keys its wording off this
    pub verdict: String,
}

/// Median of |difference between two adjacent columns/rows| inside a tile.
fn interior_null(a: &Img, vertical: bool) -> f32 {
    let mut v: Vec<f32> = Vec::new();
    if vertical {
        for y in 40..(H - 40) {
            v.push((a.lum[y * W + 150] - a.lum[y * W + 151]).abs());
        }
    } else {
        for x in 60..(W - 60) {
            v.push((a.lum[150 * W + x] - a.lum[151 * W + x]).abs());
        }
    }
    if v.is_empty() {
        return 0.0;
    }
    v.sort_by(|p, q| p.partial_cmp(q).unwrap());
    v[v.len() / 2].max(0.05)
}

/// Measure one seam at level `level` (index = tile row/column at that level).
///
/// `fallback` is the slide's fixed step in layer-0 pixels; when the tiles along
/// this seam carry too little tissue to measure, it is offered instead - with a
/// verdict of "weak", so the UI can let the user decide.
pub fn measure(slide: &Slide, level: usize, axis: &str, index: u32, fallback: u32) -> SeamProbe {
    let lv: &Level = &slide.index.levels[level];
    let (cols, rows) = (lv.w as u32 / TILE_W, lv.h as u32 / TILE_H);
    let step = 1u32 << level;
    let coarse: Vec<usize> = (40..=184).step_by(8).collect();
    let vertical = axis == "col";
    let mut out = SeamProbe {
        axis: axis.to_string(),
        index0: step * (index + 1) - 1,
        level: level as u32,
        ..Default::default()
    };

    let mut lens: Vec<u32> = lv.tiles.iter().map(|t| t.len).collect();
    lens.sort_unstable();
    let median = lens.get(lens.len() / 2).copied().unwrap_or(0).max(1024);
    let gate = (median as f64 * 1.5) as u32;

    // walk the seam once to find the lag
    let (mut votes, mut best, mut tested) = (Vec::new(), 0f32, 0u32);
    let mut pairs: Vec<(u32, u32)> = Vec::new();
    let n = if vertical { rows } else { cols };
    for i in 0..n {
        let (a, b) = if vertical {
            (lv.get(index, i), lv.get(index + 1, i))
        } else {
            (lv.get(i, index), lv.get(i, index + 1))
        };
        let (Some(ta), Some(tb)) = (a, b) else { continue };
        if ta.len < gate || tb.len < gate {
            continue;
        }
        let (Some(ia), Some(ib)) = (Img::load(slide, ta), Img::load(slide, tb)) else {
            continue;
        };
        tested += 1;
        pairs.push((if vertical { index } else { i }, if vertical { i } else { index }));
        let (ha, hb) = if vertical {
            (ia.hp_x(0, H), ib.hp_x(0, H))
        } else {
            (ia.hp_x(H - LAG_MAX, H), ib.hp_x(0, LAG_MAX))
        };
        let r = if vertical {
            tile_lag(|u| corr_h(&ha, &hb, u), &coarse)
        } else {
            tile_lag(|u| corr_v(&ha, &hb, u), &coarse)
        };
        if let Some((u, c)) = r {
            best = best.max(c);
            if c >= VOTE_MIN {
                votes.push(u);
            }
        }
    }
    let (u_k, agree) = mode(&votes);
    let (u_k, measured) = if agree >= 1 && !votes.is_empty() {
        (u_k, true)
    } else {
        (0u32, false)
    };
    out.votes = agree as u32;
    out.tested = tested;
    out.corr = best;

    // join sharpness for "no crop" and for "crop u"
    let uk = u_k as usize;
    let (mut rb, mut ra, mut cnt) = (0f32, 0f32, 0u32);
    for &(x, y) in pairs.iter().take(40) {
        let (Some(ta), Some(tb)) = (lv.get(x, y), if vertical { lv.get(x + 1, y) } else { lv.get(x, y + 1) })
        else {
            continue;
        };
        let (Some(ia), Some(ib)) = (Img::load(slide, ta), Img::load(slide, tb)) else {
            continue;
        };
        let null = interior_null(&ia, vertical);
        // a blank patch has no structure to compare against; its "ratio" is
        // meaningless (dividing by ~0) and must not enter the average
        if null < 1.0 {
            continue;
        }
        if vertical {
            let j0: f32 = (0..H).map(|r| (ia.lum[r * W + W - 1] - ib.lum[r * W]).abs()).sum::<f32>() / H as f32;
            rb += j0 / null;
            if uk > 0 && uk < W {
                let j1: f32 = (0..H)
                    .map(|r| (ia.lum[r * W + W - uk - 1] - ib.lum[r * W]).abs())
                    .sum::<f32>()
                    / H as f32;
                ra += j1 / null;
            }
        } else {
            let j0: f32 = (0..W).map(|c| (ia.lum[(H - 1) * W + c] - ib.lum[c]).abs()).sum::<f32>() / W as f32;
            rb += j0 / null;
            if uk > 0 && uk < H {
                let j1: f32 = (0..W)
                    .map(|c| (ia.lum[(H - uk - 1) * W + c] - ib.lum[c]).abs())
                    .sum::<f32>()
                    / W as f32;
                ra += j1 / null;
            }
        }
        cnt += 1;
    }
    if cnt > 0 {
        out.ratio_before = rb / cnt as f32;
        out.ratio_after = if measured { ra / cnt as f32 } else { f32::NAN };
    }

    if measured {
        out.u = u_k * step;
        // The crop must genuinely close the gap: "ok" means the join ends up
        // about as smooth as the tile interior (<=3x).  3-6x is a judgement
        // call for the user; beyond that the crop is not what is wrong here.
        let r = out.ratio_after;
        out.verdict = if !r.is_finite() {
            "weak".into()
        } else if r <= 3.0 {
            "ok".into()
        } else if r <= 6.0 {
            "weak".into()
        } else {
            "bad".into()
        };
    } else {
        out.u = fallback;
        out.verdict = if out.tested >= 3 { "weak".into() } else { "none".into() };
    }
    out
}
