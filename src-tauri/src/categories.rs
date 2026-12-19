//! Categorias (pedido do Carlos, 18/12/2026): the kinds of book (Fantasia,
//! História…) and the books in each. Unlike the collections, they belong to
//! the device and not to a profile: every profile sees the same ones, as it
//! sees the same books. They live in categories.json beside profiles.json,
//! which starts with the usual categories; any can be renamed or deleted and
//! new ones created. A book can be in as many as wanted.
//!
//! Google Drive: the hidden file "categories", with no profile mark (every
//! profile of the account reads the same one). Joined like the collections:
//! category by category (the newest name wins) and book by book, and a
//! deleted category or a book taken out stays recorded so it does not come
//! back. The defaults have the same ids on every device.
use crate::library::{now_ms, Library, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

/// What the page sees.
#[derive(Serialize)]
pub struct Category {
    id: String,
    name: String,
    books: Vec<String>,
}

/// One category as kept and sent: when it was created or renamed, and when
/// each book went in.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Entry {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub books: BTreeMap<String, i64>,
}

/// The file, here and on Drive (where `dirty` is left out).
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug, Default)]
pub struct Data {
    #[serde(default)]
    pub categories: Vec<Entry>,
    /// Deleted categories, by id: when.
    #[serde(default)]
    pub deleted: BTreeMap<String, i64>,
    /// Books taken out, "<category>/<book>": when.
    #[serde(default)]
    pub removed: BTreeMap<String, i64>,
    /// Changed here since it was last sent to Drive.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub dirty: bool,
}

/// The first version of the file: a plain list.
#[derive(Deserialize)]
struct OldCategory {
    id: String,
    name: String,
    #[serde(default)]
    books: Vec<String>,
}

// i18n-keys: shown in the language of the app (listCategories in Categories.tsx).
const DEFAULTS: &[&str] = &[
    "Ficção literária", "Romance", "Fantasia", "Ficção científica", "Suspense", "Policial", "Terror",
    "Ficção histórica", "Distopia", "Aventura", "Jovem adulto", "Infantil", "Contos e crônicas", "Poesia",
    "HQs e mangás", "Biografia e memórias", "História", "Autoajuda", "Negócios e finanças", "Ciência",
    "Filosofia", "Psicologia", "Religião e espiritualidade", "Política e sociedade", "Ensaios", "Viagem",
    "Culinária", "Saúde e bem-estar", "Arte e música", "Estudo e idiomas",
];

/// One change at a time to the file.
static LOCK: Mutex<()> = Mutex::new(());

fn path(root: &Path) -> PathBuf {
    root.join("categories.json")
}

fn defaults() -> Data {
    Data {
        categories: DEFAULTS
            .iter()
            .enumerate()
            .map(|(index, name)| Entry { id: format!("default-{index}"), name: name.to_string(), updated_at: 0, books: BTreeMap::new() })
            .collect(),
        ..Data::default()
    }
}

fn load(root: &Path) -> Result<Data> {
    let bytes = match std::fs::read(path(root)) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(defaults()),
        Err(e) => return Err(format!("Falha ao ler as categorias: {e}")),
    };
    if let Ok(data) = serde_json::from_slice::<Data>(&bytes) {
        return Ok(data);
    }
    let old: Vec<OldCategory> = serde_json::from_slice(&bytes).map_err(|e| format!("Categorias ilegíveis: {e}"))?;
    let now = now_ms();
    Ok(Data {
        categories: old
            .into_iter()
            .map(|c| Entry {
                updated_at: if c.id.starts_with("default-") { 0 } else { now },
                books: c.books.into_iter().map(|book| (book, now)).collect(),
                id: c.id,
                name: c.name,
            })
            .collect(),
        dirty: true,
        ..Data::default()
    })
}

fn save(root: &Path, data: &Data) -> Result<()> {
    let target = path(root);
    let temporary = target.with_extension("json.tmp");
    let bytes = serde_json::to_vec(data).map_err(|e| e.to_string())?;
    std::fs::write(&temporary, bytes).map_err(|e| format!("Falha ao salvar as categorias: {e}"))?;
    std::fs::rename(&temporary, &target).map_err(|e| format!("Falha ao salvar as categorias: {e}"))
}

fn lock() -> std::sync::MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// A change made here: saved and marked for Drive.
fn change<T>(state: &Library, run: impl FnOnce(&mut Data, i64) -> Result<T>) -> Result<T> {
    let _guard = lock();
    let mut data = load(&state.root)?;
    let value = run(&mut data, now_ms())?;
    data.dirty = true;
    save(&state.root, &data)?;
    Ok(value)
}

