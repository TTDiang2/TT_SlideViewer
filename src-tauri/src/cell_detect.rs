//! Automatic cell / nuclei detection inside a polygon ROI.
//!
//! Pipeline: Ruifrok & Johnston colour deconvolution (H&E or IHC H-DAB) ->
//! multi-scale separable Gaussian Difference (DoG) blob detection -> adaptive
//! threshold + 8-neighbour local maxima -> greedy O(N) NMS splitting via a
//! spatial grid hash -> optional IHC positive/negative classification.
//!
//! Zero extra dependencies: everything is plain Rust on the RGBA region read
//! from the slide.

use std::collections::HashMap;
use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::slide::Slide;

/* ------------------------------------------------------------------ DTOs */

#[derive(Deserialize, Debug, Clone)]
pub struct CellDetectParams {
    /// "he" (H&E hematoxylin nuclei) | "hdab" (IHC H-DAB positive/negative)
    pub stain: String,
    /// Polygon vertices in layer-0 pixels (>= 3 vertices; rectangles pass 4 corners)
    pub polygon: Vec<[f64; 2]>,
    /// 0.0..=1.0 (default 0.5; higher = lower threshold, detects fainter nuclei)
    pub sensitivity: f64,
    /// Minimum nucleus diameter in micrometres (default 3.5)
    pub min_diameter_um: f64,
    /// Maximum nucleus diameter in micrometres (default 18.0)
    pub max_diameter_um: f64,
    /// 0.0..=1.0 (default 0.5; higher = splits closely touching nuclei more aggressively)
    pub split_strength: f64,
    /// IHC only: 0.0..=1.0 DAB positivity threshold (default 0.35; higher = stricter positive)
    #[serde(default = "default_dab_threshold")]
    pub dab_threshold: f64,
}

fn default_dab_threshold() -> f64 {
    0.35
}

#[derive(Serialize, Debug, Clone)]
pub struct DetectedCell {
    pub x: f64,
    pub y: f64,
    pub radius: f64,
    /// "细胞核" for H&E, or "阳性" / "阴性" for IHC H-DAB
    pub category: String,
    pub score: f32,
}

#[derive(Serialize, Debug, Clone)]
pub struct CellDetectResult {
    pub cells: Vec<DetectedCell>,
    pub total: usize,
    pub positive: usize,
    pub negative: usize,
    pub positive_rate: f64,
    pub area_um2: f64,
    pub density_per_mm2: f64,
    pub level_used: u8,
    pub elapsed_ms: u64,
}

/* ---------------------------------------------------------- stain vectors */

const H_VEC: [f32; 3] = [0.650, 0.704, 0.286];
const E_VEC: [f32; 3] = [0.072, 0.990, 0.105];
const DAB_VEC: [f32; 3] = [0.268, 0.570, 0.776];

fn norm3(v: [f32; 3]) -> [f32; 3] {
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if len > 0.0 {
        [v[0] / len, v[1] / len, v[2] / len]
    } else {
        v
    }
}

fn cross3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

/// Inverse of a 3x3 matrix, or `None` if it is singular.
fn invert3(m: [[f32; 3]; 3]) -> Option<[[f32; 3]; 3]> {
    let a = m[0][0];
    let b = m[0][1];
    let c = m[0][2];
    let d = m[1][0];
    let e = m[1][1];
    let f = m[1][2];
    let g = m[2][0];
    let h = m[2][1];
    let i = m[2][2];
    let det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    if det.abs() < 1e-12 {
        return None;
    }
    let inv_det = 1.0 / det;
    Some([
        [
            (e * i - f * h) * inv_det,
            (c * h - b * i) * inv_det,
            (b * f - c * e) * inv_det,
        ],
        [
            (f * g - d * i) * inv_det,
            (a * i - c * g) * inv_det,
            (c * d - a * f) * inv_det,
        ],
        [
            (d * h - e * g) * inv_det,
            (b * g - a * h) * inv_det,
            (a * e - b * d) * inv_det,
        ],
    ])
}

