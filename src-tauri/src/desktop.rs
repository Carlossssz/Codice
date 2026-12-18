//! What the Android app does on its native side (the FolioWidget channel),
//! for the Windows app: saving a
//! copy of a book to Downloads, showing it in the Explorer, and updating the
//! app from the project's GitHub releases (the installer, codice-setup.exe).

use crate::library::{Library, Result};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

/// A file name for the book, from its title, without characters Windows refuses.
fn file_name(title: &str, extension: &str) -> String {
    let clean: String = title.chars()
        .map(|c| if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control() { ' ' } else { c })
        .collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    let clean = clean.trim_end_matches('.').chars().take(120).collect::<String>();
    format!("{}.{extension}", if clean.is_empty() { "Livro".into() } else { clean })
}

/// The first free name in the folder: "Título.epub", "Título (2).epub"…
fn free_path(dir: &Path, name: &str) -> PathBuf {
    let path = dir.join(name);
    if !path.exists() {
        return path;
    }
    let (stem, extension) = name.rsplit_once('.').unwrap_or((name, ""));
    (2..).map(|n| dir.join(format!("{stem} ({n}).{extension}"))).find(|path| !path.exists()).expect("a free name")
}

/// Copies a downloaded book to Downloads\Códice, like Download/Códice on Android.
#[tauri::command]
pub async fn book_file_save(app: AppHandle, id: String, title: String) -> Result<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source = app.state::<Library>().book_file(&id)?;
        let extension = source.extension().and_then(|e| e.to_str()).unwrap_or("epub").to_string();
        let dir = app.path().download_dir().map_err(|e| e.to_string())?.join("Códice");
        std::fs::create_dir_all(&dir).map_err(|e| format!("Falha ao criar a pasta: {e}"))?;
        let target = free_path(&dir, &file_name(&title, &extension));
        std::fs::copy(&source, &target).map_err(|e| format!("Falha ao salvar o livro: {e}"))?;
        Ok(target.to_string_lossy().into_owned())
    }).await.map_err(|e| e.to_string())?
}

/// Opens the Explorer on a copy of the book in Downloads\Códice, selected,
/// ready to be sent or moved (Android opens its share sheet instead).
#[tauri::command]
pub async fn book_file_show(app: AppHandle, id: String, title: String) -> Result<()> {
    let path = book_file_save(app, id, title).await?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe").raw_arg(format!("/select,\"{path}\"")).spawn()
            .map_err(|e| format!("Falha ao abrir o Explorador de Arquivos: {e}"))?;
    }
    #[cfg(not(windows))]
    let _ = path;
    Ok(())
}

// Updates, as AppUpdater.kt does on Android: github.com/<repo>/releases/latest
// redirects to the newest tag (no API, which limits requests per address).
const RELEASES: &str = "https://github.com/Carlossssz/Codice/releases";
const INSTALLER: &str = "codice-setup.exe";

/// The release last offered: its installer's address.
static OFFERED: Mutex<Option<String>> = Mutex::new(None);

fn version_code(version: &str) -> Option<u64> {
    let parts: Vec<u64> = version.trim_start_matches('v').split('.').map(|part| part.parse().ok()).collect::<Option<_>>()?;
    (parts.len() == 3).then(|| parts[0] * 1_000_000 + parts[1] * 1_000 + parts[2])
}

fn agent(redirects: u32) -> ureq::Agent {
    ureq::AgentBuilder::new().redirects(redirects).timeout_connect(std::time::Duration::from_secs(10))
        .timeout_read(std::time::Duration::from_secs(30)).build()
}

