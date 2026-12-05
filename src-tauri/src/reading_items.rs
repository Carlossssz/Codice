use crate::library::{check_cfi, Library, Result};
use rusqlite::params;
use serde::Serialize;
use tauri::State;

#[derive(Serialize)]
pub struct ReadingItem {
    id: i64,
    cfi: String,
    label: String,
    excerpt: String,
    color: Option<String>,
}

#[tauri::command]
pub fn list_reading_items(state: State<Library>, book_id: String) -> Result<Vec<ReadingItem>> {
    let db = state.db()?;
    let mut query = db
        .prepare(
            "SELECT id,cfi,label,excerpt,color FROM reading_items WHERE book_id=? ORDER BY id DESC",
        )
        .map_err(|e| e.to_string())?;
    let items = query
        .query_map([book_id], |row| {
            Ok(ReadingItem {
                id: row.get(0)?,
                cfi: row.get(1)?,
                label: row.get(2)?,
                excerpt: row.get(3)?,
                color: row.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?;
    items
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn add_reading_item(
    state: State<Library>,
    book_id: String,
    cfi: String,
    label: String,
    excerpt: String,
    color: Option<String>,
) -> Result<()> {
    check_cfi(&cfi)?;
    let label = label.trim();
    let excerpt = excerpt.trim();
    if label.is_empty() || label.chars().count() > 250 || excerpt.chars().count() > 8000 {
        return Err("Título ou citação fora do tamanho permitido.".into());
    }
    let color = if excerpt.is_empty() {
        None
    } else {
        let color = color.as_deref().unwrap_or("#f4cc55");
        if !color
            .strip_prefix('#')
            .is_some_and(|hex| hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err("Cor de destaque inválida.".into());
        }
        Some(color.to_ascii_lowercase())
    };
    state
        .db()?
        .execute(
            "INSERT INTO reading_items(book_id,cfi,label,excerpt,color) VALUES(?1,?2,?3,?4,?5)
         ON CONFLICT(book_id,cfi,excerpt) DO UPDATE SET color=excluded.color",
            params![book_id, cfi, label, excerpt, color],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn remove_reading_item(state: State<Library>, book_id: String, id: i64) -> Result<()> {
    state
        .db()?
        .execute(
            "DELETE FROM reading_items WHERE book_id=?1 AND id=?2",
            params![book_id, id],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}