/// Matrix-vector product for 3x3 * 3.
fn mat_vec3(m: &[[f32; 3]; 3], v: [f32; 3]) -> [f32; 3] {
    [
        m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
        m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
        m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
    ]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StainKind {
    He,
    Hdab,
}

fn parse_stain(s: &str) -> Result<StainKind, String> {
    match s.trim().to_ascii_lowercase().as_str() {
        "he" => Ok(StainKind::He),
        "hdab" => Ok(StainKind::Hdab),
        other => Err(format!("不支持的染色类型: {other}（支持 he / hdab）")),
    }
}

/// Build the inverse colour-deconvolution matrix for the given stain.
///
/// `M` has the three unit stain vectors as rows; optical density satisfies
/// `OD = M^T * c`, so `c = (M^T)^-1 * OD`.
fn stain_inverse(kind: StainKind) -> Result<[[f32; 3]; 3], String> {
    let h = norm3(H_VEC);
    let second = match kind {
        StainKind::He => norm3(E_VEC),
        StainKind::Hdab => norm3(DAB_VEC),
    };
    let residual = norm3(cross3(h, second));
    // transpose: column j is stain vector j, so rows are RGB channels
    let mt = [
        [h[0], second[0], residual[0]],
        [h[1], second[1], residual[1]],
        [h[2], second[2], residual[2]],
    ];
    invert3(mt).ok_or_else(|| "染色矩阵奇异，无法进行颜色解卷积".to_string())
}

/// Optical density channels (first stain, second stain), both clamped >= 0.
///
/// For `He` the first is hematoxylin and the second eosin; for `Hdab` the
/// first is hematoxylin and the second DAB.
fn deconvolve_od(inv: &[[f32; 3]; 3], od: [f32; 3]) -> (f32, f32) {
    let c = mat_vec3(inv, od);
    (c[0].max(0.0), c[1].max(0.0))
}

/// Deconvolve an RGB pixel; returns `(first_stain, second_stain)` with each
/// clamped at >= 0.
#[cfg(test)]
fn deconvolve_rgb(inv: &[[f32; 3]; 3], rgb: [u8; 3]) -> (f32, f32) {
    let od = [
        -((rgb[0].max(1) as f32) / 255.0).ln(),
        -((rgb[1].max(1) as f32) / 255.0).ln(),
        -((rgb[2].max(1) as f32) / 255.0).ln(),
    ];
    deconvolve_od(inv, od)
}

/* ------------------------------------------------------------ geometry */

fn polygon_signed_area(poly: &[[f64; 2]]) -> f64 {
    let n = poly.len();
    if n < 3 {
        return 0.0;
    }
    let mut sum = 0.0f64;
    for i in 0..n {
        let j = (i + 1) % n;
        sum += poly[i][0] * poly[j][1] - poly[j][0] * poly[i][1];
    }
    0.5 * sum
}

/// Rasterize a polygon given in working-pixel coordinates into a boolean mask
/// of size `w * h`, using scanline ray-crossing per row (pixel centres).
fn rasterize_polygon(poly: &[(f64, f64)], w: usize, h: usize) -> Vec<bool> {
    let mut mask = vec![false; w * h];
    let n = poly.len();
    if n < 3 || w == 0 || h == 0 {
        return mask;
    }
    let mut xs: Vec<f64> = Vec::with_capacity(16);
    for y in 0..h {
        let yc = y as f64 + 0.5;
        xs.clear();
        for i in 0..n {
            let (x1, y1) = poly[i];
            let (x2, y2) = poly[(i + 1) % n];
            if (y1 <= yc && y2 > yc) || (y2 <= yc && y1 > yc) {
                let t = (yc - y1) / (y2 - y1);
                xs.push(x1 + t * (x2 - x1));
            }
        }
        xs.sort_by(|a, b| a.total_cmp(b));
        let mut k = 0;
        while k + 1 < xs.len() {
            let xl = xs[k];
            let xr = xs[k + 1];
            if xr >= xl {
                let x_start = ((xl - 0.5).ceil() as i64).max(0);
                let x_end = ((xr - 0.5).floor() as i64).min(w as i64 - 1);
                if x_start <= x_end {
                    let row = y * w;
                    for x in x_start..=x_end {
                        mask[row + x as usize] = true;
                    }
                }
            }
            k += 2;
        }
    }
    mask
}

/* --------------------------------------------------------------- blur */

fn gaussian_kernel(sigma: f32) -> Vec<f32> {
    let radius = (2.5 * sigma).ceil().max(1.0) as i32;
    let mut k = Vec::with_capacity((2 * radius + 1) as usize);
    let inv2s2 = 1.0 / (2.0 * sigma * sigma);
    let mut sum = 0.0f32;
    for i in -radius..=radius {
        let v = (-((i * i) as f32) * inv2s2).exp();
        k.push(v);
        sum += v;
    }
    if sum > 0.0 {
        for v in &mut k {
            *v /= sum;
        }
    }
    k
}

/// Separable Gaussian blur with clamped boundary handling.
fn blur_separable(src: &[f32], w: usize, h: usize, sigma: f32) -> Vec<f32> {
    if w == 0 || h == 0 || src.len() < w * h {
        return Vec::new();
    }
    let kernel = gaussian_kernel(sigma.max(0.05));
    let r = kernel.len() / 2;
    let n = w * h;
    let mut tmp = vec![0.0f32; n];
    // horizontal pass. The index ranges below are all in-bounds by
    // construction.
    for y in 0..h {
        let row = y * w;
        let srow = &src[row..row + w];
        let drow = &mut tmp[row..row + w];
        if w > 2 * r && r > 0 {
            let interior = w - 2 * r;
            unsafe {
                let d = drow.as_mut_ptr().add(r);
                for (ki, &kv) in kernel.iter().enumerate() {
                    let s = srow.as_ptr().add(ki);
                    for i in 0..interior {
                        *d.add(i) += kv * *s.add(i);
                    }
                }
            }
            for x in 0..r {
                drow[x] = border_tap(srow, x as i32 - r as i32, kernel.iter().copied());
            }
            for x in (w - r)..w {
                drow[x] = border_tap(srow, x as i32 - r as i32, kernel.iter().copied());
            }
        } else {
            for x in 0..w {
                drow[x] = border_tap(srow, x as i32 - r as i32, kernel.iter().copied());
            }
        }
    }
    // vertical pass
    let mut out = vec![0.0f32; n];
    let h_i = h as i32;
    for y in 0..h {
        let o = out[y * w..].as_mut_ptr();
        for (ki, &kv) in kernel.iter().enumerate() {
            let sy = (y as i32 + ki as i32 - r as i32).clamp(0, h_i - 1) as usize;
            let srow = &tmp[sy * w..(sy + 1) * w];
            unsafe {
                let s = srow.as_ptr();
                for x in 0..w {
                    *o.add(x) += kv * *s.add(x);
                }
            }
        }
    }
    out
}

#[inline]
fn border_tap<I: Iterator<Item = f32>>(row: &[f32], start: i32, kernel: I) -> f32 {
    let last = row.len() as i32 - 1;
    let mut acc = 0.0f32;
    for (ki, kv) in kernel.enumerate() {
        let sx = (start + ki as i32).clamp(0, last) as usize;
        acc += kv * row[sx];
    }
    acc
}

/* ----------------------------------------------------------- detection */

struct AccCell {
    ix: usize,
    iy: usize,
    radius: f32,
    score: f32,
}

struct Candidate {
    ix: usize,
    iy: usize,
    score: f32,
    radius: f32,
}

/// Run detection on an already-read RGBA region.
///
/// `x0`, `y0` are the layer-0 coordinates of the region's top-left corner,
/// `ds` is the level downsample factor and `eff_mpp` the effective µm/px of the
/// working pixels.  `params.polygon` is in layer-0 coordinates.
fn detect_in_rgba(
    rgba: &[u8],
    rw: usize,
    rh: usize,
    x0: u64,
    y0: u64,
    ds: f64,
    eff_mpp: f64,
    level: u8,
    params: &CellDetectParams,
    area_um2: f64,
) -> Result<CellDetectResult, String> {
    let start = Instant::now();
    let kind = parse_stain(&params.stain)?;
    let inv = stain_inverse(kind)?;
    let n_px = rw * rh;
    if rgba.len() < n_px * 4 {
        return Err("区域像素数据长度不足".to_string());
    }

    // 1. Exact polygon mask in working pixel coordinates.
    let poly_w: Vec<(f64, f64)> = params
        .polygon
        .iter()
        .map(|v| ((v[0] - x0 as f64) / ds, (v[1] - y0 as f64) / ds))
        .collect();
    let mask = rasterize_polygon(&poly_w, rw, rh);

    // 2. Colour deconvolution -> nuclear channel + optional DAB channel.
    let mut od_lut = [0.0f32; 256];
    for (c, slot) in od_lut.iter_mut().enumerate() {
        *slot = -((c.max(1) as f32) / 255.0).ln();
    }
    let mut nuc = vec![0.0f32; n_px];
    let mut dab: Vec<f32> = if kind == StainKind::Hdab {
        vec![0.0f32; n_px]
    } else {
        Vec::new()
    };
    if kind == StainKind::He {
        for (pi, px) in rgba.chunks_exact(4).take(n_px).enumerate() {
            let od = [
                od_lut[px[0] as usize],
                od_lut[px[1] as usize],
                od_lut[px[2] as usize],
            ];
            let (h, _e) = deconvolve_od(&inv, od);
            nuc[pi] = h;
        }
    } else {
        for (pi, px) in rgba.chunks_exact(4).take(n_px).enumerate() {
            let od = [
                od_lut[px[0] as usize],
                od_lut[px[1] as usize],
                od_lut[px[2] as usize],
            ];
            let (h, d) = deconvolve_od(&inv, od);
            dab[pi] = d;
            nuc[pi] = h.max(d * 1.1);
        }
    }

    // 3. Multi-scale DoG blob detection.
    let min_d = if params.min_diameter_um.is_finite() {
        params.min_diameter_um.clamp(1.5, 40.0)
    } else {
        3.5
    };
    let max_d = if params.max_diameter_um.is_finite() {
        params.max_diameter_um.clamp(min_d + 1.0, 60.0)
    } else {
        18.0f64.max(min_d + 1.0)
    };
    let mpp_safe = if eff_mpp.is_finite() && eff_mpp > 1e-6 {
        eff_mpp
    } else {
        0.25
    };
    let r_min = (min_d / (2.0 * mpp_safe)).clamp(1.5, 40.0) as f32;
    let r_max = (max_d / (2.0 * mpp_safe)).clamp(r_min as f64 + 1.0, 60.0) as f32;
    let sigma_lo = (r_min * 0.55).max(1.0f32);
    let sigma_hi = (r_max * 0.42).max(sigma_lo * 1.3);
    let sigmas = [sigma_lo, (sigma_lo * sigma_hi).sqrt(), sigma_hi];

    let sens = if params.sensitivity.is_finite() {
        params.sensitivity.clamp(0.0, 1.0)
    } else {
        0.5
    } as f32;
    let min_od_abs = 0.24 - 0.14 * sens;
    let min_dog_abs = 0.045 - 0.032 * sens;

    // A Gaussian blur is a convex combination, so no pixel can exceed the
    // maximum nuclear OD in the ROI. If even that is below the absolute floor
    // (blank glass), nothing can be detected - skip the expensive blurs.
    let max_nuc = nuc.iter().copied().fold(0.0f32, f32::max);
    if max_nuc < min_od_abs {
        return Ok(CellDetectResult {
            cells: Vec::new(),
            total: 0,
            positive: 0,
            negative: 0,
            positive_rate: 0.0,
            area_um2,
            density_per_mm2: 0.0,
            level_used: level,
            elapsed_ms: start.elapsed().as_millis() as u64,
        });
    }

    let mut best_dog = vec![0.0f32; n_px];
    let mut best_radius = vec![0.0f32; n_px];
    let mut best_od = vec![0.0f32; n_px];
    for &sigma in &sigmas {
        let g1 = blur_separable(&nuc, rw, rh, sigma);
        let g2 = blur_separable(&nuc, rw, rh, sigma * 1.65);
        let radius = sigma * 1.7;
        for i in 0..n_px {
            let dog = (g1[i] - g2[i]).max(0.0);
            if dog > best_dog[i] {
                best_dog[i] = dog;
                best_radius[i] = radius;
                best_od[i] = g1[i];
            }
        }
    }

    // 4. Adaptive threshold.
    let mut positives: Vec<f32> = Vec::new();
    for i in 0..n_px {
        if mask[i] && best_dog[i] > 0.0 {
            positives.push(best_dog[i]);
        }
    }
    let p95 = if positives.is_empty() {
        0.0f32
    } else {
        let idx = (((positives.len() as f64) - 1.0) * 0.95).round() as usize;
        let idx = idx.min(positives.len() - 1);
        positives.select_nth_unstable_by(idx, |a, b| a.total_cmp(b));
        positives[idx]
    };
    let rel_dog = p95 * (0.28 - 0.20 * sens);
    let dog_thresh = min_dog_abs.max(rel_dog);

    // 5. Local maxima inside the mask.
    let mut candidates: Vec<Candidate> = Vec::new();
    if rw >= 3 && rh >= 3 {
        for y in 1..(rh - 1) {
            for x in 1..(rw - 1) {
                let idx = y * rw + x;
                if !mask[idx] {
                    continue;
                }
                let v = best_dog[idx];
                if v < dog_thresh || best_od[idx] < min_od_abs {
                    continue;
                }
                let mut is_peak = true;
                'nbr: for dy in -1i32..=1 {
                    for dx in -1i32..=1 {
                        if dx == 0 && dy == 0 {
                            continue;
                        }
                        let nx = (x as i32 + dx) as usize;
                        let ny = (y as i32 + dy) as usize;
                        let nidx = ny * rw + nx;
                        let nv = best_dog[nidx];
                        if nv > v || (nv == v && nidx < idx) {
                            is_peak = false;
                            break 'nbr;
                        }
                    }
                }
                if is_peak {
                    candidates.push(Candidate {
                        ix: x,
                        iy: y,
                        score: v,
                        radius: best_radius[idx].max(1.0),
                    });
                }
            }
        }
    }
    candidates.sort_by(|a, b| b.score.total_cmp(&a.score));

    // 6. Greedy NMS with spatial grid hash (O(N)).
    let split = if params.split_strength.is_finite() {
        params.split_strength.clamp(0.0, 1.0)
    } else {
        0.5
    } as f32;
    let base = r_min * (1.85 - 0.85 * split);
    let pair_factor = 1.35 - 0.55 * split;
    let max_dist = base.max(1.485 * r_max).max(1.0);
    let cell_size = max_dist as f64;
    let gw = ((rw as f64) / cell_size).ceil() as i64 + 2;
    let gh = ((rh as f64) / cell_size).ceil() as i64 + 2;
    let mut grid: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
    let mut accepted: Vec<AccCell> = Vec::new();
    let max_cells = 10_000usize;
    for cand in candidates {
        if accepted.len() >= max_cells {
            break;
        }
        let gx = (cand.ix as f64 / cell_size).floor() as i64;
        let gy = (cand.iy as f64 / cell_size).floor() as i64;
        let mut suppressed = false;
        'search: for dy in -1i64..=1 {
            let ny = gy + dy;
            if ny < 0 || ny >= gh {
                continue;
            }
            for dx in -1i64..=1 {
                let nx = gx + dx;
                if nx < 0 || nx >= gw {
                    continue;
                }
                if let Some(list) = grid.get(&(nx, ny)) {
                    for &ai in list {
                        let a = &accepted[ai];
                        let ddx = cand.ix as f32 - a.ix as f32;
                        let ddy = cand.iy as f32 - a.iy as f32;
                        let dist2 = ddx * ddx + ddy * ddy;
                        let pair = 0.55 * (cand.radius + a.radius) * pair_factor;
                        let min_d = base.max(pair).min(2.0 * r_max);
                        if dist2 < min_d * min_d {
                            suppressed = true;
                            break 'search;
                        }
                    }
                }
            }
        }
        if suppressed {
            continue;
        }
        let ai = accepted.len();
        accepted.push(AccCell {
            ix: cand.ix,
            iy: cand.iy,
            radius: cand.radius,
            score: cand.score,
        });
        grid.entry((gx, gy)).or_default().push(ai);
    }

    // 7. IHC classification + metrics + back to layer-0 coordinates.
    let dab_threshold = if params.dab_threshold.is_finite() {
        params.dab_threshold.clamp(0.0, 1.0)
    } else {
        0.35
    };
    let dab_cut = (0.08 + 0.50 * dab_threshold) as f32;
    let mut cells = Vec::with_capacity(accepted.len());
    let mut positive = 0usize;
    let mut negative = 0usize;
    for a in &accepted {
        let category = match kind {
            StainKind::He => "细胞核".to_string(),
            StainKind::Hdab => {
                let r = (a.radius * 0.7).max(1.5);
                let r2 = r * r;
                let ri = r.ceil() as i32;
                let mut sum = 0.0f32;
                let mut cnt = 0u32;
                let x_lo = (a.ix as i32 - ri).max(0);
                let x_hi = (a.ix as i32 + ri).min(rw as i32 - 1);
                let y_lo = (a.iy as i32 - ri).max(0);
                let y_hi = (a.iy as i32 + ri).min(rh as i32 - 1);
                for yy in y_lo..=y_hi {
                    let dy = yy - a.iy as i32;
                    for xx in x_lo..=x_hi {
                        let dx = xx - a.ix as i32;
                        if (dx * dx + dy * dy) as f32 <= r2 {
                            sum += dab[yy as usize * rw + xx as usize];
                            cnt += 1;
                        }
                    }
                }
                let mean = if cnt > 0 { sum / cnt as f32 } else { 0.0 };
                if mean >= dab_cut {
                    positive += 1;
                    "阳性".to_string()
                } else {
                    negative += 1;
                    "阴性".to_string()
                }
            }
        };
        cells.push(DetectedCell {
            x: x0 as f64 + (a.ix as f64 + 0.5) * ds,
            y: y0 as f64 + (a.iy as f64 + 0.5) * ds,
            radius: a.radius as f64 * ds,
            category,
            score: a.score,
        });
    }

    let total = cells.len();
    let positive_rate = if total > 0 {
        positive as f64 / total as f64 * 100.0
    } else {
        0.0
    };
    let density_per_mm2 = if area_um2 > 0.0 {
        total as f64 / (area_um2 / 1_000_000.0)
    } else {
        0.0
    };
    Ok(CellDetectResult {
        cells,
        total,
        positive,
        negative,
        positive_rate,
        area_um2,
        density_per_mm2,
        level_used: level,
        elapsed_ms: start.elapsed().as_millis() as u64,
    })
}

