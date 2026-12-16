use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    ops::{Deref, DerefMut},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::Duration,
};
use tempfile::NamedTempFile;

use crate::archive;
pub type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Milliseconds since 1970: the clock of changes that go to Drive.
pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}

/// The reading status and percentage of a book, as the library shows them.
#[derive(serde::Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct BookState {
    pub id: String,
    pub status: Option<String>,
    pub progress: Option<i64>,
    /// When it was marked as read (milliseconds), while it is.
    #[serde(default, rename = "finishedAt")]
    pub finished_at: Option<i64>,
}

/// Read: marked so, or at 100% with no status chosen (as the library shows it).
pub(crate) fn is_finished(status: Option<&str>, progress: Option<i64>) -> bool {
    match status {
        Some(status) => status == "Lidos",
        None => progress == Some(100),
    }
}

pub(crate) fn check_state(status: Option<&str>, progress: Option<i64>) -> Result<()> {
    if status.is_some_and(|status| !["Para ler", "Em leitura", "Lidos"].contains(&status)) || progress.is_some_and(|p| !(0..=100).contains(&p)) {
        return Err("Estado de leitura inválido.".into());
    }
    Ok(())
}

/// The part of the preferences that goes to Drive: the page colors.
pub(crate) fn colors_of(json: &serde_json::Value) -> serde_json::Value {
    serde_json::json!({ "ink": json["ink"], "paper": json["paper"], "colorPresets": json["colorPresets"] })
}

/// Positions and notes are saved as ReadEra-style JSON objects that carry
/// the engine's XPointers. CFIs from the previous reader are still accepted
/// until the reader converts them.
pub(crate) fn check_cfi(cfi: &str) -> Result<()> {
    let legacy = cfi.starts_with("epubcfi(") && cfi.ends_with(')');
    let position = cfi.starts_with('{') && cfi.ends_with('}') && serde_json::from_str::<serde_json::Value>(cfi).is_ok_and(|v| v.is_object());
    if cfi.len() > 65536 || !(legacy || position) {
        return Err("Posição de leitura inválida.".into());
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Book {
    id: String,
    title: String,
    author: String,
    publisher: String,
    language: String,
    description: String,
    cover: Option<String>,
    cfi: Option<String>,
    /// The EPUB is in the private folder. Without it the book is a preview
    /// of one kept in Google Drive, downloaded when opened.
    downloaded: bool,
    /// Saved in the connected Google Drive account.
    #[serde(rename = "onDrive")]
    on_drive: bool,
    /// Asked to go to Google Drive; the next sync sends it.
    exporting: bool,
    /// "epub" or "pdf".
    format: String,
}

pub struct Metadata {
    pub title: String,
    pub author: String,
    pub publisher: String,
    pub language: String,
    pub description: String,
    pub cover: Option<String>,
}

pub(crate) fn valid_id(id: &str) -> Result<()> {
    if id.len() == 64
        && id
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    {
        Ok(())
    } else {
        Err("Identificador de livro inválido.".into())
    }
}

fn check_edit(title: &str, author: &str, cover: Option<&str>) -> Result<()> {
    if title.trim().is_empty() || title.len() > 16384 || author.len() > 16384 {
        return Err("Título ou autor inválido.".into());
    }
    if let Some(value) = cover {
        let data = value
            .strip_prefix("data:image/jpeg;base64,")
            .ok_or("Capa JPEG inválida.")?;
        if data.len() > (1 << 20) * 4 / 3 + 4 {
            return Err("Capa excede 1 MiB.".into());
        }
        let image = STANDARD.decode(data).map_err(err)?;
        if !image.starts_with(&[0xff, 0xd8, 0xff]) || image.len() > 1 << 20 {
            return Err("Capa JPEG inválida.".into());
        }
    }
    Ok(())
}

/// The data of the profile in use: every table lives in its own database
/// (profiles/<id>/library.sqlite3). The book files are shared by all profiles.
pub struct Library {
    db: Mutex<Option<Connection>>,
    pub(crate) root: PathBuf,
    /// The profiles of this device (profiles.json, profiles.rs).
    pub(crate) profiles: Mutex<crate::profiles::Store>,
    books: PathBuf,
    stage: PathBuf,
    /** What the Android widgets show, as plain files (widget_snapshot). */
    widgets: PathBuf,
}

/** Checks the library database and, if it is damaged, replaces it with a
 * copy of what can still be read; the damaged file is kept beside it. With
 * nothing readable, a new database starts and Google Drive refills it. */
fn recover_if_damaged(path: &Path) -> Result<()> {
    if !path.is_file() {
        return Ok(());
    }
    let check = Connection::open(path).and_then(|db| {
        db.busy_timeout(Duration::from_secs(5))?;
        db.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))
    });
    match check {
        Ok(answer) if answer == "ok" => return Ok(()),
        Ok(_) => {}
        // Only a damaged file is set aside. A database that is busy or could
        // not be read for another reason stays where it is: moving it would
        // hide the whole library.
        Err(rusqlite::Error::SqliteFailure(e, _))
            if matches!(e.code, rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase) => {}
        Err(e) => return Err(err(e)),
    }
    let sibling = |suffix: &str| path.with_file_name(format!("library{suffix}"));
    let recovered = sibling(".recovered.sqlite3");
    let _ = fs::remove_file(&recovered);
    let copied = Connection::open(path)
        .and_then(|db| db.execute("VACUUM INTO ?1", [recovered.to_string_lossy()]))
        .is_ok()
        && Connection::open(&recovered)
            .and_then(|db| db.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0)))
            .is_ok_and(|answer| answer == "ok");
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|t| t.as_secs())
        .unwrap_or(0);
    let kept = sibling(&format!(".damaged-{stamp}.sqlite3"));
    fs::rename(path, &kept).map_err(err)?;
    for suffix in ["-wal", "-shm"] {
        let extra = path.with_file_name(format!("library.sqlite3{suffix}"));
        if extra.exists() {
            let _ = fs::rename(&extra, kept.with_file_name(format!("{}{suffix}", kept.file_name().unwrap().to_string_lossy())));
        }
    }
    if copied {
        fs::rename(&recovered, path).map_err(err)?;
    } else {
        let _ = fs::remove_file(&recovered);
    }
    if let Some(folder) = path.parent() {
        crate::startup_log::note(folder, &format!("banco danificado guardado em {}; {}", kept.display(),
            if copied { "dados legíveis recuperados" } else { "banco novo" }));
    }
    Ok(())
}

