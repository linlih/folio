//! Files in cards (design/attachments.md §3): adding them, serving them to
//! the web view, opening them with another app.
//!
//! The web view hands over a file's bytes in pieces (`asset_begin`,
//! `asset_write` for each piece, `asset_finish`): pasted, dropped and picked
//! files all arrive as browser `File`s, on every platform, and Android's IPC
//! turns binary data into JSON, so a whole photo in one call would be slow
//! there. Reading goes through the `folio-asset` protocol, which supports
//! byte ranges.

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::sync::Mutex;

use folio_store::{AssetInfo, Incoming};
use tauri::http::{Request as HttpRequest, Response as HttpResponse, StatusCode, header};
use tauri::ipc::Request;
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder};

use crate::{AppState, CmdResult, CommandError, body_bytes, data_dir, lock, now_ms};

/// Files on their way in, by the id `asset_begin` gave out.
#[derive(Default)]
pub struct AssetState {
    incoming: Mutex<HashMap<String, Incoming>>,
}

fn other(e: impl std::fmt::Display) -> CommandError {
    CommandError::Other(e.to_string())
}

fn incoming(state: &AssetState) -> std::sync::MutexGuard<'_, HashMap<String, Incoming>> {
    state.incoming.lock().unwrap_or_else(|e| e.into_inner())
}

#[tauri::command]
pub fn asset_begin(state: tauri::State<AppState>, assets: tauri::State<AssetState>) -> CmdResult<String> {
    let file = Incoming::create(&folio_store::assets::assets_dir(&data_dir(&state)))?;
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let id = format!("{}-{}", now_ms(), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
    incoming(&assets).insert(id.clone(), file);
    Ok(id)
}

/// One piece of the file: the raw body, the id in `x-asset-id`.
#[tauri::command]
pub fn asset_write(assets: tauri::State<AssetState>, request: Request<'_>) -> CmdResult<()> {
    let bytes = body_bytes(request.body()).ok_or_else(|| other("asset_write expects the file's bytes"))?;
    let id = request.headers().get("x-asset-id").and_then(|v| v.to_str().ok()).ok_or_else(|| other("missing x-asset-id"))?;
    let mut all = incoming(&assets);
    let file = all.get_mut(id).ok_or_else(|| other("no such incoming file"))?;
    if let Err(e) = file.write(&bytes) {
        all.remove(id).expect("found above").discard();
        return Err(e.into());
    }
    Ok(())
}

#[tauri::command]
pub fn asset_cancel(assets: tauri::State<AssetState>, id: String) {
    if let Some(file) = incoming(&assets).remove(&id) {
        file.discard();
    }
}

/// Stores the finished file. HEIC photos become JPEG on Apple systems: the
/// other systems' web views cannot show HEIC (design/attachments.md §3.5).
#[tauri::command]
pub fn asset_finish(
    app: tauri::AppHandle,
    state: tauri::State<AppState>,
    assets: tauri::State<AssetState>,
    id: String,
    name: String,
    mime: String,
) -> CmdResult<AssetInfo> {
    let file = incoming(&assets).remove(&id).ok_or_else(|| other("no such incoming file"))?;
    let (file, name, mime) = match heic::convert(&file, &name, &mime) {
        Some(Ok((jpeg, name))) => {
            file.discard();
            (jpeg, name, "image/jpeg".to_owned())
        }
        Some(Err(e)) => {
            tracing::warn!(error = %e, "could not convert a HEIC photo; keeping it as it is");
            (file, name, mime)
        }
        None => (file, name, mime),
    };
    let mime = if mime.is_empty() { "application/octet-stream".to_owned() } else { mime };
    let info = lock(&state)?.add_asset(file, &name, &mime, now_ms())?;
    tracing::info!(asset = %info.sha256, size = info.size, mime = %info.mime, "added a file");
    // Up soon, once the card that uses it is saved.
    crate::sync::poke_files(&app);
    Ok(info)
}

/// Opens a file with the system's app for it. The app gets a copy under
/// the original name in a temporary folder: it must not change the
/// library's file, and the library's name for it is only the hash.
#[tauri::command]
pub fn asset_open(app: tauri::AppHandle, state: tauri::State<AppState>, sha256: String, name: String) -> CmdResult<()> {
    use tauri_plugin_opener::OpenerExt;
    let (path, _) = lock(&state)?.asset_file(&sha256)?.ok_or_else(|| other("[not-here] this file is not on this device"))?;
    let dir = std::env::temp_dir().join("folio-open").join(&sha256[..16]);
    std::fs::create_dir_all(&dir).map_err(other)?;
    let stem = folio_io::file_stem(&name);
    let target = dir.join(if stem.is_empty() { "file".to_owned() } else { stem });
    if !target.exists() {
        std::fs::copy(&path, &target).map_err(other)?;
    }
    app.opener().open_path(target.to_string_lossy(), None::<&str>).map_err(other)
}

/// Saves an image from the library (`asset`) or a web/data URL (`src`) onto
/// the device: `"photos"` (default on phones) saves to the system photo
/// gallery; `"files"` opens the system file/folder picker; desktop always opens
/// the Save As dialog (`None` if cancelled).
#[tauri::command]
pub async fn save_image(
    app: tauri::AppHandle,
    asset: Option<String>,
    src: Option<String>,
    name: Option<String>,
    mime: Option<String>,
    target: Option<String>,
) -> CmdResult<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || save_image_sync(&app, &app.state::<AppState>(), asset, src, name, mime, target))
        .await
        .map_err(other)?
}

