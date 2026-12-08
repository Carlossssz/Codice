//! What of a book goes to Drive besides its EPUB, and how a copy from another
//! device joins the one here. Each kind is a small JSON file in the app's
//! hidden Drive folder, so that reading a few pages sends a few hundred bytes:
//!
//! - state: status, percentage and position; the newest change wins;
//! - items: quotes and bookmarks, joined item by item; a deletion is kept so
//!   that another device does not bring the item back;
//! - colors: ink, paper and the saved appearances; the newest change wins;
//! - collections: each collection and each book in one, joined like items.
//!
//! These functions only read and write the database; drive.rs moves the files.

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::library::{check_cfi, check_state, colors_of, is_finished, Library, Result};

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct StateData {
    pub version: u32,
    pub id: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: i64,
    pub status: Option<String>,
    pub progress: Option<i64>,
    /// The reading position: ReadEra-style JSON with the engine's XPointer,
    /// which every device turns into its own page.
    pub position: Option<String>,
    /// When it was marked as read; older versions of the app leave it out.
    #[serde(default, rename = "finishedAt", skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<i64>,
}

/// This device's state of a book, and whether it changed since it was sent.
pub fn local_state(library: &Library, id: &str) -> Result<Option<(StateData, bool)>> {
    library
        .db()?
        .query_row(
            "SELECT s.status, s.progress, s.updated_at, s.dirty, p.cfi, s.finished_at FROM book_state s LEFT JOIN positions p ON p.book_id=s.book_id WHERE s.book_id=?1",
            [id],
            |r| {
                Ok((
                    StateData { version: 1, id: id.into(), status: r.get(0)?, progress: r.get(1)?, updated_at: r.get(2)?, position: r.get(4)?, finished_at: r.get(5)? },
                    r.get::<_, i64>(3)? != 0,
                ))
            },
        )
        .optional()
        .map_err(err)
}

/// Takes the state from another device when it is newer than this one.
pub fn apply_state(library: &Library, data: &StateData) -> Result<bool> {
    check_state(data.status.as_deref(), data.progress)?;
    if let Some(position) = &data.position {
        check_cfi(position)?;
    }
    let mut db = library.db()?;
    let tx = db.transaction().map_err(err)?;
    let changed = tx
        .execute(
            "INSERT INTO book_state(book_id,status,progress,updated_at,dirty,finished_at)
             SELECT ?1,?2,?3,?4,0,CASE WHEN ?6 THEN COALESCE(?5,?4) END WHERE EXISTS(SELECT 1 FROM books WHERE id=?1)
             ON CONFLICT(book_id) DO UPDATE SET status=excluded.status, progress=excluded.progress, updated_at=excluded.updated_at, dirty=0,
                finished_at=CASE WHEN ?6 THEN COALESCE(?5, book_state.finished_at, excluded.updated_at) END
             WHERE book_state.updated_at < excluded.updated_at",
            params![data.id, data.status, data.progress, data.updated_at, data.finished_at, is_finished(data.status.as_deref(), data.progress)],
        )
        .map_err(err)?
        > 0;
    if changed {
        if let Some(position) = &data.position {
            tx.execute(
                "INSERT INTO positions(book_id,cfi) VALUES(?1,?2) ON CONFLICT(book_id) DO UPDATE SET cfi=excluded.cfi, updated_at=unixepoch()",
                params![data.id, position],
            )
            .map_err(err)?;
        }
    }
    tx.commit().map_err(err)?;
    Ok(changed)
}