/** Writes `text` to `path` through a temporary file, so a reader never sees
 * half of it. */
pub(crate) fn write_whole(path: &Path, text: &[u8]) -> Result<()> {
    let folder = path.parent().ok_or("caminho sem pasta")?;
    let mut file = NamedTempFile::new_in(folder).map_err(err)?;
    file.write_all(text).map_err(err)?;
    file.persist(path).map_err(err)?;
    Ok(())
}

impl Library {
    /// Opens the shared folders and the profile that was in use, if any.
    pub fn open(root: &Path) -> Result<Self> {
        let books = root.join("books");
        fs::create_dir_all(&books).map_err(err)?;
        let stage = root.join("incoming");
        fs::create_dir_all(&stage).map_err(err)?;
        // A failed metadata read or interrupted import can leave an unreferenced staging file.
        for item in fs::read_dir(&stage).map_err(err)? {
            let item = item.map_err(err)?;
            let metadata = item.metadata().map_err(err)?;
            if metadata.is_file()
                && metadata
                    .modified()
                    .ok()
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|age| age > Duration::from_secs(86400))
            {
                fs::remove_file(item.path()).map_err(err)?;
            }
        }
        let store = crate::profiles::Store::load(root)?;
        let active = store.active.clone();
        let library = Self {
            db: Mutex::new(None),
            root: root.to_path_buf(),
            profiles: Mutex::new(store),
            books,
            stage,
            widgets: root.join("widgets"),
        };
        if let Some(id) = active {
            // A profile that no longer opens sends the user to the profile list.
            if let Err(e) = crate::profiles::activate(&library, &id) {
                crate::startup_log::note(root, &format!("o perfil {id} não abriu: {e}"));
                crate::profiles::leave(&library)?;
            }
        }
        Ok(library)
    }

    /// Opens a profile's database, with its migrations, and checks what an
    /// interrupted deletion left in the shared folder.
    pub(crate) fn connect(path: &Path, books: &Path) -> Result<Connection> {
        recover_if_damaged(path)?;
        let mut db = Connection::open(path).map_err(err)?;
        db.busy_timeout(Duration::from_secs(5)).map_err(err)?;
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;")
            .map_err(err)?;
        let version: u32 = db
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .map_err(err)?;
        let migrations = [
            include_str!("../migrations/001_library.sql"),
            include_str!("../migrations/002_collections.sql"),
            include_str!("../migrations/003_reading_items.sql"),
            include_str!("../migrations/004_page_maps.sql"),
            include_str!("../migrations/005_highlight_colors.sql"),
            include_str!("../migrations/006_book_activity.sql"),
            include_str!("../migrations/007_drive.sql"),
            include_str!("../migrations/008_drive_versions.sql"),
            include_str!("../migrations/009_drive_reading.sql"),
            include_str!("../migrations/010_finished_at.sql"),
            include_str!("../migrations/011_collections_sync.sql"),
            include_str!("../migrations/012_friends.sql"),
            include_str!("../migrations/013_friend_copies.sql"),
            include_str!("../migrations/014_friend_nicknames.sql"),
            include_str!("../migrations/015_friend_invites.sql"),
            include_str!("../migrations/016_friend_removed_at.sql"),
            include_str!("../migrations/017_friend_changes.sql"),
            include_str!("../migrations/018_drive_feed.sql"),
            include_str!("../migrations/019_friend_lost.sql"),
            include_str!("../migrations/020_no_friends.sql"),
            include_str!("../migrations/021_reading_sessions.sql"),
            include_str!("../migrations/022_archived_sessions.sql"),
            include_str!("../migrations/023_reading_reset.sql"),
            include_str!("../migrations/024_book_format.sql"),
            include_str!("../migrations/025_other_profiles.sql"),
            include_str!("../migrations/026_other_reading_time.sql"),
            include_str!("../migrations/027_drive_export.sql"),
            include_str!("../migrations/028_relink_shared_books.sql"),
        ];
        if version as usize > migrations.len() {
            return Err("Esta biblioteca requer uma versão mais recente do leitor.".into());
        }
        // Friends' books read here (test builds with Amigos): migration 20
        // removes them from the catalog, and their files go below.
        let friend_copies: Vec<String> = if (13..20).contains(&version) {
            let mut query = db.prepare("SELECT id FROM books WHERE friend IS NOT NULL").map_err(err)?;
            let rows = query.query_map([], |r| r.get(0)).map_err(err)?;
            rows.collect::<rusqlite::Result<_>>().map_err(err)?
        } else {
            Vec::new()
        };
        for script in migrations.into_iter().skip(version as usize) {
            let tx = db.transaction().map_err(err)?;
            tx.execute_batch(script).map_err(err)?;
            tx.commit().map_err(err)?;
        }
        for id in friend_copies.iter().filter(|id| valid_id(id).is_ok()) {
            let _ = fs::remove_file(books.join(format!("{id}.epub")));
            let _ = fs::remove_file(books.join(format!("{id}.pdf")));
        }
        // If the app closed during deletion, the catalog decides whether
        // to restore the staged copy or finish removing it.
        for item in fs::read_dir(&books).map_err(err)? {
            let item = item.map_err(err)?;
            let name = item.file_name();
            let Some(id) = name
                .to_str()
                .and_then(|name| name.strip_prefix(".removed-"))
            else {
                continue;
            };
            if valid_id(id).is_err() || !item.file_type().map_err(err)?.is_file() {
                continue;
            }
            let exists: bool = db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM books WHERE id=?1)",
                    [id],
                    |row| row.get(0),
                )
                .map_err(err)?;
            if exists {
                let extension = if is_pdf_file(&item.path()) { "pdf" } else { "epub" };
                let original = books.join(format!("{id}.{extension}"));
                if !original.exists() {
                    fs::rename(item.path(), original).map_err(err)?;
                    continue;
                }
            }
            let _ = fs::remove_file(item.path());
        }
        Ok(db)
    }

    /// A library with a profile open, as the tests use it.
    #[cfg(test)]
    pub(crate) fn open_test(root: &Path) -> Self {
        let library = Self::open(root).unwrap();
        if !library.connected() {
            let profile = crate::profiles::create(&library, "Teste").unwrap();
            // The first profile, like the one that keeps the data from
            // before profiles: its hidden files on Drive have no mark.
            library.profiles().unwrap().profiles[0].legacy = true;
            crate::profiles::activate(&library, &profile.id).unwrap();

        }
        library
    }

    /// The profiles of this device.
    pub(crate) fn profiles(&self) -> Result<MutexGuard<'_, crate::profiles::Store>> {
        self.profiles.lock().map_err(|_| "Os perfis estão indisponíveis.".into())
    }

    /// Puts a profile's database in use (None closes it).
    pub(crate) fn set_connection(&self, db: Option<Connection>) -> Result<()> {
        *self.db.lock().map_err(|_| "O banco de dados está indisponível.")? = db;
        Ok(())
    }

    /// Whether a profile's database is in use.
    pub(crate) fn connected(&self) -> bool {
        self.db.lock().is_ok_and(|db| db.is_some())
    }

    /// The shared folder of book files.
    pub(crate) fn books_dir(&self) -> &Path {
        &self.books
    }

    /// The original details of a shared book, kept beside its file
    /// ("<id>.json"), so that every profile can list it. Each profile then
    /// keeps its own copy of them, which it can edit.
    fn sidecar(&self, id: &str) -> PathBuf {
        self.books.join(format!("{id}.json"))
    }

    pub(crate) fn write_sidecar(&self, id: &str, m: &Metadata, format: &str) -> Result<()> {
        let path = self.sidecar(id);
        if path.is_file() {
            return Ok(());
        }
        let data = serde_json::json!({
            "title": m.title, "author": m.author, "publisher": m.publisher, "language": m.language,
            "description": m.description, "cover": m.cover, "format": format,
        });
        write_whole(&path, data.to_string().as_bytes())
    }

    /// Writes the shared details of this profile's books that lack them, and
    /// adds to this profile the books another profile put in the shared folder.
    pub(crate) fn share_books(&self) -> Result<()> {
        let known: Vec<(String, Metadata, String)> = {
            let db = self.db()?;
            let mut query = db
                .prepare("SELECT id,title,author,publisher,language,description,cover,format FROM books")
                .map_err(err)?;
            let rows = query
                .query_map([], |r| {
                    Ok((r.get(0)?, Metadata {
                        title: r.get(1)?, author: r.get(2)?, publisher: r.get(3)?, language: r.get(4)?,
                        description: r.get(5)?, cover: r.get(6)?,
                    }, r.get(7)?))
                })
                .map_err(err)?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?
        };
        let ids: std::collections::HashSet<&str> = known.iter().map(|(id, _, _)| id.as_str()).collect();
        for (id, m, format) in &known {
            if self.book_path(id).is_file() {
                self.write_sidecar(id, m, format)?;
            }
        }
        let mut found = Vec::new();
        for item in fs::read_dir(&self.books).map_err(err)?.flatten() {
            let name = item.file_name().to_string_lossy().to_string();
            let Some((id, extension)) = name.split_once('.') else { continue };
            if valid_id(id).is_err() || !["epub", "pdf"].contains(&extension) || ids.contains(id) {
                continue;
            }
            let Ok(text) = fs::read(self.sidecar(id)) else { continue };
            let Ok(data) = serde_json::from_slice::<serde_json::Value>(&text) else { continue };
            found.push((id.to_string(), data, extension.to_string()));
        }
        if found.is_empty() {
            return Ok(());
        }
        let mut db = self.db()?;
        let tx = db.transaction().map_err(err)?;
        for (id, data, extension) in found {
            let text = |key: &str, limit: usize| data[key].as_str().unwrap_or("").chars().take(limit).collect::<String>();
            let title = text("title", 4096);
            let cover = data["cover"].as_str().filter(|cover| check_edit("x", "", Some(cover)).is_ok());
            tx.execute(
                "INSERT OR IGNORE INTO books(id,title,author,publisher,language,description,cover,activity_order,format)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,(SELECT COALESCE(MAX(activity_order),0)+1 FROM books),?8)",
                params![id, if title.trim().is_empty() { "Sem título".to_string() } else { title }, text("author", 4096),
                    text("publisher", 4096), text("language", 256), text("description", 65536), cover, extension],
            )
            .map_err(err)?;
        }
        // The books came without their link to Drive, which only a full sync
        // finds: the feed's shortcut must not skip it (else they look as if
        // only on this device).
        tx.execute("UPDATE drive_feed SET stale=stale+1", []).map_err(err)?;
        tx.commit().map_err(err)
    }
    /** Copies what the Android widgets need (books in the library's order,
     * with progress, and their covers) into plain files. The widgets must not
     * open the database: Android's own SQLite and this one, in one process,
     * do not see each other's file locks, which corrupts the database. */
    pub fn widget_snapshot(&self) -> Result<()> {
        let rows: Vec<(String, String, String, i64, Option<String>)> = {
            let db = self.db()?;
            let mut query = db
                .prepare("SELECT b.id,b.title,b.author,COALESCE(s.progress,0),b.cover FROM books b
                    LEFT JOIN book_state s ON s.book_id=b.id ORDER BY b.activity_order DESC,b.rowid DESC")
                .map_err(err)?;
            let rows = query
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, Option<i64>>(3)?.unwrap_or(0), r.get(4)?)))
                .map_err(err)?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?
        };
        let covers = self.widgets.join("covers");
        fs::create_dir_all(&covers).map_err(err)?;
        let mut kept = std::collections::HashSet::new();
        let mut list = Vec::new();
        for (id, title, author, progress, cover) in rows {
            if let Some(cover) = &cover {
                let file = covers.join(format!("{id}.txt"));
                if fs::read(&file).ok().as_deref() != Some(cover.as_bytes()) {
                    write_whole(&file, cover.as_bytes())?;
                }
                kept.insert(format!("{id}.txt"));
            }
            list.push(serde_json::json!({
                "id": id, "title": title, "author": author, "progress": progress, "cover": cover.is_some()
            }));
        }
        for item in fs::read_dir(&covers).map_err(err)?.flatten() {
            if !kept.contains(&item.file_name().to_string_lossy().to_string()) {
                let _ = fs::remove_file(item.path());
            }
        }
        write_whole(&self.widgets.join("books.json"), serde_json::Value::Array(list).to_string().as_bytes())?;
        // The collections, for the widget that shows one: each with its books
        // in the order of the Coleções tiles.
        let collections: Vec<(String, String, Option<String>)> = {
            let db = self.db()?;
            let mut query = db
                .prepare("SELECT c.id,c.name,m.book_id FROM collections c LEFT JOIN memberships m ON c.id=m.collection_id
                    ORDER BY c.name COLLATE NOCASE,c.id,m.book_id")
                .map_err(err)?;
            let rows = query.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(err)?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?
        };
        let mut grouped: Vec<serde_json::Value> = Vec::new();
        let mut last: Option<String> = None;
        for (id, name, book) in collections {
            if last.as_deref() != Some(id.as_str()) {
                grouped.push(serde_json::json!({ "id": id, "name": name, "books": [] }));
                last = Some(id);
            }
            if let (Some(book), Some(entry)) = (book, grouped.last_mut()) {
                entry["books"].as_array_mut().expect("books is an array").push(book.into());
            }
        }
        write_whole(&self.widgets.join("collections.json"), serde_json::Value::Array(grouped).to_string().as_bytes())?;
        // The quotes (marked passages, not bookmarks), for the quote widget.
        let quotes: Vec<serde_json::Value> = {
            let db = self.db()?;
            let mut query = db
                .prepare("SELECT r.id,r.book_id,r.excerpt,b.title,b.author FROM reading_items r JOIN books b ON b.id=r.book_id
                    WHERE r.color IS NOT NULL AND r.excerpt<>'' ORDER BY b.title COLLATE NOCASE,b.id,r.id")
                .map_err(err)?;
            let rows = query
                .query_map([], |r| {
                    Ok(serde_json::json!({
                        "id": r.get::<_, i64>(0)?, "book": r.get::<_, String>(1)?, "text": r.get::<_, String>(2)?,
                        "title": r.get::<_, String>(3)?, "author": r.get::<_, String>(4)?
                    }))
                })
                .map_err(err)?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?
        };
        write_whole(&self.widgets.join("quotes.json"), serde_json::Value::Array(quotes).to_string().as_bytes())
    }
    /// The daily goal for the reading widget (ReadingWidgets.kt): the goal
    /// now and the last days, each with its reading and its goal, as the app
    /// works them out (readingGoal.ts, widgetData).
    pub fn reading_widget(&self, reading: &serde_json::Value) -> Result<()> {
        let goal_ok = |value: &serde_json::Value| value.as_i64().is_some_and(|minutes| (1..=24 * 60).contains(&minutes));
        let days_ok = reading["days"].as_array().is_some_and(|days| {
            days.len() <= 400
                && days.iter().all(|day| {
                    day["date"].as_str().is_some_and(|date| date.len() == 10 && date.bytes().all(|b| b.is_ascii_digit() || b == b'-'))
                        && day["seconds"].as_i64().is_some_and(|seconds| (0..=24 * 3600 * 2).contains(&seconds))
                        && goal_ok(&day["goal"])
                })
        });
        if !goal_ok(&reading["goal"]) || !days_ok {
            return Err("Dados da meta de leitura inválidos.".into());
        }
        let data = serde_json::json!({ "goal": reading["goal"], "days": reading["days"] });
        write_whole(&self.widgets.join("reading.json"), data.to_string().as_bytes())
    }
    /// The database of the profile in use.
    pub(crate) fn db(&self) -> Result<Db<'_>> {
        let guard = self.db.lock().map_err(|_| "O banco de dados está indisponível.")?;
        if guard.is_none() {
            return Err("Escolha um perfil.".into());
        }
        Ok(Db(guard))
    }
    /// Path of a book's private copy, for the reading engine.
    pub(crate) fn book_file(&self, id: &str) -> Result<PathBuf> {
        valid_id(id)?;
        let path = self.book_path(id);
        if !path.is_file() {
            return Err("Livro ausente da biblioteca.".into());
        }
        Ok(path)
    }
    /// The book's file in the private folder: "<id>.pdf" for a PDF, and
    /// "<id>.epub" otherwise (also where a missing EPUB would go).
    pub(crate) fn book_path(&self, id: &str) -> PathBuf {
        let pdf = self.books.join(format!("{id}.pdf"));
        if pdf.is_file() {
            return pdf;
        }
        self.books.join(format!("{id}.epub"))
    }
    /// Where a book's file goes, by its kind.
    pub(crate) fn book_path_as(&self, id: &str, pdf: bool) -> PathBuf {
        self.books.join(format!("{id}.{}", if pdf { "pdf" } else { "epub" }))
    }
    pub(crate) fn is_pdf(&self, id: &str) -> bool {
        self.books.join(format!("{id}.pdf")).is_file()
    }
    pub(crate) fn stage_dir(&self) -> &Path {
        &self.stage
    }
    pub fn receive_chunk(
        &self,
        transfer: &str,
        offset: usize,
        total: usize,
        bytes: &[u8],
    ) -> Result<String> {
        if transfer.len() != 32
            || !transfer.bytes().all(|c| c.is_ascii_hexdigit())
            || total > archive::MAX_INPUT
            || bytes.is_empty()
            || bytes.len() > 256 * 1024
            || offset > total
            || bytes.len() > total - offset
        {
            return Err("Lote de importação inválido.".into());
        }
        let path = self.stage.join(format!("chunk-{transfer}"));
        let completed = {
            let _lock = self.db()?;
            let mut options = fs::OpenOptions::new();
            options.append(true);
            if offset == 0 {
                options.create_new(true);
            }
            let mut file = options.open(&path).map_err(err)?;
            if file.metadata().map_err(err)?.len() != offset as u64 {
                return Err("Sequência de importação inválida.".into());
            }
            file.write_all(bytes).map_err(err)?;
            if offset + bytes.len() < total {
                return Ok(String::new());
            }
            drop(file);
            let data = fs::read(&path).map_err(err)?;
            fs::remove_file(&path).map_err(err)?;
            data
        };
        self.stage(&completed)
    }
    pub fn stage(&self, bytes: &[u8]) -> Result<String> {
        if is_pdf_bytes(bytes) {
            archive::validate_pdf(bytes)?;
        } else {
            archive::validate(bytes)?;
        }
        let id = format!("{:x}", Sha256::digest(bytes));
        let _lock = self.db()?;
        let path = self.stage.join(&id);
        if !path.exists() && !self.book_path(&id).exists() {
            let mut temp = NamedTempFile::new_in(&self.stage).map_err(err)?;
            temp.write_all(bytes).map_err(err)?;
            temp.as_file().sync_all().map_err(err)?;
            temp.persist(path).map_err(err)?;
        }
        Ok(id)
    }
    pub fn import(&self, id: String, m: Metadata, pages: Option<(&str, &str)>) -> Result<String> {
        valid_id(&id)?;
        check_edit(&m.title, &m.author, m.cover.as_deref())?;
        if m.description.len() > 1 << 20 || m.publisher.len() > 16384 || m.language.len() > 4096 {
            return Err("Metadados excedem os limites de armazenamento.".into());
        }
        let mut db = self.db()?;
        let tx = db.transaction().map_err(err)?;
        if let Some((key, json)) = pages {
            if key.len() > 2048 || json.len() > 1 << 20 {
                return Err("Mapa de páginas excede o tamanho do cache.".into());
            }
        }
        let mut path = self.book_path(&id);
        if !path.exists() {
            let staged = self.stage.join(&id);
            path = self.book_path_as(&id, is_pdf_file(&staged));
            fs::rename(staged, &path).map_err(err)?;
        }
        let format = if path.extension().is_some_and(|e| e == "pdf") { "pdf" } else { "epub" };
        tx.execute("INSERT INTO books(id,title,author,publisher,language,description,cover,activity_order,format)
            VALUES(?1,?2,?3,?4,?5,?6,?7,(SELECT COALESCE(MAX(activity_order),0)+1 FROM books),?8) ON CONFLICT(id) DO UPDATE SET activity_order=excluded.activity_order",
            params![id,m.title,m.author,m.publisher,m.language,m.description,m.cover,format]).map_err(err)?;
        if let Some((key, json)) = pages {
            tx.execute(
                "INSERT OR IGNORE INTO page_maps(book_id,layout_key,map_json) VALUES(?1,?2,?3)",
                params![id, key, json],
            )
            .map_err(err)?;
        }
        tx.commit().map_err(err)?;
        drop(db);
        // Every profile lists the book, with these details.
        self.write_sidecar(&id, &m, format)?;
        Ok(id)
    }
    /// Removes a book from the library. With `trash`, its files in Google
    /// Drive wait in `drive_trash` to be sent to the Drive trash.
    pub fn delete(&self, id: &str, trash: bool) -> Result<()> {
        valid_id(id)?;
        let mut db = self.db()?;
        let tx = db.transaction().map_err(err)?;
        if trash {
            tx.execute(
                "INSERT OR IGNORE INTO drive_trash(drive_id,account) SELECT drive_id,drive_account FROM books WHERE id=?1 AND drive_id IS NOT NULL AND drive_account IS NOT NULL
                 UNION ALL SELECT drive_meta_id,drive_account FROM books WHERE id=?1 AND drive_meta_id IS NOT NULL AND drive_account IS NOT NULL",
                [id],
            )
            .map_err(err)?;
            // The book's data in the app's hidden folder goes with it.
            tx.execute(
                "INSERT OR IGNORE INTO drive_trash(drive_id,account,hidden) SELECT file_id,account,1 FROM drive_files WHERE substr(name,1,65)=?1||'.'",
                [id],
            )
            .map_err(err)?;
        }
        tx.execute("DELETE FROM drive_files WHERE substr(name,1,65)=?1||'.'", [id]).map_err(err)?;
        // The time read stays in the statistics of all books.
        tx.execute(
            "INSERT OR REPLACE INTO archived_sessions SELECT id,book_id,started_at,ended_at,seconds,pages,fraction FROM reading_sessions WHERE book_id=?1",
            [id],
        )
        .map_err(err)?;
        if tx
            .execute("DELETE FROM books WHERE id=?1", [id])
            .map_err(err)?
            == 0
        {
            return Ok(());
        }
        let current = self.book_path(id);
        let removed = self.books.join(format!(".removed-{id}"));
        let staged = match fs::rename(&current, &removed) {
            Ok(()) => true,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
            Err(error) => return Err(err(error)),
        };
        if let Err(error) = tx.commit() {
            if staged {
                let _ = fs::rename(&removed, &current);
            }
            return Err(err(error));
        }
        if staged {
            let _ = fs::remove_file(removed);
        }
        // The file was shared: the book leaves every profile.
        let _ = fs::remove_file(self.sidecar(id));
        Ok(())
    }
    pub fn list(&self) -> Result<Vec<Book>> {
        let db = self.db()?;
        let mut query = db.prepare("SELECT b.id,title,author,publisher,language,description,cover,cfi,
            COALESCE(b.drive_id IS NOT NULL AND b.drive_account=(SELECT account FROM cloud WHERE singleton=1), 0),format,drive_export
            FROM books b LEFT JOIN positions p ON b.id=p.book_id ORDER BY activity_order DESC,b.rowid DESC").map_err(err)?;
        let rows = query
            .query_map([], |r| {
                let id: String = r.get(0)?;
                let on_drive: bool = r.get(8)?;
                Ok(Book {
                    downloaded: self.book_path(&id).is_file(),
                    on_drive,
                    exporting: !on_drive && r.get::<_, i64>(10)? != 0,
                    id,
                    title: r.get(1)?,
                    author: r.get(2)?,
                    publisher: r.get(3)?,
                    language: r.get(4)?,
                    description: r.get(5)?,
                    cover: r.get(6)?,
                    cfi: r.get(7)?,
                    format: r.get(9)?,
                })
            })
            .map_err(err)?;
        // Previews of another account stay hidden until it connects again.
        let books = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
        Ok(books.into_iter().filter(|book| book.downloaded || book.on_drive).collect())
    }
    pub fn read(&self, id: &str) -> Result<Vec<u8>> {
        valid_id(id)?;
        let known: bool = self
            .db()?
            .query_row("SELECT EXISTS(SELECT 1 FROM books WHERE id=?)", [id], |r| {
                r.get(0)
            })
            .map_err(err)?;
        if !known {
            return Err("Livro ausente da biblioteca.".into());
        }
        let bytes =
            fs::read(self.book_path(id)).map_err(|e| format!("Falha ao ler a cópia local: {e}"))?;
        self.record_open(id)?;
        Ok(bytes)
    }
    pub fn record_open(&self, id: &str) -> Result<()> {
        valid_id(id)?;
        let updated = self.db()?.execute(
            "UPDATE books SET activity_order=(SELECT COALESCE(MAX(activity_order),0)+1 FROM books) WHERE id=?",
            [id],
        ).map_err(err)?;
        if updated == 0 {
            return Err("Livro ausente da biblioteca.".into());
        }
        Ok(())
    }
    pub fn edit(&self, id: &str, title: &str, author: &str, cover: Option<&str>) -> Result<()> {
        check_edit(title, author, cover)?;
        if self
            .db()?
            .execute(
                "UPDATE books SET title=?2,author=?3,cover=?4,drive_meta_dirty=1 WHERE id=?1",
                params![id, title, author, cover],
            )
            .map_err(err)?
            == 0
        {
            return Err("Livro ausente da biblioteca.".into());
        }
        Ok(())
    }
    pub fn save_position(&self, id: &str, cfi: &str) -> Result<()> {
        check_cfi(cfi)?;
        let db = self.db()?;
        // The same position again (a book opened where it was) changes
        // nothing: marking it newer would let it win over a newer one from
        // another device that has not arrived yet.
        let changed = db
            .execute(
                "INSERT INTO positions(book_id,cfi) VALUES(?1,?2) ON CONFLICT(book_id) DO UPDATE SET cfi=excluded.cfi, updated_at=unixepoch()
                 WHERE positions.cfi IS NOT excluded.cfi",
                params![id, cfi],
            )
            .map_err(err)?;
        if changed == 0 {
            return Ok(());
        }
        db.execute(
            "INSERT INTO book_state(book_id,updated_at,dirty) VALUES(?1,?2,1) ON CONFLICT(book_id) DO UPDATE SET updated_at=excluded.updated_at, dirty=1",
            params![id, now_ms()],
        )
        .map_err(err)?;
        Ok(())
    }
    /// A change of status or percentage made on this device.
    pub fn set_state(&self, id: &str, status: Option<&str>, progress: Option<i64>) -> Result<()> {
        check_state(status, progress)?;
        let db = self.db()?;
        let (old_status, old_progress, old_finished, known) = db
            .query_row("SELECT status,progress,finished_at FROM book_state WHERE book_id=?1", [id], |r| {
                Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<i64>>(1)?, r.get::<_, Option<i64>>(2)?))
            })
            .optional()
            .map_err(err)?
            .map(|(status, progress, finished)| (status, progress, finished, true))
            .unwrap_or((None, None, None, false));
        // Nothing new: it stays as it was, not marked newer (see save_position).
        if known && status.is_none_or(|s| old_status.as_deref() == Some(s)) && progress.is_none_or(|p| old_progress == Some(p)) {
            return Ok(());
        }
        let now = now_ms();

        // The date it was finished stays while it stays read.
        let finished_at = if is_finished(status.or(old_status.as_deref()), progress.or(old_progress)) {
            Some(old_finished.filter(|_| is_finished(old_status.as_deref(), old_progress)).unwrap_or(now))
        } else {
            None
        };
        db.execute(
            "INSERT INTO book_state(book_id,status,progress,updated_at,dirty,finished_at) SELECT ?1,?2,?3,?4,1,?5 WHERE EXISTS(SELECT 1 FROM books WHERE id=?1)
             ON CONFLICT(book_id) DO UPDATE SET status=COALESCE(?2,status), progress=COALESCE(?3,progress), updated_at=?4, dirty=1, finished_at=?5",
            params![id, status, progress, now, finished_at],
        )
        .map_err(err)?;
        Ok(())
    }
    /// States the page had before they were kept here; they count as old, so
    /// that a newer one from another device wins over them.
    pub fn seed_states(&self, states: &[BookState]) -> Result<()> {
        let mut db = self.db()?;
        let tx = db.transaction().map_err(err)?;
        for state in states {
            check_state(state.status.as_deref(), state.progress)?;
            tx.execute(
                "INSERT OR IGNORE INTO book_state(book_id,status,progress,updated_at,dirty,finished_at)
                 SELECT ?1,?2,?3,COALESCE((SELECT updated_at*1000 FROM positions WHERE book_id=?1),1),1,
                        CASE WHEN ?5 THEN COALESCE(?4,(SELECT updated_at*1000 FROM positions WHERE book_id=?1),1) END
                 WHERE EXISTS(SELECT 1 FROM books WHERE id=?1)",
                params![state.id, state.status, state.progress, state.finished_at, is_finished(state.status.as_deref(), state.progress)],
            )
            .map_err(err)?;
        }
        tx.commit().map_err(err)
    }
    pub fn states(&self) -> Result<Vec<BookState>> {
        let db = self.db()?;
        let mut query = db.prepare("SELECT book_id,status,progress,finished_at FROM book_state").map_err(err)?;
        let rows = query
            .query_map([], |r| Ok(BookState { id: r.get(0)?, status: r.get(1)?, progress: r.get(2)?, finished_at: r.get(3)? }))
            .map_err(err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
    }
    pub fn get_preferences(&self) -> Result<Option<String>> {
        self.db()?
            .query_row("SELECT json FROM preferences WHERE singleton=1", [], |r| {
                r.get(0)
            })
            .optional()
            .map_err(err)
    }
    pub fn set_preferences(&self, json: &str) -> Result<()> {
        if json.len() > 65536
            || !serde_json::from_str::<serde_json::Value>(json)
                .map_err(err)?
                .is_object()
        {
            return Err("Preferências inválidas.".into());
        }
        let db = self.db()?;
        let before: Option<String> = db.query_row("SELECT json FROM preferences WHERE singleton=1", [], |r| r.get(0)).optional().map_err(err)?;
        let colors = |json: &str| serde_json::from_str::<serde_json::Value>(json).map(|value| colors_of(&value)).ok();
        let changed = before.as_deref().and_then(colors) != colors(json);
        db.execute(
            "INSERT INTO preferences(singleton,json,colors_updated_at,colors_dirty) VALUES(1,?1,?2,?3)
             ON CONFLICT(singleton) DO UPDATE SET json=excluded.json,
             colors_updated_at=CASE WHEN ?3 THEN excluded.colors_updated_at ELSE colors_updated_at END,
             colors_dirty=CASE WHEN ?3 THEN 1 ELSE colors_dirty END",
            params![json, now_ms(), changed],
        )
        .map_err(err)?;
        Ok(())
    }
}

/// The open database of the profile in use.
pub(crate) struct Db<'a>(MutexGuard<'a, Option<Connection>>);

impl Deref for Db<'_> {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        self.0.as_ref().expect("a profile is open")
    }
}

impl DerefMut for Db<'_> {
    fn deref_mut(&mut self) -> &mut Connection {
        self.0.as_mut().expect("a profile is open")
    }
}

/// A PDF starts with "%PDF-"(some put a few bytes before it).
pub(crate) fn is_pdf_bytes(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(1024)].windows(5).any(|w| w == b"%PDF-")
}

pub(crate) fn is_pdf_file(path: &Path) -> bool {
    let mut head = [0u8; 1024];
    let read = fs::File::open(path).and_then(|mut file| file.read(&mut head)).unwrap_or(0);
    is_pdf_bytes(&head[..read])
}
