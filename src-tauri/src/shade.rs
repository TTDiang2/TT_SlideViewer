//! Per-tile exposure alignment.
//!
//! The scanner has flat-field correction disabled, so every captured frame
//! carries its own brightness bias.  Rendered on the tile grid this shows up as
//! a faint "grid" of brightness steps - the other half of what the user sees at
//! the tile boundaries, independent of any duplicated content.
//!
//! Measurement: for two adjacent tiles, the mean of A's last column and B's
//! first column differ by (bias_A - bias_B) plus a small content term.  Content
//! averages out over a full column, so the step is essentially the bias
//! difference.  One step per seam is noisy, so instead of correcting each seam
//! locally we solve the whole grid at once:
//!
//!     minimise  sum over seams w * ((c_A - c_B) - step)^2
//!
//! which is a graph Laplacian least-squares problem (Gauss-Seidel).  Corrections
//! then add up consistently: a tile that is 3 levels bright against its left
//! neighbour and 3 against its right gets one answer, not two.
//!
//! The result is stored per layer-0 tile and averaged down for coarser levels,
//! exactly like the seam table, so one calibration serves every zoom level.


use serde::{Deserialize, Serialize};

use crate::index::{Level, TILE_H, TILE_W};
use crate::seam::SeamTable;
use crate::slide::Slide;

const W: usize = TILE_W as usize;
const H: usize = TILE_H as usize;

/// Per-tile DC offset, in hundredths of a grey level.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct ShadeTable {
    /// level the offsets were measured at (0 = layer 0)
    pub level: u32,
    pub w: u32,
    pub h: u32,
    /// row-major `w * h`, hundredths of a grey level to ADD to the tile
    pub off: Vec<i16>,
    /// textured tiles that contributed
    pub tiles: u32,
    /// seams used
    pub edges: u32,
    /// p95 |step| across seams before / after correction, grey levels
    pub spread_before: f32,
    pub spread_after: f32,
}

impl ShadeTable {
    pub fn is_empty(&self) -> bool {
        self.off.is_empty() || self.tiles == 0
    }
}

/// Boundary means of one tile, needed for its four seams.
struct Means {
    c0: f32,
    c1: f32,
    r0: f32,
    r1: f32,
}

fn means_of(slide: &Slide, t: &crate::index::TileRef, u_col: usize, u_row: usize) -> Option<Means> {
    let bytes = slide.read_tile(t)?;
    let img = image::load_from_memory(&bytes).ok()?.to_rgba8();
    let (w, h) = (img.width() as usize, img.height() as usize);
    if w != W || h != H {
        return None;
    }
    let lum = |x: usize, y: usize| -> f32 {
        let p = img.get_pixel(x as u32, y as u32).0;
        0.299 * p[0] as f32 + 0.587 * p[1] as f32 + 0.114 * p[2] as f32
    };
    let mut c0 = 0f32;
    let mut c1 = 0f32;
    let mut r0 = 0f32;
    let mut r1 = 0f32;
    for i in 0..H {
        c0 += lum(0, i);
        c1 += lum(W - 1 - u_col.min(W - 2), i);
    }
    for i in 0..W {
        r0 += lum(i, 0);
        r1 += lum(i, H - 1 - u_row.min(H - 2));
    }
    Some(Means {
        c0: c0 / H as f32,
        c1: c1 / H as f32,
        r0: r0 / W as f32,
        r1: r1 / W as f32,
    })
}

fn pct(v: &[f32], q: f32) -> f32 {
    if v.is_empty() {
        return 0.0;
    }
    let mut c = v.to_vec();
    c.sort_by(|a, b| a.total_cmp(b));
    let i = ((c.len() as f32 - 1.0) * q).clamp(0.0, c.len() as f32 - 1.0) as usize;
    c[i]
}

