//! Dynamic runtime binding to OpenSlide 4.x (`libopenslide-1.dll`).
//!
//! The DLL is loaded lazily once and shared through a `OnceLock`.  Every
//! OpenSlide entry point used by the viewer is resolved by name, so the
//! application has no import-library dependency and works with whichever
//! compatible OpenSlide build is shipped next to the executable.

use std::collections::HashMap;
use std::ffi::{c_char, c_void, CStr, CString};
use std::path::{Path, PathBuf};
use std::ptr::NonNull;
use std::sync::OnceLock;

use libloading::Library;

type FnGetVersion = unsafe extern "C" fn() -> *const c_char;
type FnDetectVendor = unsafe extern "C" fn(*const c_char) -> *const c_char;
type FnOpen = unsafe extern "C" fn(*const c_char) -> *mut c_void;
type FnClose = unsafe extern "C" fn(*mut c_void);
type FnGetError = unsafe extern "C" fn(*mut c_void) -> *const c_char;
type FnGetLevelCount = unsafe extern "C" fn(*mut c_void) -> i32;
type FnGetLevelDimensions = unsafe extern "C" fn(*mut c_void, i32, *mut i64, *mut i64);
type FnGetLevelDownsample = unsafe extern "C" fn(*mut c_void, i32) -> f64;
type FnReadRegion = unsafe extern "C" fn(*mut c_void, *mut u32, i64, i64, i32, i64, i64);
type FnGetPropertyNames = unsafe extern "C" fn(*mut c_void) -> *const *const c_char;
type FnGetPropertyValue = unsafe extern "C" fn(*mut c_void, *const c_char) -> *const c_char;
type FnGetAssociatedImageNames = unsafe extern "C" fn(*mut c_void) -> *const *const c_char;
type FnGetAssociatedImageDimensions =
    unsafe extern "C" fn(*mut c_void, *const c_char, *mut i64, *mut i64);
type FnReadAssociatedImage = unsafe extern "C" fn(*mut c_void, *const c_char, *mut u32);

/// Loaded library plus all resolved function pointers.
pub struct OpenSlideLib {
    _lib: Library,
    get_version: FnGetVersion,
    detect_vendor: FnDetectVendor,
    open: FnOpen,
    close: FnClose,
    get_error: FnGetError,
    get_level_count: FnGetLevelCount,
    get_level_dimensions: FnGetLevelDimensions,
    get_level_downsample: FnGetLevelDownsample,
    read_region: FnReadRegion,
    get_property_names: FnGetPropertyNames,
    get_property_value: FnGetPropertyValue,
    get_associated_image_names: FnGetAssociatedImageNames,
    get_associated_image_dimensions: FnGetAssociatedImageDimensions,
    read_associated_image: FnReadAssociatedImage,
}

static LIB: OnceLock<Result<OpenSlideLib, String>> = OnceLock::new();

fn candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(p) = std::env::var("OPENSLIDE_DLL_PATH") {
        if !p.trim().is_empty() {
            out.push(PathBuf::from(p));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            out.push(dir.join("libopenslide-1.dll"));
            out.push(dir.join("resources").join("libopenslide-1.dll"));
            if let Some(parent) = dir.parent() {
                out.push(parent.join("resources").join("libopenslide-1.dll"));
            }
        }
    }
    // The repository copy, so `cargo test`, examples and `tauri dev` always
    // find the DLL regardless of the working directory.
    out.push(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("libopenslide-1.dll"),
    );
    out.push(PathBuf::from("libopenslide-1.dll"));
    out.push(PathBuf::from("libopenslide-0.dll"));
    out
}

unsafe fn resolve<T: Copy>(lib: &Library, name: &[u8]) -> Result<T, String> {
    let sym = lib
        .get::<T>(name)
        .map_err(|e| format!("缺少符号 {}: {e}", String::from_utf8_lossy(name)))?;
    Ok(*sym)
}

