mod archive;
mod categories;
mod collections;
mod desktop;
mod google_desktop;
mod drive;
mod drive_data;
mod feed;
mod era;
mod library;
mod page_maps;
mod profiles;
mod reading_items;
mod reviews;
mod reading_sessions;
pub(crate) mod startup_log;
mod translate;
#[cfg(test)]
mod tests;

use library::{Book, BookState, Library, Metadata, Result};
use std::{fs, io::Read};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    Manager, State,
};
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
async fn preflight_epub(app: tauri::AppHandle, request: Request<'_>) -> Result<String> {
    let bytes = match request.body() {
        InvokeBody::Raw(b) if b.len() <= archive::MAX_INPUT => b.clone(),
        InvokeBody::Json(serde_json::Value::Array(values))
            if values.len() <= archive::MAX_INPUT =>
        {
            values
                .iter()
                .map(|v| {
                    v.as_u64()
                        .and_then(|n| u8::try_from(n).ok())
                        .ok_or_else(|| "Bytes EPUB inválidos.".to_string())
                })
                .collect::<Result<Vec<_>>>()?
        }
        _ => return Err("Forneça um arquivo EPUB de até 64 MiB.".into()),
    };
    tauri::async_runtime::spawn_blocking(move || app.state::<Library>().stage(&bytes))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn preflight_chunk(
    app: tauri::AppHandle,
    transfer: String,
    offset: usize,
    total: usize,
    bytes: Vec<u8>,
) -> Result<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Library>()
            .receive_chunk(&transfer, offset, total, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn receive_external_epub(app: tauri::AppHandle, token: String) -> Result<Response> {
    if token.len() != 32 || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("Identificador de EPUB recebido inválido.".into());
    }
    let path = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("external-epub")
        .join(format!("{token}.epub"));
    tauri::async_runtime::spawn_blocking(move || {
        let mut packet = vec![0; 64];
        let read = fs::File::open(&path).and_then(|file| {
            file.take(archive::MAX_INPUT as u64 + 1)
                .read_to_end(&mut packet)
        });
        let size = read.map_err(|e| format!("Falha ao ler o EPUB recebido: {e}"));
        let _ = fs::remove_file(&path);
        if size? > archive::MAX_INPUT {
            return Err("O limite de importação é de 64 MiB por arquivo.".into());
        }
        let id = app.state::<Library>().stage(&packet[64..])?;
        // The response starts with the 64-byte content hash, followed by the validated EPUB.
        packet[..64].copy_from_slice(id.as_bytes());
        Ok(Response::new(packet))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportedPages {
    layout_key: String,
    map_json: String,
}

#[tauri::command]
fn import_book(
    state: State<Library>,
    id: String,
    title: String,
    author: String,
    publisher: String,
    language: String,
    description: String,
    cover: Option<String>,
    pages: Option<ImportedPages>,
) -> Result<String> {
    state.import(
        id,
        Metadata {
            title,
            author,
            publisher,
            language,
            description,
            cover,
        },
        pages
            .as_ref()
            .map(|pages| (pages.layout_key.as_str(), pages.map_json.as_str())),
    )
}
#[tauri::command]
fn delete_book(state: State<Library>, id: String) -> Result<()> {
    state.delete(&id, true)?;
    categories::forget_book(&state.root, &id);
    Ok(())
}
#[tauri::command]
fn widget_snapshot(state: State<Library>, reading: Option<serde_json::Value>) -> Result<()> {
    state.widget_snapshot()?;
    match reading {
        Some(reading) => state.reading_widget(&reading),
        None => Ok(()),
    }
}
#[tauri::command]
fn list_books(state: State<Library>) -> Result<Vec<Book>> {
    state.list()
}
#[tauri::command]
fn record_book_open(state: State<Library>, id: String) -> Result<()> {
    state.record_open(&id)
}
#[tauri::command]
async fn read_book(app: tauri::AppHandle, id: String) -> Result<Response> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Library>().read(&id).map(Response::new)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
fn edit_book(
    state: State<Library>,
    id: String,
    title: String,
    author: String,
    cover: Option<String>,
) -> Result<()> {
    state.edit(&id, &title, &author, cover.as_deref())
}
#[tauri::command]
fn save_position(state: State<Library>, id: String, cfi: String) -> Result<()> {
    state.save_position(&id, &cfi)
}
/// Status or percentage changed on this device (kept by the page), to be sent to Drive.
#[tauri::command]
fn set_book_state(state: State<Library>, id: String, status: Option<String>, progress: Option<i64>) -> Result<()> {
    state.set_state(&id, status.as_deref(), progress)
}
#[tauri::command]
fn seed_book_states(state: State<Library>, states: Vec<BookState>) -> Result<()> {
    state.seed_states(&states)
}
#[tauri::command]
fn list_book_states(state: State<Library>) -> Result<Vec<BookState>> {
    state.states()
}
#[tauri::command]
fn get_preferences(state: State<Library>) -> Result<Option<String>> {
    state.get_preferences()
}
#[tauri::command]
fn set_preferences(state: State<Library>, json: String) -> Result<()> {
    state.set_preferences(&json)
}
#[tauri::command]
fn web_search(app: tauri::AppHandle, query: String) -> Result<()> {
    let query = query.trim();
    if query.is_empty() || query.len() > 8192 {
        return Err("Selecione até 8192 bytes de texto.".into());
    }
    let url = url::Url::parse_with_params("https://www.google.com/search", &[("q", query)])
        .map_err(|e| e.to_string())?;
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Windows: one app at a time. Opening a book from the Explorer while the
    // app is open passes it to the open window.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _| desktop::receive_files(app, &args)));
    builder
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // Right after an update the previous process may still hold the
            // database for a moment: try again before giving up.
            let root = app.path().app_local_data_dir()?;
            let mut attempt = 0;
            let library = loop {
                match Library::open(&root) {
                    Ok(library) => break library,
                    Err(e) => {
                        startup_log::note(&root, &format!("a biblioteca não abriu (tentativa {}): {e}", attempt + 1));
                        attempt += 1;
                        if attempt == 5 {
                            return Err(std::io::Error::other(e).into());
                        }
                        std::thread::sleep(std::time::Duration::from_millis(600));
                    }
                }
            };
            app.manage(library);
            app.manage(drive::Drive::new());
            app.manage(era::Era::new(app.handle()).map_err(std::io::Error::other)?);
            app.manage(desktop::OpenedFiles(Default::default()));
            // Automated tests on Windows: the window opens off the screen and
            // without the focus (with "visible": false in the test config).
            #[cfg(all(desktop, debug_assertions))]
            if std::env::var_os("CODICE_TEST_OFFSCREEN").is_some() {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_skip_taskbar(true);
                    let _ = window.set_position(tauri::PhysicalPosition::new(-8000, 0));
                    let _ = window.set_focusable(false);
                    let _ = window.show();
                }
            }
            #[cfg(desktop)]
            desktop::receive_files(app.handle(), &std::env::args().collect::<Vec<_>>());
            #[cfg(desktop)]
            desktop::remove_old_installer();
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                desktop::black_title_bar(&window);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            preflight_epub,
            desktop::opened_files,
            desktop::book_file_save,
            desktop::book_file_show,
            desktop::update_check,
            desktop::update_install,
            google_desktop::google_desktop_available,
            google_desktop::google_desktop_connect,
            google_desktop::google_desktop_token,
            google_desktop::google_desktop_disconnect,
            translate::translate_text,
            preflight_chunk,
            receive_external_epub,
            import_book,
            list_books,
            widget_snapshot,
            delete_book,
            record_book_open,
            read_book,
            edit_book,
            save_position,
            set_book_state,
            seed_book_states,
            list_book_states,
            get_preferences,
            set_preferences,
            web_search,
            collections::list_collections,
            collections::create_collection,
            collections::rename_collection,
            collections::delete_collection,
            collections::set_membership,
            categories::list_categories,
            categories::create_category,
            categories::rename_category,
            categories::delete_category,
            categories::set_category_book,
            reviews::book_reviews,
            reviews::set_book_review,
            reviews::remove_book_review,
            reading_items::list_reading_items,
            reading_items::add_reading_item,
            reading_items::remove_reading_item,
            reading_sessions::record_reading_session,
            reading_sessions::reset_reading_sessions,
            reading_sessions::list_reading_sessions,
            page_maps::get_page_map,
            page_maps::save_page_map,
            era::era_open,
            era::font_list,
            era::font_import,
            era::font_delete,
            era::era_close,
            era::era_render,
            era::era_outline,
            era::era_page_xpath,
            era::era_pages_of,
            era::era_page_text,
            era::era_xpath_at,
            era::era_range_boxes,
            era::era_links,
            era::era_search,
            era::era_search_boxes,
            era::era_legacy_ratio,
            era::pdf_details,
            era::pdf_cover,
            drive::cloud_account,
            drive::cloud_set_account,
            drive::drive_sync,
            drive::drive_pending,
            drive::drive_export,
            drive::drive_auto_export,
            drive::drive_set_auto_export,
            drive::drive_download,
            drive::drive_trash_pending,
            drive::remove_download,
            profiles::profile_state,
            profiles::profile_create,
            profiles::profile_rename,
            profiles::profile_set_icon,
            profiles::profiles_book_reading,
            profiles::profiles_book_reading_fetch,
            profiles::profiles_ranking,
            profiles::profiles_ranking_fetch,
            profiles::profile_delete,
            profiles::profile_activate,
            profiles::profile_leave,
            profiles::profiles_sync

        ])
        .run(tauri::generate_context!())
        .expect("Falha ao iniciar o leitor");
}