/* ------------------------------------------------------------ public API */

/// Detect cell nuclei inside `params.polygon` on `slide`.
pub fn detect_cells(slide: &Slide, params: &CellDetectParams) -> Result<CellDetectResult, String> {
    let start = Instant::now();
    // --- validation & geometry ---
    if params.polygon.len() < 3 {
        return Err("框选多边形至少需要 3 个顶点".to_string());
    }
    for v in &params.polygon {
        if !v[0].is_finite() || !v[1].is_finite() {
            return Err("框选多边形坐标无效".to_string());
        }
    }
    let signed = polygon_signed_area(&params.polygon);
    let area_px2 = signed.abs();
    if !(area_px2 > 1.0) {
        return Err("框选区域面积过小，无法进行自动计数".to_string());
    }
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for v in &params.polygon {
        min_x = min_x.min(v[0]);
        min_y = min_y.min(v[1]);
        max_x = max_x.max(v[0]);
        max_y = max_y.max(v[1]);
    }
    let w0 = slide.w0 as f64;
    let h0 = slide.h0 as f64;
    let cx0 = min_x.clamp(0.0, w0);
    let cy0 = min_y.clamp(0.0, h0);
    let cx1 = max_x.clamp(0.0, w0);
    let cy1 = max_y.clamp(0.0, h0);
    if cx1 - cx0 <= 0.0 || cy1 - cy0 <= 0.0 {
        return Err("框选区域不在切片范围内".to_string());
    }
    let x0 = (cx0.floor() as u64).min(slide.w0.saturating_sub(1));
    let y0 = (cy0.floor() as u64).min(slide.h0.saturating_sub(1));
    let mpp = if slide.mpp_x > 0.0 && slide.mpp_x.is_finite() {
        slide.mpp_x
    } else {
        0.25
    };
    let area_um2 = if slide.mpp_x > 0.0 && slide.mpp_x.is_finite() {
        area_px2 * slide.mpp_x * slide.mpp_x
    } else {
        0.0
    };
    if slide.levels.is_empty() {
        return Err("切片没有可用层级".to_string());
    }

    // --- automatic pyramid level selection ---
    let mut idx = if mpp >= 0.48 {
        0
    } else {
        slide
            .levels
            .iter()
            .position(|lv| {
                let ds = if lv.downsample > 0.0 { lv.downsample } else { 1.0 };
                mpp * ds >= 0.48
            })
            .unwrap_or(slide.levels.len().saturating_sub(1))
    };
    let (x0, y0, rw, rh, ds, eff_mpp, level_used) = loop {
        let lv = &slide.levels[idx];
        let ds = if lv.downsample > 0.0 && lv.downsample.is_finite() {
            lv.downsample
        } else {
            1.0
        };
        let rw = (((cx1 - x0 as f64) / ds).ceil().max(1.0) as u64).max(8);
        let rh = (((cy1 - y0 as f64) / ds).ceil().max(1.0) as u64).max(8);
        if rw.saturating_mul(rh) <= 4_000_000 {
            break (x0, y0, rw, rh, ds, mpp * ds, lv.level);
        }
        if idx + 1 >= slide.levels.len() {
            return Err("框选区域过大，请缩小框选范围后再进行自动计数".to_string());
        }
        idx += 1;
    };

    // --- read ROI & detect ---
    let (w_ret, h_ret, rgba) =
        slide.read_region_rgba(idx, x0 as i64, y0 as i64, rw as u32, rh as u32)?;
    let rw = w_ret as usize;
    let rh = h_ret as usize;
    let mut result = detect_in_rgba(
        &rgba,
        rw,
        rh,
        x0,
        y0,
        ds,
        eff_mpp,
        level_used,
        params,
        area_um2,
    )?;
    result.elapsed_ms = start.elapsed().as_millis() as u64;
    Ok(result)
}