const MAX_SAVE_IMAGE_BYTES: usize = 100 * 1024 * 1024;

fn save_image_sync(
    app: &tauri::AppHandle,
    state: &AppState,
    asset: Option<String>,
    src: Option<String>,
    name: Option<String>,
    mime: Option<String>,
    target: Option<String>,
) -> CmdResult<Option<String>> {
    let sha = asset
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| src.as_deref().and_then(extract_asset_hash));

    let (local_path, bytes, source_mime) = if let Some(sha) = sha {
        let (path, stored_mime) = lock(state)?
            .asset_file(sha)?
            .ok_or_else(|| other("[not-here] this file is not on this device"))?;
        (Some(path), None, Some(stored_mime))
    } else if let Some(url) = src.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if url.starts_with("data:") {
            let (data_mime, data) = decode_data_url(url).ok_or_else(|| other("invalid data image URL"))?;
            (None, Some(data), data_mime)
        } else if url.starts_with("http://") || url.starts_with("https://") {
            let (http_mime, data) = download_remote_image(url)?;
            (None, Some(data), http_mime)
        } else {
            return Err(other("unsupported image source"));
        }
    } else {
        return Err(other("missing image source"));
    };

    let mut head = [0u8; 512];
    let head_len = if let Some(path) = &local_path {
        std::fs::File::open(path).and_then(|mut f| f.read(&mut head)).unwrap_or(0)
    } else if let Some(data) = &bytes {
        let n = data.len().min(head.len());
        head[..n].copy_from_slice(&data[..n]);
        n
    } else {
        0
    };

    let resolved_mime = detect_image_mime(&head[..head_len])
        .map(str::to_owned)
        .or_else(|| source_mime.filter(|m| !m.is_empty() && m != "application/octet-stream"))
        .or_else(|| mime.filter(|m| !m.is_empty() && m != "application/octet-stream"))
        .unwrap_or_else(|| "image/png".to_owned());

    let file_name = image_file_name(name.as_deref(), src.as_deref(), &resolved_mime);
    #[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(unused_variables))]
    let save_target = if target.as_deref() == Some("files") { "files" } else { "photos" };

    #[cfg(target_os = "android")]
    {
        use tauri_plugin_folio_apk::ApkExt;
        if let Some(path) = local_path {
            return app.apk().save_image(&path, &file_name, &resolved_mime, save_target).map_err(other);
        }
        let data = bytes.ok_or_else(|| other("missing image bytes"))?;
        static TEMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let temp_name = format!("folio-save-{}-{}.tmp", now_ms(), TEMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
        let temp_path = std::env::temp_dir().join(temp_name);
        std::fs::write(&temp_path, &data).map_err(other)?;
        let res = app.apk().save_image(&temp_path, &file_name, &resolved_mime, save_target);
        let _ = std::fs::remove_file(&temp_path);
        return res.map_err(other);
    }

    #[cfg(target_os = "ios")]
    {
        let data = match (local_path, bytes) {
            (Some(path), _) => std::fs::read(&path).map_err(other)?,
            (None, Some(data)) => data,
            (None, None) => return Err(other("missing image bytes")),
        };
        if save_target == "files" {
            let saved = ios::save_to_files(app, &file_name, &data).map_err(other)?;
            return Ok(saved.then(|| "files".to_owned()));
        }
        ios::save_to_photos(app, &data).map_err(other)?;
        return Ok(Some("photos".to_owned()));
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use tauri_plugin_dialog::DialogExt;
        let ext = ext_for_mime(&resolved_mime);
        let Some(picked) = app.dialog().file().set_file_name(&file_name).add_filter("Image", &[ext]).blocking_save_file() else {
            return Ok(None);
        };
        let dest = picked.into_path().map_err(other)?;
        if let Some(path) = local_path {
            std::fs::copy(&path, &dest).map_err(other)?;
        } else if let Some(data) = bytes {
            std::fs::write(&dest, data).map_err(other)?;
        }
        Ok(Some(dest.display().to_string()))
    }
}

fn extract_asset_hash(src: &str) -> Option<&str> {
    let raw = src
        .strip_prefix("folio-asset://localhost/")
        .or_else(|| src.strip_prefix("http://folio-asset.localhost/"))
        .or_else(|| src.strip_prefix("https://folio-asset.localhost/"))?;
    let hash = raw.split(['?', '#']).next()?.trim_end_matches('/');
    (hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit())).then_some(hash)
}

fn download_remote_image(url: &str) -> CmdResult<(Option<String>, Vec<u8>)> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(15))
        .timeout_read(std::time::Duration::from_secs(30))
        .build();
    let response = agent.get(url).call().map_err(other)?;
    let mime = response
        .header("Content-Type")
        .and_then(|v| v.split(';').next())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| s.starts_with("image/"));
    let mut data = Vec::new();
    response
        .into_reader()
        .take((MAX_SAVE_IMAGE_BYTES + 1) as u64)
        .read_to_end(&mut data)
        .map_err(other)?;
    if data.len() > MAX_SAVE_IMAGE_BYTES {
        return Err(other("image is larger than 100 MB"));
    }
    Ok((mime, data))
}

