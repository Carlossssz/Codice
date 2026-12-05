use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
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

pub(crate) fn check_cfi(cfi: &str) -> Result<()> {
    if cfi.len() > 65536 || !cfi.starts_with("epubcfi(") || !cfi.ends_with(')') {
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
}

pub struct Metadata {
    pub title: String,
    pub author: String,
    pub publisher: String,
    pub language: String,
    pub description: String,
    pub cover: Option<String>,
}

fn valid_id(id: &str) -> Result<()> {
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

pub struct Library {
    db: Mutex<Connection>,
    books: PathBuf,
    stage: PathBuf,
}

impl Library {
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
        let mut db = Connection::open(root.join("library.sqlite3")).map_err(err)?;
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
        ];
        if version as usize > migrations.len() {
            return Err("Esta biblioteca requer uma versão mais recente do leitor.".into());
        }
        for script in migrations.into_iter().skip(version as usize) {
            let tx = db.transaction().map_err(err)?;
            tx.execute_batch(script).map_err(err)?;
            tx.commit().map_err(err)?;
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
                let original = books.join(format!("{id}.epub"));
                if !original.exists() {
                    fs::rename(item.path(), original).map_err(err)?;
                    continue;
                }
            }
            let _ = fs::remove_file(item.path());
        }
        Ok(Self {
            db: Mutex::new(db),
            books,
            stage,
        })
    }
    pub(crate) fn db(&self) -> Result<MutexGuard<'_, Connection>> {
        self.db
            .lock()
            .map_err(|_| "O banco de dados está indisponível.".into())
    }
    fn book_path(&self, id: &str) -> PathBuf {
        self.books.join(format!("{id}.epub"))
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
        archive::validate(bytes)?;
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
        let path = self.book_path(&id);
        if !path.exists() {
            fs::rename(self.stage.join(&id), &path).map_err(err)?;
        }
        tx.execute("INSERT INTO books(id,title,author,publisher,language,description,cover,activity_order)
            VALUES(?1,?2,?3,?4,?5,?6,?7,(SELECT COALESCE(MAX(activity_order),0)+1 FROM books)) ON CONFLICT(id) DO NOTHING",
            params![id,m.title,m.author,m.publisher,m.language,m.description,m.cover]).map_err(err)?;
        if let Some((key, json)) = pages {
            tx.execute(
                "INSERT OR IGNORE INTO page_maps(book_id,layout_key,map_json) VALUES(?1,?2,?3)",
                params![id, key, json],
            )
            .map_err(err)?;
        }
        tx.commit().map_err(err)?;
        Ok(id)
    }
    pub fn delete(&self, id: &str) -> Result<()> {
        valid_id(id)?;
        let mut db = self.db()?;
        let tx = db.transaction().map_err(err)?;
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
        Ok(())
    }
    pub fn list(&self) -> Result<Vec<Book>> {
        let db = self.db()?;
        let mut query = db.prepare("SELECT b.id,title,author,publisher,language,description,cover,cfi FROM books b LEFT JOIN positions p ON b.id=p.book_id ORDER BY activity_order DESC,b.rowid DESC").map_err(err)?;
        let rows = query
            .query_map([], |r| {
                Ok(Book {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    author: r.get(2)?,
                    publisher: r.get(3)?,
                    language: r.get(4)?,
                    description: r.get(5)?,
                    cover: r.get(6)?,
                    cfi: r.get(7)?,
                })
            })
            .map_err(err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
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
                "UPDATE books SET title=?2,author=?3,cover=?4 WHERE id=?1",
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
        self.db()?.execute("INSERT INTO positions(book_id,cfi) VALUES(?1,?2) ON CONFLICT(book_id) DO UPDATE SET cfi=excluded.cfi, updated_at=unixepoch()",params![id,cfi]).map_err(err)?;
        Ok(())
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
        self.db()?.execute("INSERT INTO preferences VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET json=excluded.json",[json]).map_err(err)?;
        Ok(())
    }
}