fn load() -> Result<OpenSlideLib, String> {
    let mut errors = Vec::new();
    for path in candidates() {
        // Skip bare names that cannot be found so the error list stays useful.
        let explicit = path.components().count() > 1;
        if explicit && !path.is_file() {
            errors.push(format!("{}: 文件不存在", path.display()));
            continue;
        }
        let lib = match unsafe { Library::new(&path) } {
            Ok(lib) => lib,
            Err(e) => {
                errors.push(format!("{}: {e}", path.display()));
                continue;
            }
        };
        let resolved = (|| -> Result<OpenSlideLib, String> {
            unsafe {
                Ok(OpenSlideLib {
                    get_version: resolve(&lib, b"openslide_get_version\0")?,
                    detect_vendor: resolve(&lib, b"openslide_detect_vendor\0")?,
                    open: resolve(&lib, b"openslide_open\0")?,
                    close: resolve(&lib, b"openslide_close\0")?,
                    get_error: resolve(&lib, b"openslide_get_error\0")?,
                    get_level_count: resolve(&lib, b"openslide_get_level_count\0")?,
                    get_level_dimensions: resolve(&lib, b"openslide_get_level_dimensions\0")?,
                    get_level_downsample: resolve(&lib, b"openslide_get_level_downsample\0")?,
                    read_region: resolve(&lib, b"openslide_read_region\0")?,
                    get_property_names: resolve(&lib, b"openslide_get_property_names\0")?,
                    get_property_value: resolve(&lib, b"openslide_get_property_value\0")?,
                    get_associated_image_names: resolve(
                        &lib,
                        b"openslide_get_associated_image_names\0",
                    )?,
                    get_associated_image_dimensions: resolve(
                        &lib,
                        b"openslide_get_associated_image_dimensions\0",
                    )?,
                    read_associated_image: resolve(&lib, b"openslide_read_associated_image\0")?,
                    _lib: lib,
                })
            }
        })();
        match resolved {
            Ok(l) => return Ok(l),
            Err(e) => errors.push(format!("{}: {e}", path.display())),
        }
    }
    Err(format!(
        "无法加载 OpenSlide 动态库: {}",
        errors.join("; ")
    ))
}

/// Get the process-wide OpenSlide library, loading it on first use.
pub fn library() -> Result<&'static OpenSlideLib, String> {
    LIB.get_or_init(load).as_ref().map_err(|e| e.clone())
}

fn cstr_to_string(ptr: *const c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() }
}

impl OpenSlideLib {
    pub fn version(&self) -> String {
        cstr_to_string(unsafe { (self.get_version)() })
    }

    pub fn detect_vendor(&self, path: &Path) -> String {
        let Some(s) = path.to_str() else {
            return String::new();
        };
        let Ok(c) = CString::new(s) else {
            return String::new();
        };
        cstr_to_string(unsafe { (self.detect_vendor)(c.as_ptr()) })
    }
}

/// Owned OpenSlide handle (`openslide_t *`).
///
/// OpenSlide 4.x documents every function except `openslide_close` as
/// thread-safe; `Drop` runs once the last `Arc<Slide>` owner is gone.
pub struct OpenSlideHandle {
    ptr: NonNull<c_void>,
}

unsafe impl Send for OpenSlideHandle {}
unsafe impl Sync for OpenSlideHandle {}

impl OpenSlideHandle {
    pub fn open(path: &Path) -> Result<OpenSlideHandle, String> {
        let lib = library()?;
        let s = path
            .to_str()
            .ok_or_else(|| format!("路径不是有效的 UTF-8: {}", path.display()))?;
        let c = CString::new(s).map_err(|_| format!("路径包含空字符: {}", path.display()))?;
        let ptr = unsafe { (lib.open)(c.as_ptr()) };
        let ptr = NonNull::new(ptr).ok_or_else(|| format!("OpenSlide 无法打开: {}", path.display()))?;
        unsafe {
            let err = (lib.get_error)(ptr.as_ptr());
            if !err.is_null() {
                let msg = cstr_to_string(err);
                (lib.close)(ptr.as_ptr());
                return Err(if msg.is_empty() {
                    format!("OpenSlide 无法打开: {}", path.display())
                } else {
                    msg
                });
            }
        }
        Ok(OpenSlideHandle { ptr })
    }

    fn raw(&self) -> *mut c_void {
        self.ptr.as_ptr()
    }

    fn error_message(&self) -> Option<String> {
        let lib = library().ok()?;
        let err = unsafe { (lib.get_error)(self.raw()) };
        if err.is_null() {
            None
        } else {
            Some(cstr_to_string(err))
        }
    }

