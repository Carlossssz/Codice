use crate::library::{now_ms, Library, Result};
use rusqlite::params;
use serde::Serialize;
use tauri::State;

#[derive(Serialize)]
pub struct Collection {
    id: String,
    name: String,
    books: Vec<String>,
}

pub(crate) fn checked_name(name: &str) -> Result<&str> {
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

/// Something changed here that Drive does not have yet.
fn touched(tx: &rusqlite::Transaction) -> Result<()> {
    tx.execute("UPDATE collections_sync SET dirty=1 WHERE singleton=1", []).map_err(|e| e.to_string())?;
    Ok(())
}

fn change<T>(state: &Library, run: impl FnOnce(&rusqlite::Transaction, i64) -> Result<T>) -> Result<T> {
    let mut db = state.db()?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    let value = run(&tx, now_ms())?;
    touched(&tx)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(value)
}

#[tauri::command]
pub fn create_collection(state: State<Library>, name: String) -> Result<String> {
    let name = checked_name(&name)?.to_string();
    change(&state, |tx, now| {
        tx.query_row(
            "INSERT INTO collections(id,name,updated_at) VALUES(lower(hex(randomblob(16))),?1,?2) RETURNING id",
            params![name, now],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn rename_collection(state: State<Library>, id: String, name: String) -> Result<()> {
    let name = checked_name(&name)?.to_string();
    change(&state, |tx, now| {
        let changed = tx
            .execute("UPDATE collections SET name=?2, updated_at=?3 WHERE id=?1", params![id, name, now])
            .map_err(|e| e.to_string())?;
        if changed == 0 {
            return Err("Coleção ausente.".into());
        }
        Ok(())
    })
}

#[tauri::command]
pub fn delete_collection(state: State<Library>, id: String) -> Result<()> {
    change(&state, |tx, now| {
        tx.execute("DELETE FROM collections WHERE id=?1", [&id]).map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO collection_deletions(id,deleted_at) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET deleted_at=excluded.deleted_at",
            params![id, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[tauri::command]
pub fn set_membership(
    state: State<Library>,
    collection_id: String,
    book_id: String,
    included: bool,
) -> Result<()> {
    change(&state, |tx, now| {
        if included {
            tx.execute(
                "INSERT INTO memberships(collection_id,book_id,updated_at) VALUES(?1,?2,?3) ON CONFLICT DO UPDATE SET updated_at=excluded.updated_at",
                params![collection_id, book_id, now],
            )
            .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM membership_removals WHERE collection_id=?1 AND book_id=?2", params![collection_id, book_id])
                .map_err(|e| e.to_string())?;
        } else {
            tx.execute("DELETE FROM memberships WHERE collection_id=?1 AND book_id=?2", params![collection_id, book_id])
                .map_err(|e| e.to_string())?;
            tx.execute(
                "INSERT INTO membership_removals(collection_id,book_id,removed_at) VALUES(?1,?2,?3)
                 ON CONFLICT(collection_id,book_id) DO UPDATE SET removed_at=excluded.removed_at",
                params![collection_id, book_id, now],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    })
}