/* --------------------------------------------------------------- tests */

#[cfg(test)]
mod tests {
    use super::*;

    fn rgba_from_od(od: [f32; 3]) -> [u8; 4] {
        let ch = |v: f32| -> u8 { (255.0 * (-v).exp()).round().clamp(0.0, 255.0) as u8 };
        [ch(od[0]), ch(od[1]), ch(od[2]), 255]
    }

    fn fill_image(w: usize, h: usize, bg_od: [f32; 3]) -> Vec<u8> {
        let px = rgba_from_od(bg_od);
        let mut buf = Vec::with_capacity(w * h * 4);
        for _ in 0..(w * h) {
            buf.extend_from_slice(&px);
        }
        buf
    }

    fn draw_disk(buf: &mut [u8], w: usize, h: usize, cx: f32, cy: f32, r: f32, od: [f32; 3]) {
        let px = rgba_from_od(od);
        let x0 = (cx - r - 1.0).floor().max(0.0) as i32;
        let x1 = (cx + r + 1.0).ceil().min(w as f32 - 1.0) as i32;
        let y0 = (cy - r - 1.0).floor().max(0.0) as i32;
        let y1 = (cy + r + 1.0).ceil().min(h as f32 - 1.0) as i32;
        for y in y0..=y1 {
            for x in x0..=x1 {
                let dx = x as f32 - cx;
                let dy = y as f32 - cy;
                let a = (r + 0.5 - (dx * dx + dy * dy).sqrt()).clamp(0.0, 1.0);
                if a > 0.0 {
                    let i = (y as usize * w + x as usize) * 4;
                    for c in 0..3 {
                        let bg = buf[i + c] as f32;
                        let dst = px[c] as f32;
                        buf[i + c] = (bg + (dst - bg) * a).round() as u8;
                    }
                }
            }
        }
    }