    pub fn level_count(&self) -> i32 {
        match library() {
            Ok(lib) => unsafe { (lib.get_level_count)(self.raw()) },
            Err(_) => 0,
        }
    }

    pub fn level_dimensions(&self, level: i32) -> Option<(u64, u64)> {
        let lib = library().ok()?;
        let (mut w, mut h) = (-1i64, -1i64);
        unsafe {
            (lib.get_level_dimensions)(self.raw(), level, &mut w, &mut h);
        }
        if w < 0 || h < 0 {
            None
        } else {
            Some((w as u64, h as u64))
        }
    }

    pub fn level_downsample(&self, level: i32) -> f64 {
        match library() {
            Ok(lib) => unsafe { (lib.get_level_downsample)(self.raw(), level) },
            Err(_) => 1.0,
        }
    }

    /// Read a region as raw premultiplied `0xAARRGGBB` pixels.  `(x, y)` is
    /// always in level-0 coordinates; `w`/`h` are in pixels of `level`.
    pub fn read_region_raw(
        &self,
        x: i64,
        y: i64,
        level: i32,
        w: i64,
        h: i64,
    ) -> Result<Vec<u32>, String> {
        if w <= 0 || h <= 0 {
            return Err(format!("无效的区域尺寸: {w}x{h}"));
        }
        let count = (w as u64)
            .checked_mul(h as u64)
            .ok_or_else(|| "区域尺寸溢出".to_string())?;
        let count = usize::try_from(count).map_err(|_| "区域尺寸过大".to_string())?;
        let lib = library()?;
        let mut dest = vec![0u32; count];
        unsafe {
            (lib.read_region)(self.raw(), dest.as_mut_ptr(), x, y, level, w, h);
        }
        if let Some(e) = self.error_message() {
            return Err(e);
        }
        Ok(dest)
    }

    /// Read a region with `(x, y)` in level-0 coordinates and `w`/`h` in
    /// pixels of the chosen level, compositing onto opaque `bg`.
    pub fn read_region_rgba(
        &self,
        x: i64,
        y: i64,
        level: i32,
        w: i64,
        h: i64,
        bg: [u8; 3],
    ) -> Result<(u32, u32, Vec<u8>), String> {
        let raw = self.read_region_raw(x, y, level, w, h)?;
        let rgba = argb_premul_to_rgba(&raw, bg);
        Ok((w as u32, h as u32, rgba))
    }

    pub fn property_names(&self) -> Vec<String> {
        let Ok(lib) = library() else { return Vec::new() };
        let mut out = Vec::new();
        unsafe {
            let names = (lib.get_property_names)(self.raw());
            if names.is_null() {
                return out;
            }
            let mut i = 0usize;
            loop {
                let p = *names.add(i);
                if p.is_null() {
                    break;
                }
                out.push(cstr_to_string(p));
                i += 1;
            }
        }
        out
    }

    pub fn properties(&self) -> HashMap<String, String> {
        let mut map = HashMap::new();
        let Ok(lib) = library() else { return map };
        for name in self.property_names() {
            let Ok(cname) = CString::new(name.clone()) else { continue };
            let val = unsafe { (lib.get_property_value)(self.raw(), cname.as_ptr()) };
            if !val.is_null() {
                map.insert(name, cstr_to_string(val));
            }
        }
        map
    }

    pub fn associated_image_names(&self) -> Vec<String> {
        let Ok(lib) = library() else { return Vec::new() };
        let mut out = Vec::new();
        unsafe {
            let names = (lib.get_associated_image_names)(self.raw());
            if names.is_null() {
                return out;
            }
            let mut i = 0usize;
            loop {
                let p = *names.add(i);
                if p.is_null() {
                    break;
                }
                out.push(cstr_to_string(p));
                i += 1;
            }
        }
        out
    }

    pub fn associated_image_dimensions(&self, name: &str) -> Option<(u64, u64)> {
        let lib = library().ok()?;
        let cname = CString::new(name).ok()?;
        let (mut w, mut h) = (-1i64, -1i64);
        unsafe {
            (lib.get_associated_image_dimensions)(self.raw(), cname.as_ptr(), &mut w, &mut h);
        }
        if self.error_message().is_some() || w <= 0 || h <= 0 {
            None
        } else {
            Some((w as u64, h as u64))
        }
    }

