use crate::library::{Library, Result};
use rusqlite::params;
use serde::Serialize;
use tauri::State;

#[derive(Serialize)]
pub struct Collection {
    id: String,
    name: String,
    books: Vec<String>,
}

fn checked_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 200 {
        return Err("Use entre 1 e 200 caracteres para o nome da coleção.".into());
    }
    Ok(name)
}

#[tauri::command]
pub fn list_collections(state: State<Library>) -> Result<Vec<Collection>> {
    let db = state.db()?;
    let mut query = db.prepare("SELECT c.id,c.name,m.book_id FROM collections c LEFT JOIN memberships m ON c.id=m.collection_id ORDER BY c.name COLLATE NOCASE,c.id,m.book_id").map_err(|e| e.to_string())?;
    let mut rows = query.query([]).map_err(|e| e.to_string())?;
    let mut items: Vec<Collection> = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let id: String = row.get(0).map_err(|e| e.to_string())?;
        if !items.last().is_some_and(|c| c.id == id) {
            let name = row.get(1).map_err(|e| e.to_string())?;
            items.push(Collection {
                id,
                name,
                books: vec![],
            });
        }
        if let Some(book) = row.get::<_, Option<String>>(2).map_err(|e| e.to_string())? {
            items.last_mut().unwrap().books.push(book);
        }
    }
    Ok(items)
}

#[tauri::command]
pub fn create_collection(state: State<Library>, name: String) -> Result<String> {
    state
        .db()?
        .query_row(
            "INSERT INTO collections(id,name) VALUES(lower(hex(randomblob(16))),?1) RETURNING id",
            [checked_name(&name)?],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn rename_collection(state: State<Library>, id: String, name: String) -> Result<()> {
    let changed = state
        .db()?
        .execute(
            "UPDATE collections SET name=?2 WHERE id=?1",
            params![id, checked_name(&name)?],
        )
        .map_err(|e| e.to_string())?;
    if changed == 0 {
        return Err("Coleção ausente.".into());
    }
    Ok(())
}

#[tauri::command]
pub fn delete_collection(state: State<Library>, id: String) -> Result<()> {
    state
        .db()?
        .execute("DELETE FROM collections WHERE id=?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn set_membership(
    state: State<Library>,
    collection_id: String,
    book_id: String,
    included: bool,
) -> Result<()> {
    let query = if included {
        "INSERT INTO memberships(collection_id,book_id) VALUES(?1,?2) ON CONFLICT DO NOTHING"
    } else {
        "DELETE FROM memberships WHERE collection_id=?1 AND book_id=?2"
    };
    state
        .db()?
        .execute(query, params![collection_id, book_id])
        .map_err(|e| e.to_string())?;
    Ok(())
}