/// Looks for a newer release with a Windows installer. Replies like Android
/// does, for updates.ts: available, current or offline.
#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<Value> {
    let current = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let probe = match agent(0).get(&format!("{RELEASES}/latest")).call() {
            Ok(response) => response,
            Err(ureq::Error::Status(_, response)) => response,
            Err(ureq::Error::Transport(_)) => return Ok(json!({ "state": "offline", "current": current })),
        };
        let location = probe.header("location").unwrap_or_default().to_string();
        let Some(tag) = location.rsplit('/').next().filter(|tag| tag.starts_with('v')) else {
            return Ok(json!({ "state": "current", "current": current }));
        };
        let version = tag.trim_start_matches('v').to_string();
        if version_code(&version).zip(version_code(&current)).is_none_or(|(new, old)| new <= old) {
            return Ok(json!({ "state": "current", "current": current }));
        }
        let base = format!("{RELEASES}/download/{tag}");
        let size = match agent(5).head(&format!("{base}/{INSTALLER}")).call() {
            Ok(response) => response.header("content-length").and_then(|size| size.parse::<u64>().ok()).unwrap_or(0),
            // A release made before the Windows app has no installer.
            Err(_) => return Ok(json!({ "state": "current", "current": current })),
        };
        let notes = agent(5).get(&format!("{base}/notes.md")).call().ok()
            .and_then(|response| response.into_string().ok()).unwrap_or_default();
        *OFFERED.lock().unwrap() = Some(format!("{base}/{INSTALLER}"));
        Ok(json!({ "state": "available", "current": current, "version": version, "notes": notes, "size": size }))
    }).await.map_err(|e| e.to_string())?
}

/// Deletes the installer an update left in the temporary folder (pedido do
/// Carlos). The installer reopens the app (/R) before it ends, so the file may
/// still be in use for a few seconds: it tries again for up to a minute.
pub fn remove_old_installer() {
    let path = std::env::temp_dir().join(INSTALLER);
    if !path.exists() {
        return;
    }
    std::thread::spawn(move || {
        for _ in 0..30 {
            if std::fs::remove_file(&path).is_ok() || !path.exists() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_secs(2));
        }
    });
}

/// Downloads the installer offered by update_check, reporting progress as
/// "codice-update" events, runs it and closes the app so it can be replaced.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<()> {
    let url = OFFERED.lock().unwrap().clone().ok_or("Nenhuma atualização disponível.")?;
    let current = app.package_info().version.to_string();
    let emit = {
        let app = app.clone();
        move |reply: Value| { let _ = app.emit("codice-update", reply); }
    };
    let downloaded = {
        let emit = emit.clone();
        let current = current.clone();
        tauri::async_runtime::spawn_blocking(move || -> Result<PathBuf> {
            let response = agent(5).get(&url).call().map_err(|e| match e {
                ureq::Error::Status(code, _) => format!("O GitHub respondeu com erro {code}."),
                ureq::Error::Transport(_) => "Sem conexão para baixar a atualização.".into(),
            })?;
            let total = response.header("content-length").and_then(|size| size.parse::<u64>().ok()).unwrap_or(0);
            let path = std::env::temp_dir().join(INSTALLER);
            let mut file = std::fs::File::create(&path).map_err(|e| format!("Falha ao salvar a atualização: {e}"))?;
            let mut reader = response.into_reader();
            let mut buffer = vec![0u8; 64 * 1024];
            let (mut done, mut shown) = (0u64, u64::MAX);
            loop {
                let read = std::io::Read::read(&mut reader, &mut buffer).map_err(|e| format!("A transferência foi interrompida: {e}"))?;
                if read == 0 {
                    break;
                }
                std::io::Write::write_all(&mut file, &buffer[..read]).map_err(|e| format!("Falha ao salvar a atualização: {e}"))?;
                done += read as u64;
                let percent = if total > 0 { done * 100 / total } else { 0 };
                if percent != shown {
                    shown = percent;
                    emit(json!({ "state": "downloading", "current": current, "progress": percent }));
                }
            }
            if total > 0 && done != total {
                return Err("A atualização chegou incompleta.".into());
            }
            Ok(path)
        }).await.map_err(|e| e.to_string())?
    };
    let path = match downloaded {
        Ok(path) => path,
        Err(message) => {
            emit(json!({ "state": "error", "current": current, "message": message }));
            return Err(message);
        }
    };
    emit(json!({ "state": "installing", "current": current }));
    // The installer (NSIS) replaces the app, in its passive mode with a
    // progress bar, keeps the shortcuts as they are (/UPDATE) and opens it
    // again (/R) when done.
    std::process::Command::new(&path).args(["/P", "/UPDATE", "/R"]).spawn()
        .map_err(|e| format!("Falha ao abrir o instalador: {e}"))?;
    std::thread::sleep(std::time::Duration::from_millis(400));
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_books_for_windows() {
        assert_eq!(file_name("Dom Casmurro", "epub"), "Dom Casmurro.epub");
        assert_eq!(file_name("A/B: c?", "pdf"), "A B c.pdf");
        assert_eq!(file_name("...", "epub"), "Livro.epub");
        assert_eq!(version_code("v0.12.3"), Some(12_003));
        assert_eq!(version_code("1.2"), None);
    }
}

