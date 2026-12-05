use crate::library::{Library, Result};
use rusqlite::{params, OptionalExtension};
use tauri::State;

#[tauri::command]
pub fn get_page_map(
    state: State<Library>,
    book_id: String,
    layout_key: String,
) -> Result<Option<String>> {
    state
        .db()?
        .query_row(
            "SELECT map_json FROM page_maps WHERE book_id=?1 AND layout_key=?2",
            params![book_id, layout_key],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_page_map(
    state: State<Library>,
    book_id: String,
    layout_key: String,
    map_json: String,
) -> Result<()> {
    if layout_key.len() > 2048 || map_json.len() > 1 << 20 {
        return Err("Mapa de páginas excede o tamanho do cache.".into());
    }
    let mut db = state.db()?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT OR REPLACE INTO page_maps(book_id,layout_key,map_json) VALUES(?1,?2,?3)",
        params![book_id, layout_key, map_json],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM page_maps WHERE book_id=?1 AND rowid NOT IN (
            SELECT rowid FROM page_maps WHERE book_id=?1 ORDER BY rowid DESC LIMIT 8
        )",
        [&book_id],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}