/// Sent: unless the state changed again meanwhile.
pub fn state_sent(library: &Library, data: &StateData) -> Result<()> {
    library
        .db()?
        .execute("UPDATE book_state SET dirty=0 WHERE book_id=?1 AND updated_at=?2", params![data.id, data.updated_at])
        .map_err(err)?;
    Ok(())
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Item {
    pub cfi: String,
    pub excerpt: String,
    pub label: String,
    pub color: Option<String>,
    #[serde(rename = "updatedAt")]
    pub updated_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Deletion {
    pub cfi: String,
    pub excerpt: String,
    #[serde(rename = "deletedAt")]
    pub deleted_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ItemsData {
    pub version: u32,
    pub id: String,
    pub items: Vec<Item>,
    #[serde(default)]
    pub deleted: Vec<Deletion>,
}

/// This device's quotes and bookmarks of a book, in a fixed order, and
/// whether they changed since they were sent.
pub fn local_items(library: &Library, id: &str) -> Result<(ItemsData, bool)> {
    let db = library.db()?;
    let dirty: bool = db
        .query_row("SELECT items_dirty FROM books WHERE id=?1", [id], |r| r.get::<_, i64>(0))
        .optional()
        .map_err(err)?
        .is_some_and(|dirty| dirty != 0);
    let mut query = db
        .prepare("SELECT cfi,excerpt,label,color,updated_at FROM reading_items WHERE book_id=?1 ORDER BY cfi,excerpt")
        .map_err(err)?;
    let items = query
        .query_map([id], |r| Ok(Item { cfi: r.get(0)?, excerpt: r.get(1)?, label: r.get(2)?, color: r.get(3)?, updated_at: r.get(4)? }))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let mut query = db
        .prepare("SELECT cfi,excerpt,deleted_at FROM reading_item_deletions WHERE book_id=?1 ORDER BY cfi,excerpt")
        .map_err(err)?;
    let deleted = query
        .query_map([id], |r| Ok(Deletion { cfi: r.get(0)?, excerpt: r.get(1)?, deleted_at: r.get(2)? }))
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    Ok((ItemsData { version: 1, id: id.into(), items, deleted }, dirty))
}

fn valid_item(item: &Item) -> bool {
    let color_ok = match &item.color {
        None => item.excerpt.is_empty(),
        Some(color) => color.strip_prefix('#').is_some_and(|hex| hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit())),
    };
    check_cfi(&item.cfi).is_ok()
        && !item.label.trim().is_empty()
        && item.label.chars().count() <= 250
        && item.excerpt.chars().count() <= 8000
        && color_ok
}

/// Joins the quotes and bookmarks from another device with the ones here:
/// the newest version of each one wins, and so does a newer deletion.
pub fn apply_items(library: &Library, data: &ItemsData) -> Result<bool> {
    let mut db = library.db()?;
    let tx = db.transaction().map_err(err)?;
    let exists: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM books WHERE id=?1)", [&data.id], |r| r.get(0)).map_err(err)?;
    if !exists {
        return Ok(false);
    }
    let mut changed = 0;
    for deletion in data.deleted.iter().filter(|d| check_cfi(&d.cfi).is_ok() && d.excerpt.chars().count() <= 8000) {
        changed += tx
            .execute(
                "DELETE FROM reading_items WHERE book_id=?1 AND cfi=?2 AND excerpt=?3 AND updated_at<=?4",
                params![data.id, deletion.cfi, deletion.excerpt, deletion.deleted_at],
            )
            .map_err(err)?;
        tx.execute(
            "INSERT INTO reading_item_deletions(book_id,cfi,excerpt,deleted_at) VALUES(?1,?2,?3,?4)
             ON CONFLICT(book_id,cfi,excerpt) DO UPDATE SET deleted_at=MAX(deleted_at, excluded.deleted_at)",
            params![data.id, deletion.cfi, deletion.excerpt, deletion.deleted_at],
        )
        .map_err(err)?;
    }
    for item in data.items.iter().filter(|item| valid_item(item)) {
        let deleted_after: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM reading_item_deletions WHERE book_id=?1 AND cfi=?2 AND excerpt=?3 AND deleted_at>=?4)",
                params![data.id, item.cfi, item.excerpt, item.updated_at],
                |r| r.get(0),
            )
            .map_err(err)?;
        if deleted_after {
            continue;
        }
        tx.execute(
            "DELETE FROM reading_item_deletions WHERE book_id=?1 AND cfi=?2 AND excerpt=?3",
            params![data.id, item.cfi, item.excerpt],
        )
        .map_err(err)?;
        changed += tx
            .execute(
                "INSERT INTO reading_items(book_id,cfi,label,excerpt,color,updated_at) VALUES(?1,?2,?3,?4,?5,?6)
                 ON CONFLICT(book_id,cfi,excerpt) DO UPDATE SET label=excluded.label, color=excluded.color, updated_at=excluded.updated_at
                 WHERE reading_items.updated_at < excluded.updated_at",
                params![data.id, item.cfi, item.label, item.excerpt, item.color, item.updated_at],
            )
            .map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(changed > 0)
}