    fn base_params(stain: &str, poly: Vec<[f64; 2]>) -> CellDetectParams {
        CellDetectParams {
            stain: stain.to_string(),
            polygon: poly,
            sensitivity: 0.5,
            min_diameter_um: 3.5,
            max_diameter_um: 18.0,
            split_strength: 0.5,
            dab_threshold: 0.35,
        }
    }

    fn rect(w: f64, h: f64) -> Vec<[f64; 2]> {
        vec![[0.0, 0.0], [w, 0.0], [w, h], [0.0, h]]
    }

    #[test]
    fn stain_deconvolution_separates_hematoxylin_eosin_and_dab() {
        let inv_he = stain_inverse(StainKind::He).unwrap();
        let inv_dab = stain_inverse(StainKind::Hdab).unwrap();
        let h = norm3(H_VEC);
        let e = norm3(E_VEC);
        let d = norm3(DAB_VEC);
        let scale = |v: [f32; 3], s: f32| [v[0] * s, v[1] * s, v[2] * s];

        // pure white -> OD ~ 0
        let (h0, e0) = deconvolve_rgb(&inv_he, [255, 255, 255]);
        assert!(h0.abs() < 1e-4 && e0.abs() < 1e-4, "white: {h0}, {e0}");

        // purple hematoxylin -> high H, low E
        let purple = rgba_from_od(scale(h, 0.8));
        let (h1, e1) = deconvolve_rgb(&inv_he, [purple[0], purple[1], purple[2]]);
        assert!(h1 > 0.7 && h1 < 0.9, "hematoxylin H: {h1}");
        assert!(e1 < 0.05, "hematoxylin E: {e1}");

        // pink eosin -> high E, low H
        let pink = rgba_from_od(scale(e, 0.8));
        let (h2, e2) = deconvolve_rgb(&inv_he, [pink[0], pink[1], pink[2]]);
        assert!(e2 > 0.7 && e2 < 0.9, "eosin E: {e2}");
        assert!(h2 < 0.05, "eosin H: {h2}");

        // brown DAB -> high DAB
        let brown = rgba_from_od(scale(d, 0.8));
        let (h3, dab3) = deconvolve_rgb(&inv_dab, [brown[0], brown[1], brown[2]]);
        assert!(dab3 > 0.7 && dab3 < 0.9, "DAB channel: {dab3}");
        assert!(h3 < 0.05, "H on DAB: {h3}");
        // blue hematoxylin under H-DAB -> high H, low DAB
        let blue = rgba_from_od(scale(h, 0.8));
        let (h4, dab4) = deconvolve_rgb(&inv_dab, [blue[0], blue[1], blue[2]]);
        assert!(h4 > 0.7 && h4 < 0.9, "H-DAB H: {h4}");
        assert!(dab4 < 0.05, "H-DAB DAB on H: {dab4}");
    }

