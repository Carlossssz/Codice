mod archive;
mod collections;
mod library;
mod page_maps;
mod reading_items;
#[cfg(test)]
mod tests;

use library::{Book, Library, Metadata, Result};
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
    state.delete(&id)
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
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let library =
                Library::open(&app.path().app_local_data_dir()?).map_err(std::io::Error::other)?;
            app.manage(library);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            preflight_epub,
            preflight_chunk,
            receive_external_epub,
            import_book,
            list_books,
            delete_book,
            record_book_open,
            read_book,
            edit_book,
            save_position,
            get_preferences,
            set_preferences,
            web_search,
            collections::list_collections,
            collections::create_collection,
            collections::rename_collection,
            collections::delete_collection,
            collections::set_membership,
            reading_items::list_reading_items,
            reading_items::add_reading_item,
            reading_items::remove_reading_item,
            page_maps::get_page_map,
            page_maps::save_page_map
        ])
        .run(tauri::generate_context!())
        .expect("Falha ao iniciar o leitor");
}