fn detect_image_mime(head: &[u8]) -> Option<&'static str> {
    if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if head.starts_with(b"\xff\xd8\xff") {
        return Some("image/jpeg");
    }
    if head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if head.len() >= 12 && &head[..4] == b"RIFF" && &head[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if head.starts_with(b"BM") {
        return Some("image/bmp");
    }
    if head.len() >= 12 && &head[4..8] == b"ftyp" {
        let brand = &head[8..12];
        if brand == b"avif" || brand == b"avis" {
            return Some("image/avif");
        }
        if matches!(brand, b"heic" | b"heix" | b"hevc" | b"hevx" | b"heim" | b"heis") {
            return Some("image/heic");
        }
    }
    if let Ok(text) = std::str::from_utf8(head) {
        let trimmed = text.trim_start_matches('\u{feff}').trim_start();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("<svg") || (lower.starts_with("<?xml") && lower.contains("<svg")) {
            return Some("image/svg+xml");
        }
    }
    None
}

fn ext_for_mime(mime: &str) -> &'static str {
    match mime.to_ascii_lowercase().as_str() {
        "image/jpeg" | "image/jpg" => "jpg",
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/heic" | "image/heif" => "heic",
        "image/avif" => "avif",
        "image/svg+xml" => "svg",
        "image/bmp" => "bmp",
        _ => "png",
    }
}