    pub fn read_associated_image(
        &self,
        name: &str,
        bg: [u8; 3],
    ) -> Option<(u32, u32, Vec<u8>)> {
        let lib = library().ok()?;
        let (w, h) = self.associated_image_dimensions(name)?;
        let count = usize::try_from(w.checked_mul(h)?).ok()?;
        let cname = CString::new(name).ok()?;
        let mut dest = vec![0u32; count];
        unsafe {
            (lib.read_associated_image)(self.raw(), cname.as_ptr(), dest.as_mut_ptr());
        }
        if self.error_message().is_some() {
            return None;
        }
        let rgba = argb_premul_to_rgba(&dest, bg);
        Some((w as u32, h as u32, rgba))
    }
}

impl Drop for OpenSlideHandle {
    fn drop(&mut self) {
        if let Ok(lib) = library() {
            unsafe { (lib.close)(self.raw()) };
        }
    }
}

/// Composite premultiplied `0xAARRGGBB` pixels over an opaque background into
/// RGBA bytes.
pub fn argb_premul_to_rgba(src: &[u32], bg: [u8; 3]) -> Vec<u8> {
    let mut out = Vec::with_capacity(src.len() * 4);
    for &p in src {
        let a = (p >> 24) & 0xff;
        let r = (p >> 16) & 0xff;
        let g = (p >> 8) & 0xff;
        let b = p & 0xff;
        if a == 255 {
            out.extend_from_slice(&[r as u8, g as u8, b as u8, 255]);
        } else if a == 0 {
            out.extend_from_slice(&[bg[0], bg[1], bg[2], 255]);
        } else {
            let inv = 255 - a;
            let blend = |c: u32, bgc: u32| -> u8 {
                (c + (bgc * inv + 127) / 255).min(255) as u8
            };
            out.extend_from_slice(&[
                blend(r, bg[0] as u32),
                blend(g, bg[1] as u32),
                blend(b, bg[2] as u32),
                255,
            ]);
        }
    }
    out
}

/// Same compositing as [`argb_premul_to_rgba`], packed as RGB bytes.
pub fn argb_premul_to_rgb(src: &[u32], bg: [u8; 3]) -> Vec<u8> {
    let mut out = Vec::with_capacity(src.len() * 3);
    for &p in src {
        let a = (p >> 24) & 0xff;
        let r = (p >> 16) & 0xff;
        let g = (p >> 8) & 0xff;
        let b = p & 0xff;
        if a == 255 {
            out.extend_from_slice(&[r as u8, g as u8, b as u8]);
        } else if a == 0 {
            out.extend_from_slice(&bg);
        } else {
            let inv = 255 - a;
            let blend = |c: u32, bgc: u32| -> u8 {
                (c + (bgc * inv + 127) / 255).min(255) as u8
            };
            out.extend_from_slice(&[
                blend(r, bg[0] as u32),
                blend(g, bg[1] as u32),
                blend(b, bg[2] as u32),
            ]);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn library_loads_and_reports_a_version() {
        let lib = library().expect("libopenslide-1.dll loads");
        let v = lib.version();
        assert!(v.starts_with('4'), "version: {v}");
    }

    #[test]
    fn opaque_and_transparent_pixels_composite_correctly() {
        // Opaque red, transparent, half-alpha white over blue.
        let src = [0xFFFF_0000u32, 0x0000_0000, 0x8080_8080];
        let rgba = argb_premul_to_rgba(&src, [0, 0, 255]);
        assert_eq!(&rgba[0..4], &[255, 0, 0, 255]);
        assert_eq!(&rgba[4..8], &[0, 0, 255, 255]);
        // grey at 50% alpha over blue: 128 + 0 = 128 for R/G, 128 + 127 = 255 for B
        assert_eq!(&rgba[8..12], &[128, 128, 255, 255]);

        let rgb = argb_premul_to_rgb(&src, [0, 0, 255]);
        assert_eq!(&rgb[0..3], &[255, 0, 0]);
        assert_eq!(&rgb[3..6], &[0, 0, 255]);
        assert_eq!(rgb.len(), 9);
    }
}