/// Books opened from the Explorer ("Abrir com" or a double click), waiting for
/// the page: copied where receive_external_epub reads Android's shares.
pub struct OpenedFiles(pub Mutex<Vec<Value>>);

/// Takes the .epub and .pdf paths among a launch's arguments: those of this
/// launch, or of a second launch passed on by the single-instance plugin.
pub fn receive_files(app: &AppHandle, args: &[String]) {
    use sha2::Digest;
    for arg in args.iter().skip(1) {
        let path = Path::new(arg);
        let extension = path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase);
        if !matches!(extension.as_deref(), Some("epub" | "pdf")) || !path.is_file() {
            continue;
        }
        let seed = format!("{arg}{:?}{}", std::time::SystemTime::now(), std::process::id());
        let token: String = sha2::Sha256::digest(seed.as_bytes())[..16].iter().map(|b| format!("{b:02x}")).collect();
        let Ok(dir) = app.path().app_cache_dir().map(|dir| dir.join("external-epub")) else { continue };
        if std::fs::create_dir_all(&dir).is_err() || std::fs::copy(path, dir.join(format!("{token}.epub"))).is_err() {
            continue;
        }
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let file = json!({ "token": token, "name": name });
        app.state::<OpenedFiles>().0.lock().unwrap().push(file);
        let _ = app.emit("codice-open-file", ());
        if let Some(window) = app.get_webview_window("main") {
            // Windows only: Android has no minimized window (nor this method).
            #[cfg(desktop)]
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }
}

/// The books opened from outside since the page last asked.
#[tauri::command]
pub fn opened_files(app: AppHandle) -> Vec<Value> {
    std::mem::take(&mut *app.state::<OpenedFiles>().0.lock().unwrap())
}

/// The window's title bar in black, like the app (pedido do Carlos,
/// 18/12/2026): the dark mode for the buttons, then the caption's own color
/// (Windows 11; Windows 10 keeps its dark grey).
#[cfg(windows)]
pub fn black_title_bar(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE};
    let Ok(hwnd) = window.hwnd() else { return };
    let set = |attribute: i32, value: u32| unsafe {
        DwmSetWindowAttribute(hwnd.0 as _, attribute as u32, &value as *const u32 as _, std::mem::size_of::<u32>() as u32);
    };
    set(DWMWA_USE_IMMERSIVE_DARK_MODE, 1);
    // In focus and out of it alike: not the accent color (green here) nor grey.
    set(DWMWA_CAPTION_COLOR, 0x0000_0000); // COLORREF: 0x00BBGGRR
    set(DWMWA_BORDER_COLOR, 0x001F_252A); // the app's line color, #2a251f
    set(DWMWA_TEXT_COLOR, 0x00E3_F0F8); // the app's light text, #f8f0e3
}