fn has_image_ext(name: &str) -> bool {
    let Some((_, ext)) = name.rsplit_once('.') else {
        return false;
    };
    matches!(ext.to_ascii_lowercase().as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp" | "heic" | "heif" | "avif" | "svg" | "bmp")
}

fn image_file_name(name: Option<&str>, src: Option<&str>, mime: &str) -> String {
    let url_name = src.and_then(|s| {
        if s.starts_with("data:")
            || s.starts_with("folio-asset://")
            || s.starts_with("http://folio-asset.localhost/")
            || s.starts_with("https://folio-asset.localhost/")
        {
            return None;
        }
        let path = s.split(['?', '#']).next().unwrap_or(s);
        let seg = path.rsplit('/').next().unwrap_or("").trim();
        (!seg.is_empty()).then_some(seg)
    });
    let raw = name.map(str::trim).filter(|s| !s.is_empty()).or(url_name).unwrap_or("");
    let cleaned = folio_io::file_stem(raw);
    let base = if cleaned.is_empty() { "folio-image".to_owned() } else { cleaned };
    if has_image_ext(&base) { base } else { format!("{base}.{}", ext_for_mime(mime)) }
}

fn decode_data_url(url: &str) -> Option<(Option<String>, Vec<u8>)> {
    let rest = url.strip_prefix("data:")?;
    let (meta, payload) = rest.split_once(',')?;
    let mut parts = meta.split(';');
    let first = parts.next().unwrap_or("").trim();
    let mime = (!first.is_empty() && first.contains('/')).then(|| first.to_ascii_lowercase());
    let is_b64 = meta.split(';').any(|p| p.trim().eq_ignore_ascii_case("base64"));
    let bytes = if is_b64 { decode_base64(payload)? } else { percent_decode(payload) };
    Some((mime, bytes))
}

fn decode_base64(input: &str) -> Option<Vec<u8>> {
    let mut clean = Vec::with_capacity(input.len());
    for b in input.bytes() {
        if !b.is_ascii_whitespace() {
            clean.push(b);
        }
    }
    if clean.len() % 4 != 0 {
        return None;
    }
    let val = |b: u8| -> Option<u32> {
        match b {
            b'A'..=b'Z' => Some((b - b'A') as u32),
            b'a'..=b'z' => Some((b - b'a' + 26) as u32),
            b'0'..=b'9' => Some((b - b'0' + 52) as u32),
            b'+' | b'-' => Some(62),
            b'/' | b'_' => Some(63),
            _ => None,
        }
    };
    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    for chunk in clean.chunks_exact(4) {
        let a = val(chunk[0])?;
        let b = val(chunk[1])?;
        let pad_c = chunk[2] == b'=';
        let pad_d = chunk[3] == b'=';
        if pad_c && !pad_d {
            return None;
        }
        let c = if pad_c { 0 } else { val(chunk[2])? };
        let d = if pad_d { 0 } else { val(chunk[3])? };
        let n = (a << 18) | (b << 12) | (c << 6) | d;
        out.push(((n >> 16) & 0xff) as u8);
        if !pad_c {
            out.push(((n >> 8) & 0xff) as u8);
        }
        if !pad_d {
            out.push((n & 0xff) as u8);
        }
    }
    Some(out)
}

fn percent_decode(input: &str) -> Vec<u8> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = ((bytes[i + 1] as char).to_digit(16), (bytes[i + 2] as char).to_digit(16))
        {
            out.push(((hi << 4) | lo) as u8);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    out
}

#[cfg(target_os = "ios")]
mod ios {
    use std::collections::HashMap;
    use std::ffi::{CStr, c_char, c_void};
    use std::sync::{Mutex, Once, OnceLock, mpsc};
    use tauri::{Manager, Runtime};

    #[link(name = "objc")]
    unsafe extern "C" {
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn objc_allocateClassPair(superclass: *mut c_void, name: *const c_char, extra_bytes: usize) -> *mut c_void;
        fn objc_registerClassPair(cls: *mut c_void);
        fn class_addMethod(cls: *mut c_void, name: *mut c_void, imp: *const c_void, types: *const c_char) -> bool;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn objc_msgSend();
    }

    #[link(name = "UIKit", kind = "framework")]
    unsafe extern "C" {
        fn UIImageWriteToSavedPhotosAlbum(
            image: *mut c_void,
            completion_target: *mut c_void,
            completion_selector: *mut c_void,
            context_info: *mut c_void,
        );
    }

    extern "C" fn did_finish_saving(target: *mut c_void, _cmd: *mut c_void, _image: *mut c_void, error: *mut c_void, ctx: *mut c_void) {
        unsafe {
            if !ctx.is_null() {
                let tx = Box::from_raw(ctx as *mut mpsc::Sender<Result<(), String>>);
                let result = if error.is_null() {
                    Ok(())
                } else {
                    let msg_ptr: unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                    let desc = msg_ptr(error, sel_registerName(c"localizedDescription".as_ptr()));
                    let utf8: unsafe extern "C" fn(*mut c_void, *mut c_void) -> *const c_char = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                    let cstr = if desc.is_null() { std::ptr::null() } else { utf8(desc, sel_registerName(c"UTF8String".as_ptr())) };
                    let msg = if cstr.is_null() {
                        "could not save image to Photos".to_owned()
                    } else {
                        CStr::from_ptr(cstr).to_string_lossy().into_owned()
                    };
                    Err(msg)
                };
                let _ = tx.send(result);
            }
            if !target.is_null() {
                let release: unsafe extern "C" fn(*mut c_void, *mut c_void) = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                release(target, sel_registerName(c"release".as_ptr()));
            }
        }
    }

    fn target_class() -> *mut c_void {
        static INIT: Once = Once::new();
        static mut CLS: *mut c_void = std::ptr::null_mut();
        INIT.call_once(|| unsafe {
            let existing = objc_getClass(c"FolioPhotoSaveTarget".as_ptr());
            if !existing.is_null() {
                CLS = existing;
                return;
            }
            let super_cls = objc_getClass(c"NSObject".as_ptr());
            let cls = objc_allocateClassPair(super_cls, c"FolioPhotoSaveTarget".as_ptr(), 0);
            if !cls.is_null() {
                class_addMethod(
                    cls,
                    sel_registerName(c"image:didFinishSavingWithError:contextInfo:".as_ptr()),
                    did_finish_saving as *const c_void,
                    c"v@:@@^v".as_ptr(),
                );
                objc_registerClassPair(cls);
                CLS = cls;
            }
        });
        unsafe { CLS }
    }

    pub fn save_to_photos<R: Runtime>(app: &tauri::AppHandle<R>, bytes: &[u8]) -> Result<(), String> {
        let (tx, rx) = mpsc::channel::<Result<(), String>>();
        let owned = bytes.to_vec();
        app.run_on_main_thread(move || unsafe {
            let msg_ptr: unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            let msg_release: unsafe extern "C" fn(*mut c_void, *mut c_void) = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            let alloc_data = msg_ptr(objc_getClass(c"NSData".as_ptr()), sel_registerName(c"alloc".as_ptr()));
            let init_data: unsafe extern "C" fn(*mut c_void, *mut c_void, *const c_void, usize) -> *mut c_void =
                std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            let ns_data = init_data(
                alloc_data,
                sel_registerName(c"initWithBytes:length:".as_ptr()),
                owned.as_ptr().cast(),
                owned.len(),
            );
            if ns_data.is_null() {
                let _ = tx.send(Err("could not allocate image data".to_owned()));
                return;
            }
            let alloc_img = msg_ptr(objc_getClass(c"UIImage".as_ptr()), sel_registerName(c"alloc".as_ptr()));
            let init_img: unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> *mut c_void =
                std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            let ui_image = init_img(alloc_img, sel_registerName(c"initWithData:".as_ptr()), ns_data);
            msg_release(ns_data, sel_registerName(c"release".as_ptr()));
            if ui_image.is_null() {
                let _ = tx.send(Err("this image format cannot be saved to Photos".to_owned()));
                return;
            }
            let cls = target_class();
            let target = if cls.is_null() {
                std::ptr::null_mut()
            } else {
                let a = msg_ptr(cls, sel_registerName(c"alloc".as_ptr()));
                msg_ptr(a, sel_registerName(c"init".as_ptr()))
            };
            if target.is_null() {
                msg_release(ui_image, sel_registerName(c"release".as_ptr()));
                let _ = tx.send(Err("could not start photo save".to_owned()));
                return;
            }
            let ctx = Box::into_raw(Box::new(tx)) as *mut c_void;
            UIImageWriteToSavedPhotosAlbum(
                ui_image,
                target,
                sel_registerName(c"image:didFinishSavingWithError:contextInfo:".as_ptr()),
                ctx,
            );
            msg_release(ui_image, sel_registerName(c"release".as_ptr()));
        })
        .map_err(|e| e.to_string())?;

        rx.recv().map_err(|_| "saving image was cancelled".to_owned())?
    }

    fn picker_waiters() -> &'static Mutex<HashMap<usize, mpsc::Sender<Result<bool, String>>>> {
        static WAITERS: OnceLock<Mutex<HashMap<usize, mpsc::Sender<Result<bool, String>>>>> = OnceLock::new();
        WAITERS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn finish_picker(target: *mut c_void, result: Result<bool, String>) {
        if target.is_null() {
            return;
        }
        if let Some(tx) = picker_waiters().lock().unwrap_or_else(|e| e.into_inner()).remove(&(target as usize)) {
            let _ = tx.send(result);
        }
        unsafe {
            let release: unsafe extern "C" fn(*mut c_void, *mut c_void) = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            release(target, sel_registerName(c"release".as_ptr()));
        }
    }

    extern "C" fn did_pick_docs(target: *mut c_void, _cmd: *mut c_void, _picker: *mut c_void, _urls: *mut c_void) {
        finish_picker(target, Ok(true));
    }

    extern "C" fn was_cancelled(target: *mut c_void, _cmd: *mut c_void, _picker: *mut c_void) {
        finish_picker(target, Ok(false));
    }

    fn picker_delegate_class() -> *mut c_void {
        static INIT: Once = Once::new();
        static mut CLS: *mut c_void = std::ptr::null_mut();
        INIT.call_once(|| unsafe {
            let existing = objc_getClass(c"FolioDocPickerDelegate".as_ptr());
            if !existing.is_null() {
                CLS = existing;
                return;
            }
            let super_cls = objc_getClass(c"NSObject".as_ptr());
            let cls = objc_allocateClassPair(super_cls, c"FolioDocPickerDelegate".as_ptr(), 0);
            if !cls.is_null() {
                class_addMethod(
                    cls,
                    sel_registerName(c"documentPicker:didPickDocumentsAtURLs:".as_ptr()),
                    did_pick_docs as *const c_void,
                    c"v@:@@".as_ptr(),
                );
                class_addMethod(
                    cls,
                    sel_registerName(c"documentPickerWasCancelled:".as_ptr()),
                    was_cancelled as *const c_void,
                    c"v@:@".as_ptr(),
                );
                objc_registerClassPair(cls);
                CLS = cls;
            }
        });
        unsafe { CLS }
    }

    pub fn save_to_files<R: Runtime>(app: &tauri::AppHandle<R>, file_name: &str, bytes: &[u8]) -> Result<bool, String> {
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let dir = std::env::temp_dir().join(format!(
            "folio-save-files-{}",
            SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let file_path = dir.join(file_name);
        if let Err(e) = std::fs::write(&file_path, bytes) {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(e.to_string());
        }

        let Some(window) = app.get_webview_window("main") else {
            let _ = std::fs::remove_dir_all(&dir);
            return Err("main window not found".to_owned());
        };
        let path_str = file_path.to_string_lossy().into_owned();
        let (tx, rx) = mpsc::channel::<Result<bool, String>>();
        let present = window.with_webview(move |webview| unsafe {
            let msg_ptr: unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            let msg_release: unsafe extern "C" fn(*mut c_void, *mut c_void) = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            let ui_window = msg_ptr(webview.inner(), sel_registerName(c"window".as_ptr()));
            let mut top_vc = if ui_window.is_null() {
                std::ptr::null_mut()
            } else {
                msg_ptr(ui_window, sel_registerName(c"rootViewController".as_ptr()))
            };
            while !top_vc.is_null() {
                let next = msg_ptr(top_vc, sel_registerName(c"presentedViewController".as_ptr()));
                if next.is_null() {
                    break;
                }
                top_vc = next;
            }
            if top_vc.is_null() {
                let _ = tx.send(Err("could not open file picker".to_owned()));
                return;
            }

            let ns_str_alloc = msg_ptr(objc_getClass(c"NSString".as_ptr()), sel_registerName(c"alloc".as_ptr()));
            let init_str: unsafe extern "C" fn(*mut c_void, *mut c_void, *const c_void, usize, usize) -> *mut c_void =
                std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            // NSUTF8StringEncoding = 4
            let ns_path = init_str(
                ns_str_alloc,
                sel_registerName(c"initWithBytes:length:encoding:".as_ptr()),
                path_str.as_ptr().cast(),
                path_str.len(),
                4,
            );
            if ns_path.is_null() {
                let _ = tx.send(Err("invalid path".to_owned()));
                return;
            }
            let url_alloc = msg_ptr(objc_getClass(c"NSURL".as_ptr()), sel_registerName(c"alloc".as_ptr()));
            let init_url: unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> *mut c_void =
                std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            let ns_url = init_url(url_alloc, sel_registerName(c"initFileURLWithPath:".as_ptr()), ns_path);
            msg_release(ns_path, sel_registerName(c"release".as_ptr()));
            if ns_url.is_null() {
                let _ = tx.send(Err("could not create file URL".to_owned()));
                return;
            }

            let arr_alloc = msg_ptr(objc_getClass(c"NSArray".as_ptr()), sel_registerName(c"alloc".as_ptr()));
            let init_arr: unsafe extern "C" fn(*mut c_void, *mut c_void, *const *mut c_void, usize) -> *mut c_void =
                std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            let ns_urls = init_arr(
                arr_alloc,
                sel_registerName(c"initWithObjects:count:".as_ptr()),
                &ns_url as *const *mut c_void,
                1,
            );
            msg_release(ns_url, sel_registerName(c"release".as_ptr()));
            if ns_urls.is_null() {
                let _ = tx.send(Err("could not prepare file list".to_owned()));
                return;
            }

            let picker_cls = objc_getClass(c"UIDocumentPickerViewController".as_ptr());
            let picker_alloc = msg_ptr(picker_cls, sel_registerName(c"alloc".as_ptr()));
            let init_picker: unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void, bool) -> *mut c_void =
                std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            let picker = init_picker(
                picker_alloc,
                sel_registerName(c"initForExportingURLs:asCopy:".as_ptr()),
                ns_urls,
                true,
            );
            msg_release(ns_urls, sel_registerName(c"release".as_ptr()));
            if picker.is_null() {
                let _ = tx.send(Err("could not create file picker".to_owned()));
                return;
            }

            let del_cls = picker_delegate_class();
            let delegate = if del_cls.is_null() {
                std::ptr::null_mut()
            } else {
                let a = msg_ptr(del_cls, sel_registerName(c"alloc".as_ptr()));
                msg_ptr(a, sel_registerName(c"init".as_ptr()))
            };
            if delegate.is_null() {
                msg_release(picker, sel_registerName(c"release".as_ptr()));
                let _ = tx.send(Err("could not initialize file picker".to_owned()));
                return;
            }

            picker_waiters().lock().unwrap_or_else(|e| e.into_inner()).insert(delegate as usize, tx);
            let set_del: unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void) =
                std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            set_del(picker, sel_registerName(c"setDelegate:".as_ptr()), delegate);

            let present_fn: unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void, bool, *mut c_void) =
                std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            present_fn(
                top_vc,
                sel_registerName(c"presentViewController:animated:completion:".as_ptr()),
                picker,
                true,
                std::ptr::null_mut(),
            );
            msg_release(picker, sel_registerName(c"release".as_ptr()));
        });

        let result = match present {
            Ok(()) => rx.recv().map_err(|_| "file picker closed".to_owned())?,
            Err(e) => Err(e.to_string()),
        };
        let _ = std::fs::remove_dir_all(&dir);
        result
    }
}

