//! Tile-seam (scanner overlap) detection.
//!
//! Some Pannoramic scans capture adjacent tiles with a fixed overlap: the tile
//! pitch in `Index.dat` is the full tile, but the pixels of two neighbouring
//! tiles repeat ~36 um of content.  Rendering them on the nominal grid shows
//! that band twice, and any measurement across the seam comes out that much
//! longer.
//!
//! Detection: for a candidate overlap `u`, A's last `u` rows must equal B's
//! first `u` rows.  We correlate a *high-pass* version of both patches (value
//! minus a running mean) so that merely similar tissue scores ~0 while a
//! re-encoded duplicate of the same pixels scores high.  A hit must also be
//! *sharp* - clearly above the neighbouring lags - otherwise smooth tissue
//! produces false positives at small `u`.
//!
//! The overlap is a property of a photo boundary (the stage advanced too
//! little), so results are voted along the boundary.
//!
//! Nothing here assumes a tile size: every index is computed from the
//! slide's own dimensions, and a tile that does not have the expected pixel
//! size is skipped rather than read with the wrong stride.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::index::{Level, TileRef};
use crate::slide::Slide;

/// A tile pair counts as evidence when its correlation peak reaches this.
/// The candidate set is already restricted to photo boundaries, so this only
/// has to reject noise - it no longer has to pick a seam out of a whole grid,
/// which is what the voting/threshold machinery used to do.
const VOTE_MIN: f32 = 0.30;

/// Tile pairs sampled along one seam.  The overlap is a property of the whole
/// photo edge, so a spread-out sample is enough and keeps this fast.
const SAMPLES_PER_SEAM: usize = 14;

/// Largest overlap looked for, in level pixels.  The search grid below is
/// expressed relative to a 253-px tile, so a tile of that height gets exactly
/// the grid the detector was tuned on.
const LAG_MAX_REF: usize = 200;
const TILE_H_REF: usize = 253;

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
    /// keys the user added by hand (shown with a different tag, auditable)
    #[serde(default)]
    pub manual_rows0: Vec<u32>,
    #[serde(default)]
    pub manual_cols0: Vec<u32>,
    #[serde(default)]
    pub tested: u32,
    #[serde(default)]
    pub hits: u32,
    /// most common overlap in layer-0 pixels (the scanner's fixed step)
    #[serde(default)]
    pub u_row: u32,
    #[serde(default)]
    pub u_col: u32,
    /// the level that was actually measured, for the UI
    #[serde(default)]
    pub level: u32,
    /// `CameraImageDivisionsPerSide` of this scan: a photo spans this many
    /// tiles, and only its edges can overlap.  0 = unknown (no structure).
    #[serde(default)]
    pub divisions: u32,
    /// The user cleared the correction for this slide: an explicit "do not
    /// correct", which also stops the automatic analysis from running again.
    #[serde(default)]
    pub cleared: bool,
    /// Table layout version.
    #[serde(default)]
    pub v: u32,
}

impl SeamTable {
    pub fn is_empty(&self) -> bool {
        self.rows0.is_empty() && self.cols0.is_empty()
    }
}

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
    /// "ok" | "weak" | "bad" | "none" - the UI keys its wording off this
    pub verdict: String,
}

