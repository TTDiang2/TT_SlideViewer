//! Data-integrity probe for a slide library:
//!
//! ```text
//! cargo run --release --example validate -- <DATA root> [--anonymize] [--seams]
//! ```
//!
//! Parses every slide, checks the level pyramid and JPEG markers, and prints a
//! table. With `--seams` it also measures every slide's photo boundaries, so
//! two versions of the detector can be compared on the same data. With
//! `--anonymize` slides are listed as "slide N" - use it whenever the output
//! may leave the machine.

use std::fs;
use std::path::PathBuf;

use tt_slideviewer_lib::index;
use tt_slideviewer_lib::seam;
use tt_slideviewer_lib::slide::Slide;

fn main() {
    let flags: Vec<String> = std::env::args().skip(1).collect();
    let anonymize = flags.iter().any(|a| a == "--anonymize");
    let with_seams = flags.iter().any(|a| a == "--seams");
    let Some(root) = flags.iter().find(|a| !a.starts_with("--")) else {
        eprintln!("usage: validate <DATA root> [--anonymize] [--seams]");
        std::process::exit(2);
    };
    let root = PathBuf::from(root);
    if !root.is_dir() {
        eprintln!("not a directory: {}", root.display());
        std::process::exit(2);
    }
    let mut dirs: Vec<_> = fs::read_dir(&root)
        .expect("DATA root")
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir() && p.join("Index.dat").exists())
        .collect();
    dirs.sort();

    let mut failures = 0usize;
    let mut total_tiles = 0usize;
    let mut seams_measured = 0usize;
    for (n, dir) in dirs.iter().enumerate() {
        let name = dir.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let shown = |what: &str| {
            if anonymize {
                format!("slide {:02}{}", n + 1, what)
            } else {
                format!("{name}{}", what)
            }
        };
        let slide = match Slide::open(dir) {
            Ok(slide) => slide,
            Err(e) => {
                failures += 1;
                println!("FAIL {} | {e}", shown(""));
                continue;
            }
        };
        let idx = &slide.index;
        let levels: Vec<String> = idx
            .levels
            .iter()
            .enumerate()
            .filter(|(_, l)| !l.tiles.is_empty())
            .map(|(i, l)| format!("L{}:{}({}x{})", i, l.tiles.len(), l.w, l.h))
            .collect();
        let mut checked = 0;
        let mut bad = 0;
        for (li, l) in idx.levels.iter().enumerate() {
            if l.tiles.is_empty() {
                continue;
            }
            let step = (l.tiles.len() / 6).max(1);
            for t in l.tiles.iter().step_by(step) {
                checked += 1;
                match slide.read_tile(t) {
                    Some(b) => {
                        if b.len() < 128 || b[0] != 0xFF || b[1] != 0xD8 {
                            bad += 1;
                        }
                        if b[b.len() - 2] != 0xFF || b[b.len() - 1] != 0xD9 {
                            bad += 1;
                        }
                        // every tile must have the size the renderer assumes
                        if index::jpeg_dimensions(&b) != Some((idx.tile_w, idx.tile_h)) {
                            bad += 1;
                            eprintln!(
                                "  tile size differs from {}x{} at L{li} {} {}",
                                idx.tile_w, idx.tile_h, t.x, t.y
                            );
                        }
                    }
                    None => {
                        bad += 1;
                        eprintln!("  missing tile L{li} {} {} file {} off {}", t.x, t.y, t.file, t.offset);
                    }
                }
            }
        }
        total_tiles += slide.tile_count();
        let level_count = idx.levels.iter().filter(|l| !l.tiles.is_empty()).count();
        let ok = bad == 0 && level_count >= 1;
        if !ok {
            failures += 1;
        }
        println!(
            "{} {} | {} levels, {} tiles | tile {}x{} grid {}x{} | mpp {:.4} | canvas {}x{} | bbox {:?} | checked {} bad {}",
            if ok { "OK  " } else { "FAIL" },
            shown(""),
            level_count,
            slide.tile_count(),
            idx.tile_w,
            idx.tile_h,
            idx.grid_w,
            idx.grid_h,
            idx.mpp0,
            idx.w0,
            idx.h0,
            idx.bbox0,
            checked,
            bad
        );
        println!("     {}", levels.join(" "));
        // Every level's extent, scaled back, must reach the level-0 canvas.
        // Coarse levels are whole-slide overviews that may include padding, so
        // only a shortfall is worth noting.
        for (li, l) in idx.levels.iter().enumerate() {
            if l.tiles.is_empty() {
                continue;
            }
            let (w0, h0) = (l.w << li, l.h << li);
            if w0 + (1 << li) as u64 * idx.tile_w as u64 * 2 < idx.w0
                || h0 + (1 << li) as u64 * idx.tile_h as u64 * 2 < idx.h0
            {
                println!("     note: L{li} extent {w0}x{h0} covers less than the canvas");
            }
        }

        if with_seams {
            let table = match seam::detect(&slide, 0) {
                Ok(t) => t,
                Err(e) => {
                    failures += 1;
                    println!("     seam detection FAILED: {e}");
                    continue;
                }
            };
            seams_measured += 1;
            let list = |m: &std::collections::BTreeMap<u32, u32>| {
                m.iter().map(|(k, v)| format!("{k}:{v}")).collect::<Vec<_>>().join(",")
            };
            println!(
                "     seams: hits {} ({} rows + {} cols) u_row {} u_col {} tested {} divisions {}",
                table.hits,
                table.rows0.len(),
                table.cols0.len(),
                table.u_row,
                table.u_col,
                table.tested,
                table.divisions
            );
            println!("     seams rows {}", list(&table.rows0));
            println!("     seams cols {}", list(&table.cols0));
        }
    }

    println!(
        "\n{} slides, {} tiles, {} failures{}",
        dirs.len(),
        total_tiles,
        failures,
        if with_seams {
            format!(", seams measured on {seams_measured}")
        } else {
            String::new()
        }
    );
    if failures > 0 {
        std::process::exit(1);
    }
}