fn checked_name<'a>(data: &Data, name: &'a str, except: Option<&str>) -> Result<&'a str> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err("Use entre 1 e 100 caracteres para o nome da categoria.".into());
    }
    let lower = name.to_lowercase();
    if data.categories.iter().any(|c| Some(c.id.as_str()) != except && c.name.to_lowercase() == lower) {
        return Err("Já existe uma categoria com esse nome.".into());
    }
    Ok(name)
}

fn pair(category: &str, book: &str) -> String {
    format!("{category}/{book}")
}

#[tauri::command]
pub fn list_categories(state: State<Library>) -> Result<Vec<Category>> {
    let _guard = lock();
    let mut items: Vec<Category> = load(&state.root)?
        .categories
        .into_iter()
        .map(|c| Category { id: c.id, name: c.name, books: c.books.into_keys().collect() })
        .collect();
    items.sort_by_cached_key(|c| c.name.to_lowercase());
    Ok(items)
}

#[tauri::command]
pub fn create_category(state: State<Library>, name: String) -> Result<String> {
    change(&state, |data, now| {
        let name = checked_name(data, &name, None)?.to_string();
        let id = format!("{:032x}", rand_id());
        data.categories.push(Entry { id: id.clone(), name, updated_at: now, books: BTreeMap::new() });
        Ok(id)
    })
}

#[tauri::command]
pub fn rename_category(state: State<Library>, id: String, name: String) -> Result<()> {
    change(&state, |data, now| {
        let name = checked_name(data, &name, Some(&id))?.to_string();
        let item = data.categories.iter_mut().find(|c| c.id == id).ok_or("Categoria ausente.")?;
        item.name = name;
        item.updated_at = now;
        Ok(())
    })
}

#[tauri::command]
pub fn delete_category(state: State<Library>, id: String) -> Result<()> {
    change(&state, |data, now| {
        data.categories.retain(|c| c.id != id);
        data.deleted.insert(id, now);
        Ok(())
    })
}

#[tauri::command]
pub fn set_category_book(state: State<Library>, category_id: String, book_id: String, included: bool) -> Result<()> {
    change(&state, |data, now| {
        let item = data.categories.iter_mut().find(|c| c.id == category_id).ok_or("Categoria ausente.")?;
        if included {
            item.books.insert(book_id.clone(), now);
            data.removed.remove(&pair(&category_id, &book_id));
        } else {
            item.books.remove(&book_id);
            data.removed.insert(pair(&category_id, &book_id), now);
        }
        Ok(())
    })
}

/// A book deleted from the device leaves every category.
pub(crate) fn forget_book(root: &Path, book_id: &str) {
    let _guard = lock();
    if !path(root).exists() {
        return;
    }
    let Ok(mut data) = load(root) else { return };
    let now = now_ms();
    let mut changed = false;
    for category in &mut data.categories {
        if category.books.remove(book_id).is_some() {
            data.removed.insert(pair(&category.id, book_id), now);
            changed = true;
        }
    }
    if changed {
        data.dirty = true;
        let _ = save(root, &data);
    }
}

/// Changed here since it was last sent to Drive.
pub(crate) fn dirty(root: &Path) -> bool {
    let _guard = lock();
    path(root).exists() && load(root).is_ok_and(|data| data.dirty)
}

/// This device's categories, to send, and whether they changed since the last time.
pub(crate) fn local(root: &Path) -> Result<(Data, bool)> {
    let _guard = lock();
    let mut data = load(root)?;
    let dirty = std::mem::take(&mut data.dirty);
    Ok((data, dirty))
}

/// Joins another device's categories with these. True when something here changed.
pub(crate) fn apply(root: &Path, theirs: &Data) -> Result<bool> {
    let _guard = lock();
    let mut data = load(root)?;
    let before = data.clone();
    let dirty = data.dirty;
    data = joined(&data, theirs);
    data.dirty = dirty;
    let changed = data != before;
    if changed {
        save(root, &data)?;
    }
    Ok(changed)
}

/// Sent: unless the categories changed again meanwhile.
pub(crate) fn sent(root: &Path, sent: &Data) -> Result<()> {
    let _guard = lock();
    let mut data = load(root)?;
    data.dirty = false;
    if &data == sent {
        save(root, &data)?;
    }
    Ok(())
}