/// Solve the per-tile bias that best explains every seam step.
pub fn calibrate(slide: &Slide, level: usize, seams: Option<&SeamTable>) -> ShadeTable {
    let lv: &Level = &slide.index.levels[level];
    let cols = (lv.w / TILE_W as u64) as usize;
    let rows = (lv.h / TILE_H as u64) as usize;
    let n = cols * rows;
    if n == 0 {
        return ShadeTable::default();
    }
    let mut lens: Vec<u32> = lv.tiles.iter().map(|t| t.len).collect();
    lens.sort_unstable();
    let median = lens.get(lens.len() / 2).copied().unwrap_or(0).max(1024);
    let gate = (median as f64 * 1.5) as u32;
    let step = 1u32 << level;

    // one decode per textured tile
    let mut means: Vec<Option<Means>> = Vec::with_capacity(n);
    means.resize_with(n, || None);
    let mut tiles = 0u32;
    for t in &lv.tiles {
        if t.len < gate {
            continue;
        }
        let (x, y) = (t.x as usize, t.y as usize);
        if x >= cols || y >= rows {
            continue;
        }
        // crop-aware boundaries: when a seam is corrected, the join is not at
        // the very last column but `u` columns in
        let uc = seams
            .and_then(|s| s.cols0.get(&(step * (t.x + 1) - 1)))
            .map(|u0| (*u0 / step) as usize)
            .unwrap_or(0);
        let ur = seams
            .and_then(|s| s.rows0.get(&(step * (t.y + 1) - 1)))
            .map(|u0| (*u0 / step) as usize)
            .unwrap_or(0);
        if let Some(m) = means_of(slide, t, uc, ur) {
            means[y * cols + x] = Some(m);
            tiles += 1;
        }
    }
    if tiles == 0 {
        return ShadeTable::default();
    }

    // adjacency: (neighbour, weight, step) where step = mean_i - mean_j
    let mut edges: Vec<(usize, usize, f32, f32)> = Vec::new();
    let mut dvals: Vec<f32> = Vec::new();
    for y in 0..rows {
        for x in 0..cols {
            let i = y * cols + x;
            let (Some(mi), _) = (&means[i], ()) else { continue };
            if x + 1 < cols {
                if let Some(mj) = &means[i + 1] {
                    let d = mi.c1 - mj.c0;
                    edges.push((i, i + 1, H as f32, d));
                    dvals.push(d);
                }
            }
            if y + 1 < rows {
                if let Some(mj) = &means[i + cols] {
                    let d = mi.r1 - mj.r0;
                    edges.push((i, i + cols, W as f32, d));
                    dvals.push(d);
                }
            }
        }
    }
    let spread_before = pct(&dvals, 0.95);

    if edges.is_empty() {
        return ShadeTable {
            level: level as u32,
            w: cols as u32,
            h: rows as u32,
            off: vec![0; n],
            tiles,
            edges: 0,
            spread_before: 0.0,
            spread_after: 0.0,
        };
    }

    // CSR adjacency, then proper Gauss-Seidel: settle one tile at a time
    // against its already-updated neighbours.  Converges quickly on a grid;
    // the pairwise in-place variant I tried first diverged.
    let mut start = vec![0u32; n + 1];
    // every edge contributes a slot to BOTH endpoints
    for (i, j, _, _) in &edges {
        start[*i + 1] += 1;
        start[*j + 1] += 1;
    }
    for i in 0..n {
        start[i + 1] += start[i];
    }
    let mut nbr = vec![0u32; edges.len() * 2];
    let mut wgt = vec![0f32; edges.len() * 2];
    let mut stp = vec![0f32; edges.len() * 2];
    let mut fill = start.clone();
    for (i, j, w, d) in &edges {
        let a = fill[*i] as usize;
        nbr[a] = *j as u32;
        wgt[a] = *w;
        stp[a] = *d;
        fill[*i] += 1;
        let b = fill[*j] as usize;
        nbr[b] = *i as u32;
        wgt[b] = *w;
        // step is signed A-B, so from j's point of view it is -d
        stp[b] = -*d;
        fill[*j] += 1;
    }
    // Weighted Jacobi. Gauss-Seidel looked cheaper but diverged on this graph
    // (a few weakly connected tiles at the tissue border kept amplifying);
    // Jacobi is unconditionally stable for a Laplacian, just slower.
    if std::env::var("SHADE_DEBUG").is_ok() {
        let mut maxdeg = 0u32;
        let mut badnbr = 0;
        let mut badw = 0;
        let mut selfl = 0;
        for i in 0..n {
            let (lo, hi) = (start[i] as usize, start[i + 1] as usize);
            maxdeg = maxdeg.max((hi - lo) as u32);
            for k in lo..hi {
                if nbr[k] as usize >= n { badnbr += 1; }
                if !(wgt[k] > 0.0) { badw += 1; }
                if nbr[k] as usize == i { selfl += 1; }
            }
        }
        println!("nodes {n} edges {} maxdeg {maxdeg} badnbr {badnbr} badw {badw} selfloops {selfl} sumsq {}",
            edges.len(), start[n] as usize);
    }
    let mut c = vec![0f32; n];
    let mut next = vec![0f32; n];
    for _ in 0..1500 {
        let mut delta = 0f32;
        for i in 0..n {
            let (lo, hi) = (start[i] as usize, start[i + 1] as usize);
            if lo == hi {
                next[i] = c[i];
                continue;
            }
            let (mut num, mut den) = (0f32, 0f32);
            for k in lo..hi {
                num += wgt[k] * (c[nbr[k] as usize] + stp[k]);
                den += wgt[k];
            }
            let want = num / den;
            delta = delta.max((want - c[i]).abs());
            next[i] = want;
        }
        std::mem::swap(&mut c, &mut next);
        if delta < 1e-3 {
            break;
        }
    }

    // gauge: no correction on average (a global shift is invisible anyway)
    let mean: f32 = c.iter().sum::<f32>() / n as f32;
    for v in c.iter_mut() {
        *v -= mean;
    }

    let resid: Vec<f32> = edges
        .iter()
        .map(|(i, j, _, d)| ((c[*i] - c[*j]) - d).abs())
        .collect();
    let spread_after = pct(&resid, 0.95);

    ShadeTable {
        level: level as u32,
        w: cols as u32,
        h: rows as u32,
        off: c
            .iter()
            .map(|v| (v * 100.0).round().clamp(-3000.0, 3000.0) as i16)
            .collect(),
        tiles,
        edges: edges.len() as u32,
        spread_before,
        spread_after,
    }
}
