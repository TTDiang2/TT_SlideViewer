//! Data-integrity probe for a slide library using the OpenSlide engine:
//!
//! ```text
//! cargo run --release --example validate -- <DATA root> [--anonymize]
//! ```
//!
//! Opens every slide file through OpenSlide, prints its properties and
//! associated images, and reads sample tiles from every level to verify JPEG
//! output.

use std::fs;
use std::path::{Path, PathBuf};

use tt_slideviewer_lib::slide::Slide;

const EXTENSIONS: &[&str] = &[
    "mrxs", "svs", "ndpi", "scn", "bif", "vms", "vmu", "tif", "tiff", "svslide",
];

fn is_slide_file(p: &Path) -> bool {
    p.is_file()
        && p.extension()
            .and_then(|e| e.to_str())
            .map(|e| EXTENSIONS.iter().any(|x| x.eq_ignore_ascii_case(e)))
            .unwrap_or(false)
}

fn main() {
    let flags: Vec<String> = std::env::args().skip(1).collect();
    let anonymize = flags.iter().any(|a| a == "--anonymize");
    let Some(root) = flags.iter().find(|a| !a.starts_with("--")) else {
        eprintln!("usage: validate <DATA root> [--anonymize]");
        std::process::exit(2);
    };
    let root = PathBuf::from(root);
    if !root.is_dir() {
        eprintln!("not a directory: {}", root.display());
        std::process::exit(2);
    }
    let mut files: Vec<_> = fs::read_dir(&root)
        .expect("DATA root")
        .flatten()
        .map(|e| e.path())
        .filter(|p| is_slide_file(p))
        .collect();
    files.sort();

    let mut failures = 0usize;
    let mut total_tiles = 0usize;
    for (n, file) in files.iter().enumerate() {
        let name = file
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let shown = || {
            if anonymize {
                format!("slide {:02}", n + 1)
            } else {
                name.clone()
            }
        };
        let slide = match Slide::open(file) {
            Ok(slide) => slide,
            Err(e) => {
                failures += 1;
                println!("FAIL {} | {e}", shown());
                continue;
            }
        };
        let levels: Vec<String> = slide
            .levels
            .iter()
            .map(|l| {
                format!(
                    "L{}:{}x{}@{} ({}x{} tiles)",
                    l.level, l.width, l.height, l.downsample, l.cols, l.rows
                )
            })
            .collect();

        let mut checked = 0usize;
        let mut bad = 0usize;
        for (li, lv) in slide.levels.iter().enumerate() {
            if lv.cols == 0 || lv.rows == 0 {
                continue;
            }
            let samples = [
                (0u32, 0u32),
                (lv.cols / 2, lv.rows / 2),
                (lv.cols - 1, lv.rows - 1),
            ];
            let mut seen = Vec::new();
            for (x, y) in samples {
                if seen.contains(&(x, y)) {
                    continue;
                }
                seen.push((x, y));
                checked += 1;
                match slide.read_tile_jpeg(li, x, y) {
                    Some(b) => {
                        if b.len() < 128
                            || b[0] != 0xFF
                            || b[1] != 0xD8
                            || b[b.len() - 2] != 0xFF
                            || b[b.len() - 1] != 0xD9
                        {
                            bad += 1;
                            eprintln!("  bad JPEG at L{li} tile {x},{y}");
                        }
                    }
                    None => {
                        bad += 1;
                        eprintln!("  missing tile at L{li} tile {x},{y}");
                    }
                }
            }
        }

        let associated = slide.associated_images.clone();
        let mut assoc_ok = 0usize;
        for name in &associated {
            if let Some((w, h, px)) = slide.associated_image(name, 0) {
                if w > 0 && h > 0 && px.len() == (w as usize * h as usize * 4) {
                    assoc_ok += 1;
                } else {
                    bad += 1;
                    eprintln!("  bad associated image {name}: {w}x{h}");
                }
            } else {
                bad += 1;
                eprintln!("  could not read associated image {name}");
            }
        }

        let props = slide.properties.len();
        if props == 0 {
            bad += 1;
            eprintln!("  slide reported no OpenSlide properties");
        }
        total_tiles += slide.tile_count();

        let ok = bad == 0 && checked > 0 && !slide.levels.is_empty();
        if !ok {
            failures += 1;
        }
        println!(
            "{} {} | vendor {} | {} levels | {} tiles | mpp {:.4} | canvas {}x{} | bbox {:?} | props {} | associated {}/{} | checked {} bad {}",
            if ok { "OK  " } else { "FAIL" },
            shown(),
            slide.vendor,
            slide.levels.len(),
            slide.tile_count(),
            slide.mpp_x,
            slide.w0,
            slide.h0,
            slide.bbox0,
            props,
            assoc_ok,
            associated.len(),
            checked,
            bad
        );
        println!("     {}", levels.join(" "));
    }

    println!(
        "\n{} slides, {} tiles, {} failures",
        files.len(),
        total_tiles,
        failures
    );
    if failures > 0 {
        std::process::exit(1);
    }
}