/// Which of these files this device has.
#[tauri::command]
pub fn asset_have(state: tauri::State<AppState>, sha256s: Vec<String>) -> CmdResult<Vec<String>> {
    let store = lock(&state)?;
    let mut here = Vec::new();
    for sha in sha256s {
        if store.asset_file(&sha)?.is_some() {
            here.push(sha);
        }
    }
    Ok(here)
}

/// Hourly, with the backup check: marks files no card uses and deletes
/// those unused long enough.
pub fn sweep(state: &AppState) {
    match lock(state).map(|mut s| s.sweep_assets(now_ms())) {
        Ok(Ok(_)) => {}
        Ok(Err(e)) => tracing::error!(error = %e, "sweeping files failed"),
        Err(e) => tracing::error!(error = %e, "sweeping files failed"),
    }
}

/// `folio-asset://localhost/<sha256>` (`http://folio-asset.localhost/…` on
/// Windows and Android). Answered off the main thread.
pub fn protocol<R: Runtime>(ctx: UriSchemeContext<'_, R>, request: HttpRequest<Vec<u8>>, responder: UriSchemeResponder) {
    let app = ctx.app_handle().clone();
    std::thread::spawn(move || {
        let response = serve(&app.state::<AppState>(), &request).unwrap_or_else(|status| {
            HttpResponse::builder().status(status).header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*").body(Vec::new()).expect("response")
        });
        responder.respond(response);
    });
}