struct Img {
    lum: Vec<f32>,
    w: usize,
    h: usize,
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
        Img { lum, w, h }
    }

    /// Decode a tile. `None` unless it has exactly the expected pixel size:
    /// everything below indexes with that stride.
    fn load(slide: &Slide, t: &TileRef, w: usize, h: usize) -> Option<Img> {
        let bytes = slide.read_tile(t)?;
        let img = image::load_from_memory(&bytes).ok()?.to_rgba8();
        if img.width() as usize != w || img.height() as usize != h || w < 16 || h < 16 {
            return None;
        }
        Some(Img::new(&img))
    }

    /// Value minus the running mean over 9 columns, rows [y0, y1).
    fn hp_x(&self, y0: usize, y1: usize) -> Vec<f32> {
        let w = self.w;
        let y1 = y1.min(self.h);
        let n = y1.saturating_sub(y0);
        let mut out = vec![0f32; n * w];
        let r = 4usize;
        let mut pre = vec![0f32; w + 1];
        for (dy, y) in (y0..y1).enumerate() {
            let row = &self.lum[y * w..y * w + w];
            for x in 0..w {
                pre[x + 1] = pre[x] + row[x];
            }
            for x in 0..w {
                let lo = x.saturating_sub(r);
                let hi = (x + r).min(w - 1);
                let mean = (pre[hi + 1] - pre[lo]) / (hi - lo + 1) as f32;
                out[dy * w + x] = row[x] - mean;
            }
        }
        out
    }
}

/// Pearson correlation of the pairs; NaN when there is too little or it is degenerate.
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

/// The largest overlap that can be looked for in a tile of this size.
fn lag_max(w: usize, h: usize) -> usize {
    LAG_MAX_REF.min(w.saturating_sub(8)).min(h.saturating_sub(8)).max(16)
}

/// Coarse lag grid to search; `fine_search` then refines around the best.
fn coarse_grid(h: usize, lag_max: usize) -> Vec<usize> {
    let lo = (h * 40 / TILE_H_REF).max(4).min(lag_max);
    let hi = (h * 184 / TILE_H_REF).max(lo + 8).min(lag_max);
    (lo..=hi).step_by(8).collect()
}

/// `ha` holds the last `lag_max` rows of A, `hb` the first `lag_max` rows of B.
fn corr_v(ha: &[f32], hb: &[f32], u: usize, w: usize, lag_max: usize) -> f32 {
    let u = u.min(hb.len() / w.max(1)).min(lag_max);
    if u == 0 {
        return f32::NAN;
    }
    let base = (lag_max - u) * w;
    let mut v = Vec::with_capacity((u / 2) * w);
    for y in (0..u).step_by(2) {
        for x in 0..w {
            v.push((ha[base + y * w + x], hb[y * w + x]));
        }
    }
    corr(v.into_iter())
}