    #[test]
    fn synthetic_he_nuclei_count_is_accurate_and_blank_is_zero() {
        let w = 256usize;
        let h = 256usize;
        let nuc_vec = norm3(H_VEC);
        let eos_vec = norm3(E_VEC);
        let bg = [
            0.04 * nuc_vec[0] + 0.45 * eos_vec[0],
            0.04 * nuc_vec[1] + 0.45 * eos_vec[1],
            0.04 * nuc_vec[2] + 0.45 * eos_vec[2],
        ];
        let mut img = fill_image(w, h, bg);
        let nuc_od = [
            1.10 * nuc_vec[0] + 0.10 * eos_vec[0],
            1.10 * nuc_vec[1] + 0.10 * eos_vec[1],
            1.10 * nuc_vec[2] + 0.10 * eos_vec[2],
        ];
        let mut expected = 0;
        for j in 0..3 {
            for i in 0..4 {
                let cx = 36.0 + 56.0 * i as f32;
                let cy = 48.0 + 64.0 * j as f32;
                draw_disk(&mut img, w, h, cx, cy, 4.0, nuc_od);
                expected += 1;
            }
        }
        assert_eq!(expected, 12);
        let params = base_params("he", rect(w as f64, h as f64));
        let res = detect_in_rgba(
            &img, w, h, 0, 0, 1.0, 0.5, 0, &params, 256.0 * 256.0 * 0.25,
        )
        .expect("detect synthetic he");
        assert!(
            (11..=13).contains(&res.total),
            "expected 11..=13 nuclei, got {} (cells: {:?})",
            res.total,
            res.cells
        );
        assert!(res.cells.iter().all(|c| c.category == "细胞核"));
        assert!(
            (res.density_per_mm2 - res.total as f64 / (256.0 * 256.0 * 0.25 / 1e6)).abs() < 1e-6
        );

        // blank white glass -> zero cells
        let blank = fill_image(w, h, [0.0, 0.0, 0.0]);
        let res_blank = detect_in_rgba(
            &blank, w, h, 0, 0, 1.0, 0.5, 0, &params, 256.0 * 256.0 * 0.25,
        )
        .expect("detect blank");
        assert_eq!(res_blank.total, 0, "blank white must return 0 cells");
    }