fn serve(state: &AppState, request: &HttpRequest<Vec<u8>>) -> Result<HttpResponse<Vec<u8>>, StatusCode> {
    let sha256 = request.uri().path().trim_start_matches('/');
    let found = lock(state).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?.asset_file(sha256).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let (path, mime) = found.ok_or(StatusCode::NOT_FOUND)?;
    let mut file = std::fs::File::open(&path).map_err(|_| StatusCode::NOT_FOUND)?;
    let len = file.metadata().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?.len();
    let builder = HttpResponse::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        // The content of a hash never changes.
        .header(header::CACHE_CONTROL, "max-age=31536000, immutable")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    let range = request.headers().get(header::RANGE).and_then(|v| v.to_str().ok()).and_then(|v| parse_range(v, len));
    let read = |file: &mut std::fs::File, start: u64, n: u64| -> Result<Vec<u8>, StatusCode> {
        let mut out = vec![0u8; n as usize];
        file.seek(SeekFrom::Start(start)).and_then(|_| file.read_exact(&mut out)).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        Ok(out)
    };
    match range {
        Some((start, end)) => {
            let body = read(&mut file, start, end - start + 1)?;
            builder
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
                .body(body)
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
        }
        None => builder.body(read(&mut file, 0, len)?).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR),
    }
}

/// `bytes=a-b`, `bytes=a-` or `bytes=-n` within a file of `len` bytes, as
/// an inclusive range; None for anything else (the whole file is sent).
fn parse_range(value: &str, len: u64) -> Option<(u64, u64)> {
    let spec = value.strip_prefix("bytes=")?;
    if spec.contains(',') || len == 0 {
        return None;
    }
    let (a, b) = spec.split_once('-')?;
    let (start, end) = match (a.trim(), b.trim()) {
        ("", n) => {
            let n: u64 = n.parse().ok()?;
            (len.saturating_sub(n), len - 1)
        }
        (a, "") => (a.parse().ok()?, len - 1),
        (a, b) => (a.parse().ok()?, b.parse::<u64>().ok()?.min(len - 1)),
    };
    (start <= end && start < len).then_some((start, end))
}

/// HEIC → JPEG with the system's ImageIO, keeping the photo's metadata
/// (orientation included).
mod heic {
    use folio_store::Incoming;