/// `ha`/`hb` are full-height vertical high passes; column strips are compared.
fn corr_h(ha: &[f32], hb: &[f32], u: usize, w: usize, h: usize) -> f32 {
    let u = u.min(w.saturating_sub(1));
    if u == 0 {
        return f32::NAN;
    }
    let mut v = Vec::with_capacity(u * h / 2);
    for y in (0..h).step_by(2) {
        for x in 0..u {
            v.push((ha[y * w + (w - u + x)], hb[y * w + x]));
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
    let hi = centre + 8;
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

/// Evenly spaced indices into `0..n`, at most `want` of them.
fn sample_positions(n: usize, want: usize) -> Vec<usize> {
    if n <= want {
        return (0..n).collect();
    }
    if want <= 1 {
        return vec![0];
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

/// Measure the scanner overlap of one level.
///
/// Only photo boundaries are examined, and every one of them gets a value:
/// a seam that cannot be measured (blank tissue, no contrast) inherits the
/// slide's dominant overlap, because leaving it out would shift every row
/// below it by that amount.  Cropping a blank seam is harmless - both sides
/// are background.
pub fn detect(slide: &Slide, level: usize) -> Result<SeamTable, String> {
    let st = &slide.index.stitch;
    let lv: &Level = slide
        .index
        .levels
        .get(level)
        .ok_or_else(|| format!("层级越界: {level}（这张切片只有 {} 级）", slide.index.levels.len()))?;
    let (w, h) = (slide.index.tile_w as usize, slide.index.tile_h as usize);
    let step = 1u32 << level;
    let lag_max = lag_max(w, h);
    let coarse = coarse_grid(h, lag_max);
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
        return Ok(out);
    }
    let span = (st.divisions / step).max(1);
    let cols = (lv.w / w as u64) as u32;
    let rows = (lv.h / h as u64) as u32;
    let mut lens: Vec<u32> = lv.tiles.iter().map(|t| t.len).collect();
    lens.sort_unstable();
    let median = lens.get(lens.len() / 2).copied().unwrap_or(0).max(1024);
    let gate = (median as f64 * 1.5) as u32;

    // Which tile rows/columns actually exist.  A photo boundary outside the
    // scanned area must not get a value: nothing is drawn there, but the
    // accumulated offset would shift every tile below it.
    let mut row_live = vec![false; rows as usize];
    let mut col_live = vec![false; cols as usize];
    for t in &lv.tiles {
        if let Some(flag) = row_live.get_mut(t.y as usize) {
            *flag = true;
        }
        if let Some(flag) = col_live.get_mut(t.x as usize) {
            *flag = true;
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
        for k in sample_positions(ok.len(), SAMPLES_PER_SEAM) {
            let x = ok[k];
            let (Some(ta), Some(tb)) = (lv.get(x, gy), lv.get(x, gy + 1)) else {
                continue;
            };
            let (Some(a), Some(b)) = (Img::load(slide, ta, w, h), Img::load(slide, tb, w, h)) else {
                continue;
            };
            tested += 1;
            let ha = a.hp_x(h - lag_max, h);
            let hb = b.hp_x(0, lag_max);
            if let Some((u, c)) = tile_lag(|u| corr_v(&ha, &hb, u, w, lag_max), &coarse) {
                if c >= VOTE_MIN {
                    votes.push(u);
                }
            }
        }
        if !votes.is_empty() {
            rows_m.push((gy, mode(&votes).0));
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
        for k in sample_positions(ok.len(), SAMPLES_PER_SEAM) {
            let y = ok[k];
            let (Some(ta), Some(tb)) = (lv.get(gx, y), lv.get(gx + 1, y)) else {
                continue;
            };
            let (Some(a), Some(b)) = (Img::load(slide, ta, w, h), Img::load(slide, tb, w, h)) else {
                continue;
            };
            tested += 1;
            // horizontal high pass keeps the vertical structure a vertical
            // seam runs through (a vertical high pass erases it)
            let ha = a.hp_x(0, h);
            let hb = b.hp_x(0, h);
            if let Some((u, c)) = tile_lag(|u| corr_h(&ha, &hb, u, w, h), &coarse) {
                if c >= VOTE_MIN {
                    votes.push(u);
                }
            }
        }
        if !votes.is_empty() {
            cols_m.push((gx, mode(&votes).0));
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
        if u > 0 && (u as usize) < h {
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
        if u > 0 && (u as usize) < w {
            out.cols0.insert(step * (gx + 1) - 1, u * step);
        }
    }

    out.tested = tested;
    out.hits = (out.rows0.len() + out.cols0.len()) as u32;
    out.u_row = ru * step;
    out.u_col = cu * step;
    Ok(out)
}

/* ------------------------------------------------------------ one seam */

/// Median of |difference between two adjacent columns/rows| inside a tile.
fn interior_null(a: &Img, vertical: bool) -> f32 {
    let (w, h) = (a.w, a.h);
    if w < 4 || h < 4 {
        return 0.0;
    }
    let mut v: Vec<f32> = Vec::new();
    if vertical {
        // two neighbouring columns, sampled down the middle of the tile
        let x = (w * 150 / 303).min(w - 2);
        for y in 40..h.saturating_sub(40) {
            v.push((a.lum[y * w + x] - a.lum[y * w + x + 1]).abs());
        }
    } else {
        // two neighbouring rows, sampled across the middle of the tile
        let y = (h * 150 / 253).min(h - 2);
        for x in 60..w.saturating_sub(60) {
            v.push((a.lum[y * w + x] - a.lum[(y + 1) * w + x]).abs());
        }
    }
    if v.is_empty() {
        return 0.0;
    }
    v.sort_by(|p, q| p.partial_cmp(q).unwrap_or(std::cmp::Ordering::Equal));
    v[v.len() / 2].max(0.05)
}

/// Measure one seam at level `level` (index = tile row/column at that level).
///
/// `fallback` is the slide's fixed step in layer-0 pixels; when the tiles along
/// this seam carry too little tissue to measure, it is offered instead - with a
/// verdict of "weak", so the UI can let the user decide.
pub fn measure(
    slide: &Slide,
    level: usize,
    axis: &str,
    index: u32,
    fallback: u32,
) -> Result<SeamProbe, String> {
    let lv: &Level = slide
        .index
        .levels
        .get(level)
        .ok_or_else(|| format!("层级越界: {level}（这张切片只有 {} 级）", slide.index.levels.len()))?;
    let (w, h) = (slide.index.tile_w as usize, slide.index.tile_h as usize);
    let (cols, rows) = ((lv.w / w as u64) as u32, (lv.h / h as u64) as u32);
    let step = 1u32 << level;
    let lag_max = lag_max(w, h);
    let coarse = coarse_grid(h, lag_max);
    let vertical = axis == "col";
    let index = index.min(u32::MAX - 1);
    let mut out = SeamProbe {
        axis: axis.to_string(),
        index0: step.saturating_mul(index + 1).saturating_sub(1),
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
        let (Some(ia), Some(ib)) = (Img::load(slide, ta, w, h), Img::load(slide, tb, w, h)) else {
            continue;
        };
        tested += 1;
        pairs.push((if vertical { index } else { i }, if vertical { i } else { index }));
        let (ha, hb) = if vertical {
            (ia.hp_x(0, h), ib.hp_x(0, h))
        } else {
            (ia.hp_x(h - lag_max, h), ib.hp_x(0, lag_max))
        };
        let r = if vertical {
            tile_lag(|u| corr_h(&ha, &hb, u, w, h), &coarse)
        } else {
            tile_lag(|u| corr_v(&ha, &hb, u, w, lag_max), &coarse)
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
        let (Some(ta), Some(tb)) = (
            lv.get(x, y),
            if vertical { lv.get(x + 1, y) } else { lv.get(x, y + 1) },
        ) else {
            continue;
        };
        let (Some(ia), Some(ib)) = (Img::load(slide, ta, w, h), Img::load(slide, tb, w, h)) else {
            continue;
        };
        let null = interior_null(&ia, vertical);
        // a blank patch has no structure to compare against; its "ratio" is
        // meaningless (dividing by ~0) and must not enter the average
        if null < 1.0 {
            continue;
        }
        if vertical {
            let j0: f32 = (0..h).map(|r| (ia.lum[r * w + w - 1] - ib.lum[r * w]).abs()).sum::<f32>() / h as f32;
            rb += j0 / null;
            if uk > 0 && uk < w {
                let j1: f32 = (0..h)
                    .map(|r| (ia.lum[r * w + w - uk - 1] - ib.lum[r * w]).abs())
                    .sum::<f32>()
                    / h as f32;
                ra += j1 / null;
            }
        } else {
            let j0: f32 = (0..w).map(|c| (ia.lum[(h - 1) * w + c] - ib.lum[c]).abs()).sum::<f32>() / w as f32;
            rb += j0 / null;
            if uk > 0 && uk < h {
                let j1: f32 = (0..w)
                    .map(|c| (ia.lum[(h - uk - 1) * w + c] - ib.lum[c]).abs())
                    .sum::<f32>()
                    / w as f32;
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
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::index::testdata::{TempDir, synthetic_scan};
    use crate::slide::Slide;

    use std::fs;

    #[test]
    fn photo_boundaries_fall_every_span_tiles() {
        assert_eq!(photo_boundaries(13, 8), vec![7]);
        // the edge below the last row has no tile under it, so it is not a boundary
        assert_eq!(photo_boundaries(40, 8), vec![7, 15, 23, 31]);
        assert_eq!(photo_boundaries(8, 8), Vec::<u32>::new(), "no boundary after the last row");
        assert_eq!(photo_boundaries(5, 1), vec![0, 1, 2, 3]);
        assert!(photo_boundaries(0, 8).is_empty());
        assert_eq!(photo_boundaries(5, 0), vec![0, 1, 2, 3], "span 0 means every boundary");
    }

    #[test]
    fn samples_are_spread_over_the_seam_and_never_divide_by_zero() {
        assert_eq!(sample_positions(3, 14), vec![0, 1, 2]);
        assert_eq!(sample_positions(14, 14), (0..14).collect::<Vec<_>>());
        assert_eq!(sample_positions(100, 5), vec![0, 24, 49, 74, 99]);
        assert_eq!(sample_positions(100, 1), vec![0]);
        assert!(sample_positions(0, 14).is_empty());
        // first and last are always included
        let s = sample_positions(542, 14);
        assert_eq!((*s.first().unwrap(), *s.last().unwrap()), (0, 541));
        assert!(s.windows(2).all(|w| w[0] < w[1]), "strictly increasing");
    }

    #[test]
    fn mode_returns_the_first_most_common_value() {
        assert_eq!(mode(&[3, 5, 3, 7, 5]), (3, 2));
        assert_eq!(mode(&[132, 132, 134]), (132, 2));
        assert_eq!(mode(&[]), (0, 0));
    }

    #[test]
    fn search_grid_is_unchanged_for_the_reference_tile() {
        let lag = lag_max(303, 253);
        assert_eq!(lag, 200);
        let grid = coarse_grid(253, lag);
        assert_eq!(grid.first(), Some(&40));
        assert_eq!(grid.last(), Some(&184));
        assert_eq!(grid.len(), 19);
        assert!(grid.windows(2).all(|w| w[1] - w[0] == 8));
    }

    #[test]
    fn search_grid_stays_inside_smaller_tiles() {
        for (w, h) in [(64, 64), (100, 100), (303, 60), (40, 253), (16, 16)] {
            let lag = lag_max(w, h);
            assert!(lag >= 16);
            assert!(lag + 8 <= h || h < 24, "lag {lag} fits tile height {h}");
            let grid = coarse_grid(h, lag);
            assert!(grid.iter().all(|u| *u + 8 <= lag + 8 && *u >= 4), "{w}x{h}: {grid:?}");
            assert!(*grid.last().unwrap() <= lag, "{w}x{h}: {grid:?}");
        }
        assert_eq!(lag_max(303, 100), 92);
    }

    #[test]
    fn correlation_is_one_for_identical_signals_and_nan_when_meaningless() {
        let same = || (0..4000).map(|i| {
            let x = (i as f32) * 0.013;
            (x.sin(), x.sin())
        });
        let c = corr(same());
        assert!((c - 1.0).abs() < 1e-4, "{c}");

        let shifted = || (0..4000).map(|i| {
            let x = (i as f32) * 0.013;
            (x.sin(), x.cos())
        });
        assert!(corr(shifted()).abs() < 0.02);

        assert!(corr(std::iter::repeat((0.5, 0.5)).take(2000)).is_nan(), "no variance");
        assert!(corr((0..100).map(|i| (i as f32, i as f32))).is_nan(), "too few pairs");
    }

    #[test]
    fn strip_correlations_refuse_what_they_cannot_index() {
        let (w, lag) = (64usize, 64usize);
        // a value per row: any horizontal window of the strip sees the same data
        let strip: Vec<f32> = (0..lag * w).map(|i| (i / w * 3 % 8) as f32).collect();
        assert!((corr_v(&strip, &strip, 500, w, lag) - 1.0).abs() < 1e-5, "u is clamped to the buffer");
        assert!((corr_h(&strip, &strip, 500, w, lag) - 1.0).abs() < 1e-5);
        assert!(corr_v(&strip, &strip, 0, w, lag).is_nan(), "nothing to compare");
        assert!(corr_h(&strip, &strip, 0, w, lag).is_nan());
    }

    #[test]
    fn fine_search_refines_to_single_pixels() {
        // a synthetic peak at an odd lag
        let curve = |u: usize| 1.0 / (1.0 + ((u as f32) - 67.0).abs());
        let grid = coarse_grid(253, 200);
        let (u, c) = tile_lag(curve, &grid).expect("finite curve");
        assert_eq!(u, 67);
        assert!((c - 1.0).abs() < 1e-6);
        assert!(tile_lag(|_| f32::NAN, &grid).is_none(), "nothing measurable");
    }

    // The three tests below run on a scan built from real JPEG tiles (see
    // `index::testdata`), so the detector is exercised end to end without any
    // private data.

    #[test]
    fn finds_a_duplicated_photo_boundary_whatever_the_tile_size() {
        for (tw, th, overlap) in [(303u32, 253u32, 133u32), (256, 256, 64), (200, 160, 41)] {
            let dir = TempDir::new();
            synthetic_scan(&dir.0, tw, th, overlap);
            let slide = Slide::open(&dir.0).expect("open the synthetic slide");
            assert_eq!((slide.index.tile_w, slide.index.tile_h), (tw, th), "size read from the tiles");

            let table = detect(&slide, 0).expect("detect");
            let probe = measure(&slide, 0, "col", 87, 0).expect("measure by hand");
            assert_eq!(
                table.cols0.get(&87).copied(),
                Some(overlap),
                "{tw}x{th} tiles, overlap {overlap}: cols0 = {:?}, tested {}, by hand u {} corr {:.3} votes {}",
                table.cols0,
                table.tested,
                probe.u,
                probe.corr,
                probe.votes
            );
            assert!(table.rows0.is_empty(), "the rows were not duplicated");
            assert_eq!(table.hits, 1);
            assert_eq!(table.u_col, overlap);
            assert_eq!(table.divisions, 8);
        }
    }

    #[test]
    fn a_scan_without_photo_structure_has_nothing_to_measure() {
        let dir = TempDir::new();
        synthetic_scan(&dir.0, 303, 253, 133);
        // the camera structure is unknown: nothing is examined, nothing is cropped
        fs::write(dir.0.join("Slidedat.ini"), "[GENERAL]\nIMAGENUMBER_X = 296\n").expect("write ini");
        let slide = Slide::open(&dir.0).expect("open");
        let table = detect(&slide, 0).expect("detect");
        assert!(table.cols0.is_empty());
        assert_eq!(table.divisions, 0);
    }

    #[test]
    fn a_level_the_slide_does_not_have_is_an_error_not_a_crash() {
        let dir = TempDir::new();
        synthetic_scan(&dir.0, 303, 253, 133);
        let slide = Slide::open(&dir.0).expect("open");
        assert!(detect(&slide, 1).unwrap_err().contains("层级越界"));
        assert!(detect(&slide, 40).is_err());
        assert!(measure(&slide, 40, "col", 87, 0).is_err());
        // an index far outside the slide simply finds nothing to measure
        let probe = measure(&slide, 0, "col", 9_000_000, 0).expect("measure");
        assert_eq!(probe.u, 0);
        assert_eq!(probe.verdict, "none");
    }

    #[test]
    fn measuring_the_boundary_by_hand_agrees_with_the_detection() {
        let dir = TempDir::new();
        synthetic_scan(&dir.0, 303, 253, 133);
        let slide = Slide::open(&dir.0).expect("open");
        let probe = measure(&slide, 0, "col", 87, 0).expect("measure");
        assert_eq!(probe.u, 133);
        assert_eq!(probe.index0, 87);
        assert_eq!(probe.votes, 3, "every tile pair along the seam agrees");
        // well clear of the acceptance threshold, not an arbitrary 0.9
        assert!(probe.corr > 2.0 * VOTE_MIN, "correlation {}", probe.corr);
        assert_eq!(probe.verdict, "ok", "the cropped join is as smooth as the tile interior");
    }
}