    #[test]
    fn synthetic_hdab_separates_positive_and_negative() {
        let w = 256usize;
        let h = 256usize;
        let nuc_vec = norm3(H_VEC);
        let dab_vec = norm3(DAB_VEC);
        let mut img = fill_image(w, h, [0.0, 0.0, 0.0]);
        let brown = [dab_vec[0], dab_vec[1], dab_vec[2]];
        let blue = [nuc_vec[0], nuc_vec[1], nuc_vec[2]];
        let mut k = 0;
        for j in 0..3 {
            for i in 0..4 {
                let cx = 36.0 + 56.0 * i as f32;
                let cy = 48.0 + 64.0 * j as f32;
                let od = if k < 6 { brown } else { blue };
                draw_disk(&mut img, w, h, cx, cy, 5.0, od);
                k += 1;
            }
        }
        let mut params = base_params("hdab", rect(w as f64, h as f64));
        params.dab_threshold = default_dab_threshold();
        let res = detect_in_rgba(
            &img, w, h, 0, 0, 1.0, 0.5, 0, &params, 256.0 * 256.0 * 0.25,
        )
        .expect("detect synthetic hdab");
        assert_eq!(res.total, 12, "expected 12 nuclei, cells: {:?}", res.cells);
        assert_eq!(res.positive, 6, "positive count");
        assert_eq!(res.negative, 6, "negative count");
        assert!(
            (res.positive_rate - 50.0).abs() < 1e-6,
            "positive rate: {}",
            res.positive_rate
        );
        assert_eq!(res.cells.iter().filter(|c| c.category == "阳性").count(), 6);
        assert_eq!(res.cells.iter().filter(|c| c.category == "阴性").count(), 6);
    }