    /// HEIF brands of photos (ISO/IEC 23008-12); AVIF is left alone.
    const BRANDS: [&[u8; 4]; 6] = [b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis"];

    pub fn is_heic(head: &[u8], name: &str, mime: &str) -> bool {
        let by_bytes = head.len() >= 12 && &head[4..8] == b"ftyp" && BRANDS.iter().any(|b| &head[8..12] == *b);
        let lower = name.to_lowercase();
        by_bytes || matches!(mime, "image/heic" | "image/heif") || lower.ends_with(".heic") || lower.ends_with(".heif")
    }

    /// The name with a .jpg extension.
    pub fn jpeg_name(name: &str) -> String {
        let stem = std::path::Path::new(name).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        format!("{}.jpg", if stem.is_empty() { "photo" } else { &stem })
    }

    /// None when the file is not HEIC or this system cannot convert it.
    pub fn convert(file: &Incoming, name: &str, mime: &str) -> Option<Result<(Incoming, String), String>> {
        let mut head = [0u8; 12];
        let n = std::fs::File::open(file.path()).and_then(|mut f| std::io::Read::read(&mut f, &mut head)).unwrap_or(0);
        if !is_heic(&head[..n], name, mime) {
            return None;
        }
        convert_heic(file).map(|r| r.map(|jpeg| (jpeg, jpeg_name(name))))
    }

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    fn convert_heic(file: &Incoming) -> Option<Result<Incoming, String>> {
        let run = || -> Result<Incoming, String> {
            let bytes = std::fs::read(file.path()).map_err(|e| e.to_string())?;
            let jpeg = imageio::to_jpeg(&bytes, 0.9).ok_or("ImageIO could not convert it")?;
            let dir = file.path().parent().and_then(|p| p.parent()).ok_or("no assets folder")?;
            let mut out = Incoming::create(dir).map_err(|e| e.to_string())?;
            out.write(&jpeg).map_err(|e| e.to_string())?;
            Ok(out)
        };
        Some(run())
    }

    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    fn convert_heic(_file: &Incoming) -> Option<Result<Incoming, String>> {
        None
    }

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    mod imageio {
        use std::ffi::c_void;

        type Ref = *const c_void;
        const UTF8: u32 = 0x0800_0100;
        const DOUBLE: isize = 13;

        #[link(name = "CoreFoundation", kind = "framework")]
        unsafe extern "C" {
            static kCFTypeDictionaryKeyCallBacks: c_void;
            static kCFTypeDictionaryValueCallBacks: c_void;
            fn CFDataCreate(alloc: Ref, bytes: *const u8, len: isize) -> Ref;
            fn CFDataCreateMutable(alloc: Ref, capacity: isize) -> Ref;
            fn CFDataGetLength(data: Ref) -> isize;
            fn CFDataGetBytePtr(data: Ref) -> *const u8;
            fn CFStringCreateWithCString(alloc: Ref, s: *const std::ffi::c_char, encoding: u32) -> Ref;
            fn CFNumberCreate(alloc: Ref, kind: isize, value: *const c_void) -> Ref;
            fn CFDictionaryCreate(alloc: Ref, keys: *const Ref, values: *const Ref, n: isize, kcb: *const c_void, vcb: *const c_void) -> Ref;
            fn CFRelease(r: Ref);
        }

        #[link(name = "ImageIO", kind = "framework")]
        unsafe extern "C" {
            static kCGImageDestinationLossyCompressionQuality: Ref;
            fn CGImageSourceCreateWithData(data: Ref, options: Ref) -> Ref;
            fn CGImageSourceGetCount(src: Ref) -> usize;
            fn CGImageSourceGetPrimaryImageIndex(src: Ref) -> usize;
            fn CGImageDestinationCreateWithData(data: Ref, kind: Ref, count: usize, options: Ref) -> Ref;
            fn CGImageDestinationAddImageFromSource(dest: Ref, src: Ref, index: usize, properties: Ref);
            fn CGImageDestinationFinalize(dest: Ref) -> bool;
        }

        /// Releases a Core Foundation object when dropped.
        struct Owned(Ref);
        impl Drop for Owned {
            fn drop(&mut self) {
                if !self.0.is_null() {
                    // SAFETY: a +1 reference from a Create function.
                    unsafe { CFRelease(self.0) }
                }
            }
        }

        /// The primary image as JPEG at `quality` (0–1), with its metadata.
        pub fn to_jpeg(bytes: &[u8], quality: f64) -> Option<Vec<u8>> {
            // SAFETY: Core Foundation / ImageIO calls with live arguments;
            // every created object is released by `Owned`.
            unsafe {
                let data = Owned(CFDataCreate(std::ptr::null(), bytes.as_ptr(), bytes.len() as isize));
                let src = Owned(CGImageSourceCreateWithData(data.0, std::ptr::null()));
                if src.0.is_null() || CGImageSourceGetCount(src.0) == 0 {
                    return None;
                }
                let out = Owned(CFDataCreateMutable(std::ptr::null(), 0));
                let jpeg = Owned(CFStringCreateWithCString(std::ptr::null(), c"public.jpeg".as_ptr(), UTF8));
                let dest = Owned(CGImageDestinationCreateWithData(out.0, jpeg.0, 1, std::ptr::null()));
                if dest.0.is_null() {
                    return None;
                }
                let q = Owned(CFNumberCreate(std::ptr::null(), DOUBLE, (&quality as *const f64).cast()));
                let keys = [kCGImageDestinationLossyCompressionQuality];
                let values = [q.0];
                let props = Owned(CFDictionaryCreate(
                    std::ptr::null(),
                    keys.as_ptr(),
                    values.as_ptr(),
                    1,
                    &kCFTypeDictionaryKeyCallBacks,
                    &kCFTypeDictionaryValueCallBacks,
                ));
                CGImageDestinationAddImageFromSource(dest.0, src.0, CGImageSourceGetPrimaryImageIndex(src.0), props.0);
                if !CGImageDestinationFinalize(dest.0) {
                    return None;
                }
                let len = CFDataGetLength(out.0) as usize;
                Some(std::slice::from_raw_parts(CFDataGetBytePtr(out.0), len).to_vec())
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn recognises_heic_by_content_or_name() {
            let mut head = [0u8; 12];
            head[4..8].copy_from_slice(b"ftyp");
            head[8..12].copy_from_slice(b"heic");
            assert!(is_heic(&head, "IMG_1.bin", ""));
            head[8..12].copy_from_slice(b"avif");
            assert!(!is_heic(&head, "a.avif", "image/avif"));
            assert!(is_heic(b"", "IMG_2.HEIC", ""));
            assert!(is_heic(b"", "x", "image/heif"));
            assert!(!is_heic(b"\x89PNG\r\n\x1a\n....", "a.png", "image/png"));
            assert_eq!(jpeg_name("IMG_2.HEIC"), "IMG_2.jpg");
            assert_eq!(jpeg_name(""), "photo.jpg");
        }

        /// Converts a real HEIC photo made by the system's own encoder.
        #[cfg(target_os = "macos")]
        #[test]
        fn converts_a_heic_photo_to_jpeg() {
            let dir = tempfile::tempdir().unwrap();
            let png = dir.path().join("a.png");
            let heic_path = dir.path().join("a.heic");
            // A 2×1 PNG.
            std::fs::write(&png, b"\x89\x50\x4e\x47\x0d\x0a\x1a\x0a\x00\x00\x00\x0d\x49\x48\x44\x52\x00\x00\x00\x02\x00\x00\x00\x01\x08\x02\x00\x00\x00\x7b\x40\xe8\xdd\x00\x00\x00\x0d\x49\x44\x41\x54\x78\x9c\x63\xf8\xcf\x00\x04\xff\x01\x07\x00\x01\xff\xe2\x23\x9e\x59\x00\x00\x00\x00\x49\x45\x4e\x44\xae\x42\x60\x82").unwrap();
            let ok = std::process::Command::new("sips").args(["-s", "format", "heic"]).arg(&png).arg("--out").arg(&heic_path).output().map(|o| o.status.success()).unwrap_or(false);
            if !ok {
                eprintln!("sips cannot write HEIC here; skipped");
                return;
            }
            let bytes = std::fs::read(&heic_path).unwrap();
            assert!(is_heic(&bytes[..12], "a.heic", ""));
            let jpeg = imageio::to_jpeg(&bytes, 0.9).expect("converted");
            assert_eq!(&jpeg[..3], b"\xff\xd8\xff", "a JPEG");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{decode_data_url, detect_image_mime, extract_asset_hash, image_file_name, parse_range};

    #[test]
    fn byte_ranges() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range("bytes=900-", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=990-2000", 1000), Some((990, 999)));
        assert_eq!(parse_range("bytes=1000-", 1000), None);
        assert_eq!(parse_range("bytes=5-1", 1000), None);
        assert_eq!(parse_range("bytes=0-1,5-6", 1000), None);
        assert_eq!(parse_range("items=0-1", 1000), None);
    }

    #[test]
    fn detects_image_mimes_and_names() {
        assert_eq!(detect_image_mime(b"\x89PNG\r\n\x1a\nxxxx"), Some("image/png"));
        assert_eq!(detect_image_mime(b"\xff\xd8\xff\xe0xxxx"), Some("image/jpeg"));
        assert_eq!(detect_image_mime(b"RIFF\x00\x00\x00\x00WEBP"), Some("image/webp"));
        assert_eq!(detect_image_mime(b"GIF89a..."), Some("image/gif"));
        assert_eq!(detect_image_mime(b"<svg xmlns='x'></svg>"), Some("image/svg+xml"));

        assert_eq!(image_file_name(Some("shot"), None, "image/png"), "shot.png");
        assert_eq!(image_file_name(Some("shot.jpg"), None, "image/jpeg"), "shot.jpg");
        assert_eq!(image_file_name(None, Some("https://example.com/a/cat.webp?w=2"), "image/webp"), "cat.webp");
        let hash = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        assert_eq!(image_file_name(None, Some(&format!("folio-asset://localhost/{hash}")), "image/jpeg"), "folio-image.jpg");
        assert_eq!(extract_asset_hash(&format!("http://folio-asset.localhost/{hash}")), Some(hash));
        assert_eq!(extract_asset_hash(&format!("folio-asset://localhost/{hash}")), Some(hash));
        assert_eq!(extract_asset_hash("https://example.com/a.png"), None);
    }

    #[test]
    fn decodes_base64_and_text_data_urls() {
        let (mime, bytes) = decode_data_url("data:image/png;base64,iVBORw==").unwrap();
        assert_eq!(mime.as_deref(), Some("image/png"));
        assert_eq!(bytes, b"\x89PNG");

        let (svg_mime, svg) = decode_data_url("data:image/svg+xml;charset=utf-8,%3Csvg%20/%3E").unwrap();
        assert_eq!(svg_mime.as_deref(), Some("image/svg+xml"));
        assert_eq!(svg, b"<svg />");
    }
}
