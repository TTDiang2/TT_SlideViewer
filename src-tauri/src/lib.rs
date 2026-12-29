pub mod cell_detect;
mod commands;
pub mod openslide;
pub mod slide;
mod store;
#[cfg(test)]
mod testutil;

use std::sync::{Arc, Mutex};

use tauri::{LogicalSize, Manager, Size};

use commands::{AppState, Store};

/// Smallest window the layouts are made for, in logical pixels - the same as
/// minWidth / minHeight in tauri.conf.json.
const MIN_WINDOW: (f64, f64) = (1024.0, 680.0);

/// The window-state plugin saves and restores the window size in *physical*
/// pixels. On a scaled display that can come back smaller than the layout's
/// minimum (a saved 1440x900 returns as 960x600 logical pixels on a 150%
/// screen), where several panels no longer fit.  State the minimum in logical
/// pixels and grow the window up to it - but never beyond the monitor.
fn enforce_minimum_window(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let scale = window.scale_factor()?;
    window.set_min_size(Some(LogicalSize::new(MIN_WINDOW.0, MIN_WINDOW.1)))?;
    let logical = window.inner_size()?.to_logical::<f64>(scale);
    if logical.width >= MIN_WINDOW.0 && logical.height >= MIN_WINDOW.1 {
        return Ok(());
    }
    let mut target = LogicalSize::new(
        logical.width.max(MIN_WINDOW.0),
        logical.height.max(MIN_WINDOW.1),
    );
    if let Some(monitor) = window.current_monitor()? {
        let m = monitor.size().to_logical::<f64>(scale);
        target.width = target.width.min(m.width);
        target.height = target.height.min(m.height);
    }
    window.set_size(Size::Logical(target))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // single instance must be registered first; a second launch focuses the
    // existing window and exits.
    builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
    }));

    builder
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Arc::new(AppState {
            store: Mutex::new(Store::default()),
        }))
        // By the time this runs the windows from tauri.conf.json exist and the
        // plugin above has restored their state, so the size is final here.
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                if let Err(e) = enforce_minimum_window(&window) {
                    eprintln!("could not enforce the minimum window size: {e}");
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_slides,
            commands::open_slide_file,
            commands::warm_slides,
            commands::slide_info,
            commands::get_tiles,
            commands::read_region,
            commands::detect_cells,
            commands::slide_thumb,
            commands::slide_associated_image,
            commands::default_root,
            commands::save_export,
            commands::save_text_export,
            commands::load_annotations,
            commands::save_annotations,
            commands::load_settings,
            commands::save_settings,
            commands::load_views,
            commands::save_views,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