    #[test]
    fn polygon_mask_excludes_cells_outside_triangle() {
        let w = 200usize;
        let h = 200usize;
        let nuc_vec = norm3(H_VEC);
        let eos_vec = norm3(E_VEC);
        let bg = [
            0.04 * nuc_vec[0] + 0.45 * eos_vec[0],
            0.04 * nuc_vec[1] + 0.45 * eos_vec[1],
            0.04 * nuc_vec[2] + 0.45 * eos_vec[2],
        ];
        let mut img = fill_image(w, h, bg);
        let nuc_od = [
            1.10 * nuc_vec[0] + 0.10 * eos_vec[0],
            1.10 * nuc_vec[1] + 0.10 * eos_vec[1],
            1.10 * nuc_vec[2] + 0.10 * eos_vec[2],
        ];
        draw_disk(&mut img, w, h, 50.0, 50.0, 4.0, nuc_od);
        draw_disk(&mut img, w, h, 80.0, 80.0, 4.0, nuc_od);
        draw_disk(&mut img, w, h, 150.0, 150.0, 4.0, nuc_od); // outside x+y<=200
        let tri = vec![[0.0, 0.0], [200.0, 0.0], [0.0, 200.0]];
        let params = base_params("he", tri);
        let res = detect_in_rgba(
            &img, w, h, 0, 0, 1.0, 0.5, 0, &params, 200.0 * 200.0 * 0.25,
        )
        .expect("detect triangle");
        assert_eq!(res.total, 2, "cells: {:?}", res.cells);
        for c in &res.cells {
            assert!(
                c.x + c.y <= 200.0,
                "cell outside triangle: ({}, {})",
                c.x,
                c.y
            );
        }
    }

    #[test]
    fn real_palatal_he_slide_detects_epithelial_nuclei() {
        let Ok(env_path) = std::env::var("TT_SLIDE_TEST_SLIDE") else {
            return;
        };
        let path = std::path::Path::new(&env_path);
        if !path.exists() {
            return;
        }
        let slide = Slide::open(path).expect("open real slide");
        let [bx, by, bw, bh] = slide.bbox0;
        let cx = bx + bw / 2;
        let cy = by + bh / 2;
        let half = 500u64;
        let params = base_params(
            "he",
            vec![
                [(cx.saturating_sub(half)) as f64, (cy.saturating_sub(half)) as f64],
                [(cx + half).min(slide.w0) as f64, (cy.saturating_sub(half)) as f64],
                [(cx + half).min(slide.w0) as f64, (cy + half).min(slide.h0) as f64],
                [(cx.saturating_sub(half)) as f64, (cy + half).min(slide.h0) as f64],
            ],
        );
        let res = detect_cells(&slide, &params).expect("detect tissue");
        assert!(res.elapsed_ms < 4000, "detection too slow: {} ms", res.elapsed_ms);
        assert!(res.cells.iter().all(|c| c.category == "细胞核"));

        let blank_params = base_params(
            "he",
            vec![
                [1000.0, 1000.0],
                [2000.0, 1000.0],
                [2000.0, 2000.0],
                [1000.0, 2000.0],
            ],
        );
        let blank = detect_cells(&slide, &blank_params).expect("detect blank glass");
        assert_eq!(blank.total, 0, "blank glass ROI must yield 0 cells");
    }
}