/// Sent: unless the quotes changed again meanwhile.
pub fn items_sent(library: &Library, sent: &ItemsData) -> Result<()> {
    let (now, _) = local_items(library, &sent.id)?;
    if now.items == sent.items && now.deleted == sent.deleted {
        library.db()?.execute("UPDATE books SET items_dirty=0 WHERE id=?1", [&sent.id]).map_err(err)?;
    }
    Ok(())
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ColorsData {
    pub version: u32,
    #[serde(rename = "updatedAt")]
    pub updated_at: i64,
    pub ink: serde_json::Value,
    pub paper: serde_json::Value,
    #[serde(rename = "colorPresets")]
    pub presets: serde_json::Value,
}

pub fn local_colors(library: &Library) -> Result<Option<(ColorsData, bool)>> {
    let row: Option<(String, i64, i64)> = library
        .db()?
        .query_row("SELECT json, colors_updated_at, colors_dirty FROM preferences WHERE singleton=1", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()
        .map_err(err)?;
    let Some((json, updated_at, dirty)) = row else {
        return Ok(None);
    };
    let colors = colors_of(&serde_json::from_str(&json).map_err(err)?);
    Ok(Some((
        ColorsData { version: 1, updated_at, ink: colors["ink"].clone(), paper: colors["paper"].clone(), presets: colors["colorPresets"].clone() },
        dirty != 0,
    )))
}

fn hex_color(value: &serde_json::Value) -> bool {
    value.as_str().and_then(|c| c.strip_prefix('#')).is_some_and(|hex| hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// Takes the colors from another device when they are newer than these.
pub fn apply_colors(library: &Library, data: &ColorsData) -> Result<bool> {
    let presets_ok = data.presets.is_null()
        || data.presets.as_array().is_some_and(|list| {
            list.len() <= 100
                && list.iter().all(|preset| {
                    preset["name"].as_str().is_some_and(|name| !name.trim().is_empty() && name.chars().count() <= 80)
                        && hex_color(&preset["ink"])
                        && hex_color(&preset["paper"])
                })
        });
    if !(data.ink.is_null() || hex_color(&data.ink)) || !(data.paper.is_null() || hex_color(&data.paper)) || !presets_ok {
        return Err("Cores do Google Drive inválidas.".into());
    }
    let mut db = library.db()?;
    let tx = db.transaction().map_err(err)?;
    let row: Option<(String, i64)> = tx
        .query_row("SELECT json, colors_updated_at FROM preferences WHERE singleton=1", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(err)?;
    if row.as_ref().is_some_and(|(_, updated_at)| *updated_at >= data.updated_at) {
        return Ok(false);
    }
    let mut json: serde_json::Value = match &row {
        Some((json, _)) => serde_json::from_str(json).map_err(err)?,
        None => serde_json::json!({}),
    };
    for (key, value) in [("ink", &data.ink), ("paper", &data.paper), ("colorPresets", &data.presets)] {
        if !value.is_null() {
            json[key] = value.clone();
        }
    }
    tx.execute(
        "INSERT INTO preferences(singleton,json,colors_updated_at,colors_dirty) VALUES(1,?1,?2,0)
         ON CONFLICT(singleton) DO UPDATE SET json=excluded.json, colors_updated_at=excluded.colors_updated_at, colors_dirty=0",
        params![json.to_string(), data.updated_at],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(true)
}

pub fn colors_sent(library: &Library, data: &ColorsData) -> Result<()> {
    library
        .db()?
        .execute("UPDATE preferences SET colors_dirty=0 WHERE singleton=1 AND colors_updated_at=?1", [data.updated_at])
        .map_err(err)?;
    Ok(())
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct CollectionEntry {
    pub id: String,
    pub name: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct CollectionDeletion {
    pub id: String,
    #[serde(rename = "deletedAt")]
    pub deleted_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Member {
    pub collection: String,
    pub book: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct MemberRemoval {
    pub collection: String,
    pub book: String,
    #[serde(rename = "removedAt")]
    pub removed_at: i64,
}

/// The collections, the books in each one, and what was deleted or taken out.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CollectionsData {
    pub version: u32,
    pub collections: Vec<CollectionEntry>,
    #[serde(default)]
    pub deleted: Vec<CollectionDeletion>,
    #[serde(default)]
    pub members: Vec<Member>,
    #[serde(default)]
    pub removed: Vec<MemberRemoval>,
}

impl CollectionsData {
    pub fn is_empty(&self) -> bool {
        self.collections.is_empty() && self.deleted.is_empty() && self.members.is_empty() && self.removed.is_empty()
    }
}

fn rows<T>(db: &rusqlite::Connection, sql: &str, map: impl FnMut(&rusqlite::Row) -> rusqlite::Result<T>) -> Result<Vec<T>> {
    let mut query = db.prepare(sql).map_err(err)?;
    let list = query.query_map([], map).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
    Ok(list)
}

/// This device's collections, in a fixed order, and whether they changed
/// since they were sent.
pub fn local_collections(library: &Library) -> Result<(CollectionsData, bool)> {
    let db = library.db()?;
    let dirty: bool = db
        .query_row("SELECT dirty FROM collections_sync WHERE singleton=1", [], |r| r.get::<_, i64>(0))
        .optional()
        .map_err(err)?
        .is_some_and(|dirty| dirty != 0);
    let collections = rows(&db, "SELECT id,name,updated_at FROM collections ORDER BY id", |r| {
        Ok(CollectionEntry { id: r.get(0)?, name: r.get(1)?, updated_at: r.get(2)? })
    })?;
    let deleted = rows(&db, "SELECT id,deleted_at FROM collection_deletions ORDER BY id", |r| {
        Ok(CollectionDeletion { id: r.get(0)?, deleted_at: r.get(1)? })
    })?;
    let members = rows(&db, "SELECT collection_id,book_id,updated_at FROM memberships ORDER BY collection_id,book_id", |r| {
        Ok(Member { collection: r.get(0)?, book: r.get(1)?, updated_at: r.get(2)? })
    })?;
    let removed = rows(&db, "SELECT collection_id,book_id,removed_at FROM membership_removals ORDER BY collection_id,book_id", |r| {
        Ok(MemberRemoval { collection: r.get(0)?, book: r.get(1)?, removed_at: r.get(2)? })
    })?;
    Ok((CollectionsData { version: 1, collections, deleted, members, removed }, dirty))
}

fn valid_key(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// Joins the collections from another device with the ones here: for each
/// collection and each book in one, the newest change wins, a deletion too.
pub fn apply_collections(library: &Library, data: &CollectionsData) -> Result<bool> {
    let mut db = library.db()?;
    let tx = db.transaction().map_err(err)?;
    let mut changed = 0;
    for deletion in data.deleted.iter().filter(|d| valid_key(&d.id)) {
        changed += tx
            .execute("DELETE FROM collections WHERE id=?1 AND updated_at<=?2", params![deletion.id, deletion.deleted_at])
            .map_err(err)?;
        tx.execute(
            "INSERT INTO collection_deletions(id,deleted_at) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET deleted_at=MAX(deleted_at, excluded.deleted_at)",
            params![deletion.id, deletion.deleted_at],
        )
        .map_err(err)?;
    }
    for collection in data.collections.iter().filter(|c| valid_key(&c.id)) {
        let Ok(name) = crate::collections::checked_name(&collection.name) else { continue };
        let deleted_after: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM collection_deletions WHERE id=?1 AND deleted_at>=?2)",
                params![collection.id, collection.updated_at],
                |r| r.get(0),
            )
            .map_err(err)?;
        if deleted_after {
            continue;
        }
        tx.execute("DELETE FROM collection_deletions WHERE id=?1", [&collection.id]).map_err(err)?;
        changed += tx
            .execute(
                "INSERT INTO collections(id,name,updated_at) VALUES(?1,?2,?3)
                 ON CONFLICT(id) DO UPDATE SET name=excluded.name, updated_at=excluded.updated_at
                 WHERE collections.updated_at < excluded.updated_at",
                params![collection.id, name, collection.updated_at],
            )
            .map_err(err)?;
    }
    for removal in data.removed.iter().filter(|r| valid_key(&r.collection) && valid_key(&r.book)) {
        changed += tx
            .execute(
                "DELETE FROM memberships WHERE collection_id=?1 AND book_id=?2 AND updated_at<=?3",
                params![removal.collection, removal.book, removal.removed_at],
            )
            .map_err(err)?;
        tx.execute(
            "INSERT INTO membership_removals(collection_id,book_id,removed_at) VALUES(?1,?2,?3)
             ON CONFLICT(collection_id,book_id) DO UPDATE SET removed_at=MAX(removed_at, excluded.removed_at)",
            params![removal.collection, removal.book, removal.removed_at],
        )
        .map_err(err)?;
    }
    for member in data.members.iter().filter(|m| valid_key(&m.collection) && valid_key(&m.book)) {
        // Only between a collection and a book that are here.
        let usable: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM collections WHERE id=?1) AND EXISTS(SELECT 1 FROM books WHERE id=?2)
                 AND NOT EXISTS(SELECT 1 FROM membership_removals WHERE collection_id=?1 AND book_id=?2 AND removed_at>=?3)",
                params![member.collection, member.book, member.updated_at],
                |r| r.get(0),
            )
            .map_err(err)?;
        if !usable {
            continue;
        }
        tx.execute(
            "DELETE FROM membership_removals WHERE collection_id=?1 AND book_id=?2",
            params![member.collection, member.book],
        )
        .map_err(err)?;
        changed += tx
            .execute(
                "INSERT INTO memberships(collection_id,book_id,updated_at) VALUES(?1,?2,?3)
                 ON CONFLICT(collection_id,book_id) DO UPDATE SET updated_at=excluded.updated_at
                 WHERE memberships.updated_at < excluded.updated_at",
                params![member.collection, member.book, member.updated_at],
            )
            .map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(changed > 0)
}

/// What goes to Drive after reading another device's copy: this device's
/// collections, plus that copy's books in a collection that are not on this
/// device yet, so that sending does not take them out for everyone.
pub fn outgoing_collections(mine: &CollectionsData, theirs: &CollectionsData) -> CollectionsData {
    let mut out = mine.clone();
    for member in &theirs.members {
        let here = mine.members.iter().any(|m| m.collection == member.collection && m.book == member.book);
        let removed = mine.removed.iter().any(|r| r.collection == member.collection && r.book == member.book && r.removed_at >= member.updated_at);
        let collection_gone = mine.deleted.iter().any(|d| d.id == member.collection);
        if !here && !removed && !collection_gone {
            out.members.push(member.clone());
        }
    }
    out.members.sort();
    out
}

/// Sent: unless the collections changed again meanwhile.
pub fn collections_sent(library: &Library, sent: &CollectionsData) -> Result<()> {
    let (now, _) = local_collections(library)?;
    if now == *sent {
        library.db()?.execute("UPDATE collections_sync SET dirty=0 WHERE singleton=1", []).map_err(err)?;
    }
    Ok(())
}

/// What a sync does with one of these files.
#[derive(Debug, PartialEq)]
pub enum Step {
    /// Send this device's copy.
    Send,
    /// Read the copy another device sent; it may still be older than this one.
    Fetch,
    Keep,
}

/// `known` is the version of the Drive file this device last sent or read.
pub fn step(local: bool, dirty: bool, remote: Option<Option<&str>>, known: Option<&str>) -> Step {
    match remote {
        Some(version) if version.is_some() && version != known => Step::Fetch,
        Some(_) if dirty => Step::Send,
        None if local => Step::Send,
        _ => Step::Keep,
    }
}