/// The two copies as one: a category deleted after its last change is gone,
/// the newest name wins, and a book is in a category while it went in after
/// it was last taken out.
pub(crate) fn joined(mine: &Data, theirs: &Data) -> Data {
    let mut deleted = mine.deleted.clone();
    for (id, at) in &theirs.deleted {
        let slot = deleted.entry(id.clone()).or_insert(*at);
        *slot = (*slot).max(*at);
    }
    let mut removed = mine.removed.clone();
    for (key, at) in &theirs.removed {
        let slot = removed.entry(key.clone()).or_insert(*at);
        *slot = (*slot).max(*at);
    }
    let mut categories: Vec<Entry> = Vec::new();
    for entry in mine.categories.iter().chain(&theirs.categories) {
        if entry.id.is_empty() || entry.name.trim().is_empty() || entry.name.chars().count() > 100 {
            continue;
        }
        match categories.iter_mut().find(|c| c.id == entry.id) {
            Some(known) => {
                if entry.updated_at > known.updated_at {
                    known.name = entry.name.clone();
                    known.updated_at = entry.updated_at;
                }
                for (book, at) in &entry.books {
                    let slot = known.books.entry(book.clone()).or_insert(*at);
                    *slot = (*slot).max(*at);
                }
            }
            None => categories.push(entry.clone()),
        }
    }
    categories.retain(|c| deleted.get(&c.id).is_none_or(|at| c.updated_at > *at));
    for category in &mut categories {
        let id = category.id.clone();
        category.books.retain(|book, at| removed.get(&pair(&id, book)).is_none_or(|out| *at > *out));
    }
    // Mine first, theirs after, as each device made them.
    Data { categories, deleted, removed, dirty: false }
}

/// The same categories, books and records, whatever their order.
pub(crate) fn same(a: &Data, b: &Data) -> bool {
    let normal = |data: &Data| {
        let mut data = joined(data, &Data::default());
        data.categories.sort_by(|x, y| x.id.cmp(&y.id));
        data
    };
    normal(a) == normal(b)
}

fn rand_id() -> u128 {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let mut x = nanos ^ ((std::process::id() as u128) << 64) ^ 0x9e37_79b9_7f4a_7c15_f39c_c060_5ced_c834;
    // xorshift, enough to keep two ids made in the same instant apart
    x ^= x << 23;
    x ^= x >> 17;
    x ^= x << 41;
    x
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, name: &str, at: i64, books: &[(&str, i64)]) -> Entry {
        Entry { id: id.into(), name: name.into(), updated_at: at, books: books.iter().map(|(b, t)| (b.to_string(), *t)).collect() }
    }

    #[test]
    fn books_from_both_devices_join() {
        let mine = Data { categories: vec![entry("a", "Fantasia", 0, &[("b1", 10)])], ..Data::default() };
        let theirs = Data { categories: vec![entry("a", "Fantasia", 0, &[("b2", 20)])], ..Data::default() };
        let out = joined(&mine, &theirs);
        assert_eq!(out.categories[0].books.keys().collect::<Vec<_>>(), ["b1", "b2"]);
    }

    #[test]
    fn newest_name_wins() {
        let mine = Data { categories: vec![entry("a", "Antigo", 5, &[])], ..Data::default() };
        let theirs = Data { categories: vec![entry("a", "Novo", 9, &[])], ..Data::default() };
        assert_eq!(joined(&mine, &theirs).categories[0].name, "Novo");
        assert_eq!(joined(&theirs, &mine).categories[0].name, "Novo");
    }

    #[test]
    fn a_deletion_stays_and_a_later_rename_survives_it() {
        let mine = Data { categories: vec![entry("a", "Poesia", 0, &[]), entry("c", "Nova", 30, &[])], ..Data::default() };
        let theirs = Data { deleted: [("a".into(), 15), ("c".into(), 20)].into(), ..Data::default() };
        let out = joined(&mine, &theirs);
        assert_eq!(out.categories.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["c"]);
        assert_eq!(out.deleted.get("a"), Some(&15));
    }

    #[test]
    fn a_book_taken_out_does_not_come_back() {
        let mine = Data { categories: vec![entry("a", "Fantasia", 0, &[])], removed: [("a/b1".into(), 50)].into(), ..Data::default() };
        let theirs = Data { categories: vec![entry("a", "Fantasia", 0, &[("b1", 10)])], ..Data::default() };
        assert!(joined(&mine, &theirs).categories[0].books.is_empty());
        // Put back later on the other device: it is in again.
        let theirs = Data { categories: vec![entry("a", "Fantasia", 0, &[("b1", 60)])], ..Data::default() };
        assert!(joined(&mine, &theirs).categories[0].books.contains_key("b1"));
    }

    #[test]
    fn the_first_file_is_read() {
        let old = br#"[{"id":"default-2","name":"Fantasia","books":["b1"]},{"id":"x","name":"Minha","books":[]}]"#;
        let dir = std::env::temp_dir().join(format!("codice-categories-{}", rand_id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(path(&dir), old).unwrap();
        let data = load(&dir).unwrap();
        assert!(data.dirty);
        assert_eq!(data.categories[0].updated_at, 0);
        assert!(data.categories[0].books.contains_key("b1"));
        assert!(data.categories[1].updated_at > 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
