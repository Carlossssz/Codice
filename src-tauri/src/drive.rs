//! Books kept in the user's Google Drive.
//!
//! Drive shows a folder "Códice" with one EPUB per book, and nothing else.
//! Everything else of a book goes to the app's hidden Drive folder
//! (appDataFolder), which no one sees in Drive: its details and cover, its
//! reading state, its quotes and bookmarks (drive_data.rs), plus the page
//! colors. The app only reaches files it created itself (scopes drive.file
//! and drive.appdata). Every book on Drive is listed in the library; its EPUB
//! is downloaded when the user asks for it. The sign-in happens on the device
//! (Android's Google sign-in), which hands each command a short-lived token.

use rusqlite::{params, OptionalExtension};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    sync::Mutex,
    time::Duration,
};
use tauri::{ipc::Channel, Manager, State};
use tempfile::NamedTempFile;

use crate::{archive, drive_data as data, feed, library::Library, reading_sessions as sessions};

pub(crate) type Result<T> = std::result::Result<T, String>;

pub(crate) const API: &str = "https://www.googleapis.com/drive/v3/files";
pub(crate) const UPLOAD: &str = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER: &str = "application/vnd.google-apps.folder";
/// The app's hidden Drive folder.
const HIDDEN: &str = "appDataFolder";
/// Errors that a new access token can fix start with this prefix; the app
/// asks the device for another token and tries once more.
pub(crate) const AUTH: &str = "auth:";

/// Only one sync or transfer of the library runs at a time.
pub struct Drive {
    pub(crate)
    busy: Mutex<()>,
}

impl Drive {
    pub fn new() -> Self {
        Self { busy: Mutex::new(()) }
    }
}

/// Each sync or transfer gets its own connections: ones kept from before the
/// phone changed or lost its network are dead and would fail the first request.
fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(90))
        .timeout_write(Duration::from_secs(90))
        .build()
}

pub(crate) fn valid_id(id: &str) -> Result<()> {
    if id.len() == 64 && id.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) {
        Ok(())
    } else {
        Err("Identificador de livro inválido.".into())
    }
}

pub(crate) fn check_account(account: &str) -> Result<()> {
    if account.is_empty() || account.len() > 320 || !account.contains('@') || account.chars().any(char::is_control) {
        return Err("Conta Google inválida.".into());
    }
    Ok(())
}

fn check_token(token: &str) -> Result<()> {
    if token.is_empty() || token.len() > 4096 || !token.bytes().all(|c| c.is_ascii_graphic()) {
        return Err(format!("{AUTH} token de acesso inválido."));
    }
    Ok(())
}

pub(crate) fn http_error(error: ureq::Error) -> String {
    match error {
        ureq::Error::Status(401, _) => format!("{AUTH} a sessão do Google expirou."),
        ureq::Error::Status(403, response) => {
            let body = response.into_string().unwrap_or_default();
            if body.contains("storageQuotaExceeded") {
                "O Google Drive está sem espaço.".into()
            } else if body.contains("insufficient") || body.contains("PERMISSION") {
                format!("{AUTH} o Códice não tem permissão para usar o Drive.")
            } else {
                "O Google Drive recusou o pedido. Tente de novo em alguns minutos.".into()
            }
        }
        ureq::Error::Status(code, _) => format!("O Google Drive respondeu com erro {code}."),
        ureq::Error::Transport(_) => "Sem conexão com o Google Drive.".into(),
    }
}

#[derive(Deserialize)]
struct RemoteFile {
    id: String,
    #[serde(default, rename = "appProperties")]
    properties: HashMap<String, String>,
    /// The checksum of the file's content, which tells whether it changed.
    /// (Drive's version is no good for this: it counts up once more right
    /// after an upload, so a file this device wrote would look changed.)
    #[serde(default, rename = "md5Checksum")]
    version: Option<String>,
}

#[derive(Deserialize)]
struct FileList {
    #[serde(default)]
    files: Vec<RemoteFile>,
    #[serde(rename = "nextPageToken")]
    next: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct Created {
    pub(crate)
    id: String,
    /// The content's checksum (see RemoteFile).
    #[serde(default, rename = "md5Checksum")]
    pub(crate) version: Option<String>,
}

/// Details of a book as stored in its JSON file on Drive.
#[derive(Serialize, Deserialize, Clone)]
struct BookData {
    version: u32,
    id: String,
    title: String,
    author: String,
    #[serde(default)]
    publisher: String,
    #[serde(default)]
    language: String,
    #[serde(default)]
    description: String,
    cover: Option<String>,
}

pub(crate) struct Client {
    agent: ureq::Agent,
    bearer: String,
}

impl Client {
    pub(crate) fn new(token: &str) -> Result<Self> {
        check_token(token)?;
        Ok(Self { agent: agent(), bearer: format!("Bearer {token}") })
    }
    pub(crate) fn get(&self, url: &str) -> ureq::Request {
        self.agent.get(url).set("Authorization", &self.bearer)
    }
    pub(crate) fn request(&self, method: &str, url: &str) -> ureq::Request {
        self.agent.request(method, url).set("Authorization", &self.bearer)
    }

    /// Files of the visible Drive ("drive") or of the app's hidden folder.
    fn list(&self, query: &str, space: &str) -> Result<Vec<RemoteFile>> {
        let mut files = Vec::new();
        let mut page: Option<String> = None;
        loop {
            let mut url = url::Url::parse(API).map_err(|e| e.to_string())?;
            url.query_pairs_mut()
                .append_pair("q", query)
                .append_pair("spaces", space)
                .append_pair("pageSize", "1000")
                .append_pair("fields", "nextPageToken,files(id,appProperties,md5Checksum)");
            if let Some(token) = &page {
                url.query_pairs_mut().append_pair("pageToken", token);
            }
            let list: FileList = self.get(url.as_str()).call().map_err(http_error)?.into_json().map_err(|e| e.to_string())?;
            files.extend(list.files);
            match list.next {
                Some(next) if !next.is_empty() => page = Some(next),
                _ => return Ok(files),
            }
        }
    }

    fn create_folder(&self, name: &str, parent: Option<&str>, kind: &str) -> Result<String> {
        let mut body = serde_json::json!({ "name": name, "mimeType": FOLDER, "appProperties": { "codice": kind } });
        if let Some(parent) = parent {
            body["parents"] = serde_json::json!([parent]);
        }
        let created: Created = self
            .request("POST", &format!("{API}?fields=id"))
            .send_json(body)
            .map_err(http_error)?
            .into_json()
            .map_err(|e| e.to_string())?;
        Ok(created.id)
    }

    /// A folder this app made before (on any device).
    fn find_folder(&self, kind: &str, parent: Option<&str>) -> Result<Option<String>> {
        let mut query = format!("mimeType='{FOLDER}' and trashed=false and appProperties has {{ key='codice' and value='{kind}' }}");
        if let Some(parent) = parent {
            query.push_str(&format!(" and '{parent}' in parents"));
        }
        Ok(self.list(&query, "drive")?.into_iter().next().map(|found| found.id))
    }

    /// Uploads a new file in one resumable session.
    pub(crate) fn upload(&self, metadata: serde_json::Value, mime: &str, body: impl Read, size: u64) -> Result<Created> {
        let started = self
            .request("POST", &format!("{UPLOAD}?uploadType=resumable&fields=id,md5Checksum"))
            .set("X-Upload-Content-Type", mime)
            .set("X-Upload-Content-Length", &size.to_string())
            .send_json(metadata)
            .map_err(http_error)?;
        let location = started.header("Location").ok_or("O Google Drive não aceitou o envio.")?.to_string();
        let created: Created = self
            .agent
            .put(&location)
            .set("Content-Type", mime)
            .set("Content-Length", &size.to_string())
            .send(body)
            .map_err(http_error)?
            .into_json()
            .map_err(|e| e.to_string())?;
        Ok(created)
    }

    /// Replaces a file's content and returns its new checksum.
    pub(crate) fn replace(&self, id: &str, mime: &str, bytes: &[u8]) -> Result<Option<String>> {
        let replaced: Created = self
            .request("PATCH", &format!("{UPLOAD}/{id}?uploadType=media&fields=id,md5Checksum"))
            .set("Content-Type", mime)
            .send_bytes(bytes)
            .map_err(http_error)?
            .into_json()
            .map_err(|e| e.to_string())?;
        Ok(replaced.version)
    }

    pub(crate) fn download(&self, id: &str) -> Result<ureq::Response> {
        self.get(&format!("{API}/{id}?alt=media")).call().map_err(http_error)
    }

    /// A small JSON file of the app.
    /// Like `list`, asking Drive for the given fields of each file.
    pub(crate) fn list_values(&self, query: &str, fields: &str) -> Result<Vec<serde_json::Value>> {
        self.list_values_in("drive", query, fields)
    }

    /// `list_values` in a given space: "drive", or "appDataFolder" for the hidden files.
    pub(crate) fn list_values_in(&self, space: &str, query: &str, fields: &str) -> Result<Vec<serde_json::Value>> {
        let mut files = Vec::new();
        let mut page: Option<String> = None;
        loop {
            let mut url = url::Url::parse(API).map_err(|e| e.to_string())?;
            url.query_pairs_mut()
                .append_pair("q", query)
                .append_pair("spaces", space)
                .append_pair("pageSize", "1000")
                .append_pair("fields", &format!("nextPageToken,files({fields})"));
            if let Some(token) = &page {
                url.query_pairs_mut().append_pair("pageToken", token);
            }
            let mut list: serde_json::Value = self.get(url.as_str()).call().map_err(http_error)?.into_json().map_err(|e| e.to_string())?;
            if let Some(found) = list["files"].as_array_mut() {
                files.append(found);
            }
            match list["nextPageToken"].as_str() {
                Some(next) if !next.is_empty() => page = Some(next.to_string()),
                _ => return Ok(files),
            }
        }
    }

    pub(crate) fn fetch<T: DeserializeOwned>(&self, id: &str) -> Result<T> {
        let mut bytes = Vec::new();
        self.download(id)?.into_reader().take(16 << 20).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        serde_json::from_slice(&bytes).map_err(|e| e.to_string())
    }

    /// Sends a file to the Drive trash; a file already gone counts as done.
    fn trash(&self, id: &str) -> Result<()> {
        match self.request("PATCH", &format!("{API}/{id}?fields=id")).send_json(serde_json::json!({ "trashed": true })) {
            Ok(_) | Err(ureq::Error::Status(404, _)) => Ok(()),
            Err(error) => Err(http_error(error)),
        }
    }

    /// Deletes a file of the hidden folder, which has no trash.
    fn delete(&self, id: &str) -> Result<()> {
        match self.request("DELETE", &format!("{API}/{id}")).call() {
            Ok(_) | Err(ureq::Error::Status(404, _)) => Ok(()),
            Err(error) => Err(http_error(error)),
        }
    }
}

/// The visible folder "Códice", found or made on the first sync; `trust`: the saved one is taken without asking Drive,
/// because the feed of changes was just read and would have said it was gone.
pub(crate) fn folder_known(client: &Client, library: &Library, account: &str, trust: bool) -> Result<String> {
    let saved: Option<Option<String>> = library
        .db()?
        .query_row("SELECT folder_id FROM cloud WHERE singleton=1 AND account=?1", [account], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    if let (Some(Some(folder)), true) = (&saved, trust) {
        return Ok(folder.clone());
    }
    if let Some(Some(folder)) = &saved {
        let alive = match client.get(&format!("{API}/{folder}?fields=trashed")).call() {
            Ok(response) => {
                let value: serde_json::Value = response.into_json().map_err(|e| e.to_string())?;
                value["trashed"] != serde_json::Value::Bool(true)
            }
            Err(ureq::Error::Status(404, _)) => false,
            Err(error) => return Err(http_error(error)),
        };
        if alive {
            return Ok(folder.clone());
        }
    }
    let folder = match client.find_folder("folder", None)? {
        Some(found) => found,
        None => client.create_folder("Códice", None, "folder")?,
    };
    library
        .db()?
        .execute("UPDATE cloud SET folder_id=?2 WHERE singleton=1 AND account=?1", params![account, folder])
        .map_err(|e| e.to_string())?;
    Ok(folder)
}

/// The visible folder "Códice/Dados" of earlier versions, whose files move to
/// the hidden folder. An empty id in the database means it is gone.
fn old_data_folder(client: &Client, library: &Library, account: &str, folder: &str) -> Result<Option<String>> {
    let saved: Option<Option<String>> = library
        .db()?
        .query_row("SELECT data_folder_id FROM cloud WHERE singleton=1 AND account=?1", [account], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(Some(saved)) = &saved {
        if saved.is_empty() {
            return Ok(None);
        }
    }
    let found = client.find_folder("data", Some(folder))?;
    if found.is_none() {
        forget_old_data_folder(library, account)?;
    }
    Ok(found)
}

fn forget_old_data_folder(library: &Library, account: &str) -> Result<()> {
    let db = library.db()?;
    db.execute("UPDATE cloud SET data_folder_id='' WHERE singleton=1 AND account=?1", [account]).map_err(|e| e.to_string())?;
    db.execute("UPDATE books SET drive_meta_id=NULL WHERE drive_account=?1", [account]).map_err(|e| e.to_string())?;
    Ok(())
}

fn file_name(title: &str, author: &str, pdf: bool) -> String {
    let base = if author.trim().is_empty() { title.trim().to_string() } else { format!("{} - {}", title.trim(), author.trim()) };
    let clean: String = base.chars().map(|c| if c.is_control() || "/\\".contains(c) { ' ' } else { c }).take(180).collect();
    format!("{}.{}", clean.trim(), if pdf { "pdf" } else { "epub" })
}

struct LocalBook {
    id: String,
    title: String,
    author: String,
    publisher: String,
    language: String,
    description: String,
    cover: Option<String>,
    account: Option<String>,
    drive_id: Option<String>,
    meta_dirty: bool,
    /// The user asked to send it to Drive (with automatic export off, only
    /// these are uploaded).
    export: bool,
}

/// Whether every downloaded book goes to Drive ("Exportar automaticamente",
/// on by default) or only those the user exports.
pub(crate) fn auto_export(library: &Library) -> Result<bool> {
    let on: Option<i64> = library
        .db()?
        .query_row("SELECT auto_export FROM drive_options WHERE singleton=1", [], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(on.unwrap_or(1) != 0)
}

fn local_books(library: &Library) -> Result<Vec<LocalBook>> {
    let db = library.db()?;
    let mut query = db
        .prepare("SELECT id,title,author,publisher,language,description,cover,drive_account,drive_id,drive_meta_dirty,drive_export FROM books")
        .map_err(|e| e.to_string())?;
    let rows = query
        .query_map([], |r| {
            Ok(LocalBook {
                id: r.get(0)?,
                title: r.get(1)?,
                author: r.get(2)?,
                publisher: r.get(3)?,
                language: r.get(4)?,
                description: r.get(5)?,
                cover: r.get(6)?,
                account: r.get(7)?,
                drive_id: r.get(8)?,
                meta_dirty: r.get::<_, i64>(9)? != 0,
                export: r.get::<_, i64>(10)? != 0,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

fn book_data(book: &LocalBook) -> Result<Vec<u8>> {
    serde_json::to_vec(&BookData {
        version: 1,
        id: book.id.clone(),
        title: book.title.clone(),
        author: book.author.clone(),
        publisher: book.publisher.clone(),
        language: book.language.clone(),
        description: book.description.clone(),
        cover: book.cover.clone(),
    })
    .map_err(|e| e.to_string())
}

/// What a sync does with the details of a book that is on Drive.
#[derive(Debug, PartialEq)]
pub(crate) enum DetailsStep {
    /// Send this device's details to Drive.
    Send,
    /// Bring the details another device sent.
    Fetch,
    Keep,
}

/// An edit made here and not sent yet wins over one from another device:
/// it is the most recent change this device knows of.
pub(crate) fn details_step(dirty: bool, meta_id: Option<&str>, known: Option<&str>, remote: Option<&str>) -> DetailsStep {
    if dirty || meta_id.is_none() {
        DetailsStep::Send
    } else if remote.is_none() || remote == known {
        DetailsStep::Keep
    } else {
        DetailsStep::Fetch
    }
}

impl BookData {
    /// Limits what a file from Drive can put in the library.
    fn clean(self) -> Self {
        Self {
            title: self.title.chars().take(4096).collect(),
            author: self.author.chars().take(4096).collect(),
            publisher: self.publisher.chars().take(4096).collect(),
            language: self.language.chars().take(256).collect(),
            description: self.description.chars().take(65536).collect(),
            cover: self.cover.filter(|cover| cover.starts_with("data:image/jpeg;base64,") && cover.len() <= (1 << 20) * 4 / 3 + 64),
            ..self
        }
    }
}

/// Puts details from another device in the library, unless the book was
/// edited here meanwhile; that edit goes to Drive on the next round.
fn apply_book_data(library: &Library, data: &BookData) -> Result<bool> {
    let data = data.clone().clean();
    let changed = library
        .db()?
        .execute(
            "UPDATE books SET title=?2, author=?3, publisher=?4, language=?5, description=?6, cover=?7
             WHERE id=?1 AND drive_meta_dirty=0",
            params![data.id, data.title, data.author, data.publisher, data.language, data.description, data.cover],
        )
        .map_err(|e| e.to_string())?;
    Ok(changed > 0)
}

#[cfg(test)]
pub(crate) fn apply_book_data_for_test(library: &Library, id: &str, title: &str) -> Result<bool> {
    let data = BookData {
        version: 1,
        id: id.into(),
        title: title.into(),
        author: "Outro aparelho".into(),
        publisher: String::new(),
        language: String::new(),
        description: String::new(),
        cover: Some("javascript:alert(1)".into()),
    };
    apply_book_data(library, &data)
}

#[derive(Serialize, Default)]
pub struct SyncReport {
    added: usize,
    uploaded: usize,
    /// Books whose details changed on another device.
    updated: usize,
    /// Books whose reading state, quotes or bookmarks came from another device.
    reading: usize,
    /// The page colors came from another device.
    colors: bool,
    /// Collections came from another device.
    collections: bool,
    /// Categories came from another device.
    categories: bool,
    /// Reviews came from another device or profile.
    reviews: bool,
    /// The profile in use was deleted on another device.
    #[serde(rename = "profileGone")]
    profile_gone: bool,
    removed: usize,
    pub(crate) failed: Vec<String>,
}

/// The hidden files on Drive, by name ("<book>.details", "<book>.state",
/// "<book>.items", "<book>.sessions", "colors", "collections"), with their id
/// and version.
type Hidden = HashMap<String, (String, Option<String>)>;
/// The kinds of hidden file each book has.
pub(crate) const BOOK_FILES: [&str; 4] = ["details", "state", "items", "sessions"];

/// The hidden files that are every profile's: one of each for the account,
/// with no profile mark (categories.rs, reviews.rs).
pub(crate) const SHARED_FILES: [&str; 2] = ["categories", "reviews"];

/// A hidden file of the profile in use (`mark`: its id, None for the
/// legacy profile, whose files have no mark), by its name.
fn hidden_name(file: &RemoteFile, mark: Option<&str>) -> Option<(String, Option<String>)> {
    if let Some(shared) = file.properties.get("codice").filter(|kind| SHARED_FILES.contains(&kind.as_str())) {
        return file.properties.get("profile").is_none().then(|| (shared.clone(), None));
    }
    if file.properties.get("profile").map(String::as_str) != mark {
        return None;
    }
    let kind = file.properties.get("codice")?;
    if kind == "colors" || kind == "collections" || kind == "stats" {
        return Some((kind.clone(), None));
    }
    if !BOOK_FILES.contains(&kind.as_str()) {
        return None;
    }
    let sha = file.properties.get("sha").filter(|sha| valid_id(sha).is_ok())?;
    Some((format!("{sha}.{kind}"), Some(sha.clone())))
}

/// The version of a hidden file this device last sent or read.
fn known(library: &Library, account: &str, name: &str) -> Result<Option<String>> {
    library
        .db()?
        .query_row("SELECT version FROM drive_files WHERE name=?1 AND account=?2", params![name, account], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())
        .map(Option::flatten)
}

fn remember(library: &Library, account: &str, name: &str, id: &str, version: Option<&str>) -> Result<()> {
    library
        .db()?
        .execute(
            "INSERT INTO drive_files(name,account,file_id,version) VALUES(?1,?2,?3,?4)
             ON CONFLICT(name) DO UPDATE SET account=excluded.account, file_id=excluded.file_id, version=excluded.version",
            params![name, account, id, version],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Writes a hidden file, new or over the one on Drive, and remembers it.
fn put(client: &Client, library: &Library, account: &str, hidden: &mut Hidden, name: &str, body: &impl Serialize) -> Result<()> {
    let bytes = serde_json::to_vec(body).map_err(|e| e.to_string())?;
    let (id, version) = match hidden.get(name) {
        Some((id, _)) => (id.clone(), client.replace(id, "application/json", &bytes)?),
        None => {
            let (kind, sha) = match name.split_once('.') {
                Some((sha, kind)) => (kind, Some(sha)),
                None => (name, None),
            };
            let mut properties = serde_json::json!({ "codice": kind });
            if let Some(sha) = sha {
                properties["sha"] = sha.into();
            }
            // The profile the file belongs to (none: the legacy profile, and
            // the shared files, which are every profile's).
            if let Some(mark) = library.profiles()?.drive_mark().filter(|_| !SHARED_FILES.contains(&name)) {
                properties["profile"] = mark.into();
            }
            let metadata = serde_json::json!({ "name": format!("{name}.json"), "parents": [HIDDEN], "mimeType": "application/json", "appProperties": properties });
            let created = client.upload(metadata, "application/json", bytes.as_slice(), bytes.len() as u64)?;
            (created.id, created.version)
        }
    };
    remember(library, account, name, &id, version.as_deref())?;
    hidden.insert(name.into(), (id, version));
    Ok(())
}

/// Runs `work` on each item, up to six at a time (each one waits mostly on
/// Drive), and returns the results in the items' order.
pub(crate) fn in_parallel<T: Sync, R: Send>(items: &[T], work: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let next = std::sync::atomic::AtomicUsize::new(0);
    let results: Mutex<Vec<(usize, R)>> = Mutex::new(Vec::with_capacity(items.len()));
    std::thread::scope(|scope| {
        for _ in 0..items.len().min(6) {
            scope.spawn(|| loop {
                let index = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let Some(item) = items.get(index) else { break };
                let result = work(item);
                if let Ok(mut results) = results.lock() {
                    results.push((index, result));
                }
            });
        }
    });
    let mut results = results.into_inner().unwrap_or_default();
    results.sort_by_key(|(index, _)| *index);
    results.into_iter().map(|(_, result)| result).collect()
}

/// What went wrong with one book: an expired token stops the sync, anything
/// else is reported and the next book goes on.
pub(crate) fn note(report: &mut SyncReport, title: &str, result: Result<()>) -> Result<()> {
    match result {
        Ok(()) => Ok(()),
        Err(error) if error.starts_with(AUTH) => Err(error),
        Err(error) => {
            report.failed.push(format!("{title}: {error}"));
            Ok(())
        }
    }
}

fn sync(drive: &Drive, library: &Library, token: &str, account: &str) -> Result<SyncReport> {
    check_account(account)?;
    let _busy = drive.busy.lock().map_err(|_| "Sincronização indisponível.")?;
    let client = Client::new(token)?;
    let current: Option<String> = library
        .db()?
        .query_row("SELECT account FROM cloud WHERE singleton=1", [], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    if current.as_deref() != Some(account) {
        return Err("A conta conectada mudou durante a sincronização.".into());
    }
    let mut report = SyncReport::default();
    // Nothing new on Drive and nothing to send: done after one request.
    let fresh = match feed::read(&client, library, account) {
        Ok(fresh) => fresh,
        Err(error) if error.starts_with(AUTH) => return Err(error),
        Err(_) => false,
    };
    // The list of profiles, when it changed here or on another device.
    if crate::profiles::due(library, account)? {
        match crate::profiles::sync(&client, library, account) {
            Ok(true) => {
                report.profile_gone = true;
                return Ok(report);
            }
            Ok(false) => {}
            Err(error) if error.starts_with(AUTH) => return Err(error),
            Err(error) => report.failed.push(format!("Perfis: {error}")),
        }
    }
    // Only the profile in use syncs, and only its own hidden files.
    let mark = library.profiles()?.drive_mark();
    let (stale, due) = feed::stale(library, account)?;
    let leftovers: bool = library
        .db()?
        .query_row("SELECT leftovers FROM cloud WHERE singleton=1", [], |r| r.get::<_, i64>(0))
        .map_err(|e| e.to_string())?
        != 0;
    if fresh && stale == 0 && !due && !leftovers && !pending(library)? {
        return Ok(report);
    }
    // Nothing new on Drive, something to send: only that, with no listing.
    if fresh && stale == 0 && !due && !leftovers {
        match push_only(&client, library, account) {
            Ok(Some(pushed)) if pushed.failed.is_empty() => return Ok(pushed),
            Err(error) if error.starts_with(AUTH) => return Err(error),
            // Not enough, or something failed: the full sync below.
            _ => {}
        }
    }
    let folder = folder_known(&client, library, account, fresh)?;
    trash_pending(&client, library, account)?;

    // What Drive holds, asked at once: the EPUBs by the book's content hash,
    // and the hidden files.
    let books_query = format!("'{folder}' in parents and trashed=false and appProperties has {{ key='codice' and value='book' }}");
    let epub_fields = if leftovers { "id,appProperties,permissions(id,role)" } else { "id,appProperties" };
    let (epub_files, hidden_files) = std::thread::scope(|scope| {
        let epubs = scope.spawn(|| client.list_values(&books_query, epub_fields));
        let hidden = scope.spawn(|| client.list("trashed=false", HIDDEN));
        let join = |error: Box<dyn std::any::Any + Send>| format!("Falha na sincronização: {error:?}");
        (epubs.join().map_err(join), hidden.join().map_err(join))
    });
    let (epub_files, hidden_files) = (epub_files??, hidden_files??);
    let mut remote_books: HashMap<String, String> = HashMap::new();
    // Books uploaded as PDF say so in appProperties.
    let mut remote_pdfs: HashSet<String> = HashSet::new();
    for file in &epub_files {
        if let (Some(sha), Some("pdf")) = (file["appProperties"]["sha"].as_str(), file["appProperties"]["format"].as_str()) {
            remote_pdfs.insert(sha.to_string());
        }
        let (Some(id), Some(sha)) = (file["id"].as_str(), file["appProperties"]["sha"].as_str()) else { continue };
        if valid_id(sha).is_ok() {
            remote_books.entry(sha.to_string()).or_insert_with(|| id.to_string());
        }
    }
    if leftovers {
        let result = remove_friends(&client, &folder, &epub_files, &hidden_files);
        if result.is_ok() {
            library.db()?.execute("UPDATE cloud SET leftovers=0", []).map_err(|e| e.to_string())?;
        }
        note(&mut report, "Amigos", result)?;
    }
    let mut hidden: Hidden = HashMap::new();
    let mut hidden_books: Vec<(String, String)> = Vec::new();
    // Details of books other profiles keep: a book another profile put on
    // Drive comes to this one with them, and this profile then keeps its own.
    let mut others: HashMap<String, String> = HashMap::new();
    for file in hidden_files {
        if file.properties.get("codice").is_some_and(|kind| kind == "details") {
            if let Some(sha) = file.properties.get("sha").filter(|sha| valid_id(sha).is_ok()) {
                // The legacy profile's (no mark) are the oldest and preferred.
                if file.properties.get("profile").is_none() || !others.contains_key(sha) {
                    others.insert(sha.clone(), file.id.clone());
                }
            }
        }
        if let Some((name, sha)) = hidden_name(&file, mark.as_deref()) {
            if let Some(sha) = sha {
                hidden_books.push((sha, file.id.clone()));
            }
            hidden.entry(name).or_insert((file.id, file.version));
        }
    }
    // Details files of earlier versions, in the visible folder "Dados".
    let old_folder = old_data_folder(&client, library, account, &folder)?;
    let mut old_data: HashMap<String, String> = HashMap::new();
    if let Some(old) = &old_folder {
        for file in client.list(&format!("'{old}' in parents and trashed=false and appProperties has {{ key='codice' and value='data' }}"), "drive")? {
            if let Some(sha) = file.properties.get("sha").filter(|sha| valid_id(sha).is_ok()) {
                old_data.entry(sha.clone()).or_insert(file.id);
            }
        }
    }
    // The EPUBs.
    let locals = local_books(library)?;
    let auto = auto_export(library)?;
    let known_books: HashSet<String> = locals.iter().map(|book| book.id.clone()).collect();
    let mut uploaded: HashSet<String> = HashSet::new();
    for book in &locals {
        let downloaded = library.book_path(&book.id).is_file();
        let linked = book.account.as_deref() == Some(account) && book.drive_id.is_some();
        match remote_books.get(&book.id) {
            // Deleted from Drive, here or on another device: it leaves the library.
            None if linked => {
                library.delete(&book.id, false)?;
                report.removed += 1;
            }
            // Only on this device: send it to Drive, with automatic export on
            // or when the user asked; otherwise it stays only here.
            None if downloaded && (auto || book.export) => {
                let result = upload_book(&client, library, book, account, &folder);
                if result.is_ok() {
                    report.uploaded += 1;
                    uploaded.insert(book.id.clone());
                }
                note(&mut report, &book.title, result)?;
            }
            None => {}
            Some(drive_id) => {
                if !linked || book.drive_id.as_deref() != Some(drive_id) {
                    library
                        .db()?
                        .execute("UPDATE books SET drive_account=?2, drive_id=?3 WHERE id=?1", params![book.id, account, drive_id])
                        .map_err(|e| e.to_string())?;
                }
            }
        }
    }

    // On Drive but not here yet: a preview with the cover and details.
    let mut new_books = Vec::new();
    for (sha, drive_id) in &remote_books {
        if known_books.contains(sha) {
            continue;
        }
        let name = format!("{sha}.details");
        let source = hidden
            .get(&name)
            .map(|(id, version)| (id.clone(), version.clone(), true))
            .or_else(|| old_data.get(sha).map(|id| (id.clone(), None, false)))
            .or_else(|| others.get(sha).map(|id| (id.clone(), None, false)));
        if let Some((meta_id, version, is_hidden)) = source {
            new_books.push((sha, drive_id, name, meta_id, version, is_hidden));
        }
    }
    let fetched = in_parallel(&new_books, |(_, _, _, meta_id, _, _)| client.fetch::<BookData>(meta_id));
    for ((sha, drive_id, name, meta_id, version, is_hidden), fetched) in new_books.iter().zip(fetched) {
        let (sha, drive_id, is_hidden) = (*sha, *drive_id, *is_hidden);
        let book = match fetched {
            Ok(book) if &book.id == sha => book.clean(),
            Ok(_) => continue,
            Err(error) if error.starts_with(AUTH) => return Err(error),
            Err(error) => {
                report.failed.push(error);
                continue;
            }
        };
        library
            .db()?
            .execute(
                "INSERT OR IGNORE INTO books(id,title,author,publisher,language,description,cover,activity_order,drive_account,drive_id,format)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,(SELECT COALESCE(MAX(activity_order),0)+1 FROM books),?8,?9,?10)",
                params![sha, book.title, book.author, book.publisher, book.language, book.description, book.cover, account, drive_id,
                    if remote_pdfs.contains(sha.as_str()) { "pdf" } else { "epub" }],
            )
            .map_err(|e| e.to_string())?;
        if is_hidden {
            remember(library, account, name, meta_id, version.as_deref())?;
        }
        report.added += 1;
    }
    // Everything else of each book on Drive, a few books at a time.
    let books: Vec<LocalBook> = local_books(library)?
        .into_iter()
        .filter(|book| book.account.as_deref() == Some(account) && (remote_books.contains_key(&book.id) || uploaded.contains(&book.id)))
        .collect();
    let done = in_parallel(&books, |book| {
        let mut files: Hidden = BOOK_FILES
            .iter()
            .filter_map(|kind| {
                let name = format!("{}.{kind}", book.id);
                hidden.get(&name).map(|file| (name, file.clone()))
            })
            .collect();
        let mut part = SyncReport::default();
        let result = sync_book(&client, library, account, &mut files, book, &mut part);
        (result, part, files)
    });
    for (book, (result, part, files)) in books.iter().zip(done) {
        report.updated += part.updated;
        report.reading += part.reading;
        report.failed.extend(part.failed);
        hidden.extend(files);
        note(&mut report, &book.title, result)?;
    }
    let result = sync_colors(&client, library, account, &mut hidden, &mut report);
    note(&mut report, "Cores", result)?;
    let result = sync_collections(&client, library, account, &mut hidden, &mut report);
    note(&mut report, "Coleções", result)?;
    let result = sync_categories(&client, library, account, &mut hidden, &mut report);
    note(&mut report, "Categorias", result)?;
    let result = sync_reviews(&client, library, account, &mut hidden, &mut report);
    note(&mut report, "Avaliações", result)?;
    let result = send_stats(&client, library, account, &mut hidden);
    note(&mut report, "Tempo de leitura", result)?;
    // Files of books no longer on Drive.
    for (sha, id) in hidden_books {
        if !remote_books.contains_key(&sha) && !uploaded.contains(&sha) {
            match client.delete(&id) {
                Ok(()) => {
                    library.db()?.execute("DELETE FROM drive_files WHERE file_id=?1", [&id]).map_err(|e| e.to_string())?;
                }
                Err(error) if error.starts_with(AUTH) => return Err(error),
                Err(error) => report.failed.push(error),
            }
        }
    }
    // Once every book's details are in the hidden folder, the old visible one goes.
    if let Some(old) = old_folder {
        if report.failed.is_empty() {
            client.trash(&old)?;
            forget_old_data_folder(library, account)?;
        }
    }
    if report.failed.is_empty() {
        feed::synced(library, account, stale)?;
    }
    Ok(report)
}

/// When the feed says Drive has nothing new for this profile, each of its
/// hidden files there is the version this device last sent or read
/// (drive_files): what changed here goes straight to them, with no listing.
/// The same steps as the full sync run, so with the versions known they only
/// send. None when that is not enough: a book still to upload, or a device
/// that never ran a full sync.
fn push_only(client: &Client, library: &Library, account: &str) -> Result<Option<SyncReport>> {
    let books = local_books(library)?;
    let linked = |book: &LocalBook| book.account.as_deref() == Some(account) && book.drive_id.is_some();
    let auto = auto_export(library)?;
    if books.iter().any(|book| (auto || book.export) && !linked(book) && library.book_path(&book.id).is_file()) {
        return Ok(None);
    }
    let mut hidden: Hidden = HashMap::new();
    let dirty: HashSet<String> = {
        let db = library.db()?;
        let mut query = db.prepare("SELECT name, file_id, version FROM drive_files WHERE account=?1").map_err(|e| e.to_string())?;
        let rows = query
            .query_map([account], |r| Ok((r.get::<_, String>(0)?, (r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?))))
            .map_err(|e| e.to_string())?;
        hidden.extend(rows.flatten());
        let mut query = db
            .prepare(
                "SELECT id FROM books WHERE drive_meta_dirty=1 OR items_dirty=1 OR sessions_dirty=1
                 UNION SELECT book_id FROM book_state WHERE dirty=1",
            )
            .map_err(|e| e.to_string())?;
        let rows = query.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
        rows.flatten().collect()
    };
    // Categories or reviews changed here, and this profile never saw their file on Drive
    // (another profile or device may have made it): the full sync looks for it.
    if hidden.is_empty() || (!hidden.contains_key("categories") && crate::categories::dirty(&library.root))
        || (!hidden.contains_key("reviews") && crate::reviews::dirty(library)?)
    {
        return Ok(None);
    }
    trash_pending(client, library, account)?;
    let mut report = SyncReport::default();
    let books: Vec<LocalBook> = books.into_iter().filter(|book| linked(book) && dirty.contains(&book.id)).collect();
    let done = in_parallel(&books, |book| {
        let mut files: Hidden = BOOK_FILES
            .iter()
            .filter_map(|kind| {
                let name = format!("{}.{kind}", book.id);
                hidden.get(&name).map(|file| (name, file.clone()))
            })
            .collect();
        let mut part = SyncReport::default();
        let result = sync_book(client, library, account, &mut files, book, &mut part);
        (result, part, files)
    });
    for (book, (result, part, files)) in books.iter().zip(done) {
        report.failed.extend(part.failed);
        hidden.extend(files);
        note(&mut report, &book.title, result)?;
    }
    let result = sync_colors(client, library, account, &mut hidden, &mut report);
    note(&mut report, "Cores", result)?;
    let result = sync_collections(client, library, account, &mut hidden, &mut report);
    note(&mut report, "Coleções", result)?;
    let result = sync_categories(client, library, account, &mut hidden, &mut report);
    note(&mut report, "Categorias", result)?;
    let result = sync_reviews(client, library, account, &mut hidden, &mut report);
    note(&mut report, "Avaliações", result)?;
    let result = send_stats(client, library, account, &mut hidden);
    note(&mut report, "Tempo de leitura", result)?;
    Ok(Some(report))
}

/// The details, reading state, quotes and bookmarks of one book on Drive.

fn sync_book(client: &Client, library: &Library, account: &str, hidden: &mut Hidden, book: &LocalBook, report: &mut SyncReport) -> Result<()> {
    // Details: an edit here wins; otherwise a change from another device comes here.
    let name = format!("{}.details", book.id);
    let remote = hidden.get(&name).cloned();
    match details_step(book.meta_dirty, remote.as_ref().map(|(id, _)| id.as_str()), known(library, account, &name)?.as_deref(), remote.as_ref().and_then(|(_, v)| v.as_deref())) {
        DetailsStep::Send => {
            put(client, library, account, hidden, &name, &serde_json::from_slice::<serde_json::Value>(&book_data(book)?).map_err(|e| e.to_string())?)?;
            library.db()?.execute("UPDATE books SET drive_meta_dirty=0 WHERE id=?1", [&book.id]).map_err(|e| e.to_string())?;
        }
        DetailsStep::Fetch => {
            let (id, version) = remote.unwrap_or_default();
            let data: BookData = client.fetch(&id)?;
            if data.id != book.id {
                return Err("Os dados do livro no Google Drive não correspondem a ele.".into());
            }
            if apply_book_data(library, &data)? {
                report.updated += 1;
            }
            remember(library, account, &name, &id, version.as_deref())?;
        }
        DetailsStep::Keep => {}
    }

    let mut reading = false;
    // Reading state: the newest change wins.
    let name = format!("{}.state", book.id);
    let local = data::local_state(library, &book.id)?;
    let remote = hidden.get(&name).cloned();
    let step = data::step(local.is_some(), local.as_ref().is_some_and(|(_, dirty)| *dirty), remote.as_ref().map(|(_, v)| v.as_deref()), known(library, account, &name)?.as_deref());
    let mut send = step == data::Step::Send;
    if step == data::Step::Fetch {
        let (id, version) = remote.unwrap_or_default();
        let theirs: data::StateData = client.fetch(&id)?;
        if theirs.id == book.id && data::apply_state(library, &theirs)? {
            reading = true;
        } else {
            // This device's state is newer: Drive gets it.
            send = local.as_ref().is_some_and(|(mine, _)| mine.updated_at > theirs.updated_at);
        }
        remember(library, account, &name, &id, version.as_deref())?;
    }
    if send {
        if let Some((mine, _)) = data::local_state(library, &book.id)? {
            put(client, library, account, hidden, &name, &mine)?;
            data::state_sent(library, &mine)?;
        }
    }

    // Quotes and bookmarks: both copies join.
    let name = format!("{}.items", book.id);
    let (mine, dirty) = data::local_items(library, &book.id)?;
    let has_any = !mine.items.is_empty() || !mine.deleted.is_empty();
    let remote = hidden.get(&name).cloned();
    let step = data::step(has_any, dirty, remote.as_ref().map(|(_, v)| v.as_deref()), known(library, account, &name)?.as_deref());
    let mut send = step == data::Step::Send;
    if step == data::Step::Fetch {
        let (id, version) = remote.unwrap_or_default();
        let theirs: data::ItemsData = client.fetch(&id)?;
        if theirs.id == book.id {
            if data::apply_items(library, &theirs)? {
                reading = true;
            }
            // Something here that Drive lacks goes there too.
            let (joined, _) = data::local_items(library, &book.id)?;
            send = joined.items != theirs.items || joined.deleted != theirs.deleted;
            if !send {
                data::items_sent(library, &joined)?;
            }
        }
        remember(library, account, &name, &id, version.as_deref())?;
    }
    if send {
        let (joined, _) = data::local_items(library, &book.id)?;
        put(client, library, account, hidden, &name, &joined)?;
        data::items_sent(library, &joined)?;
    }
    // Reading sessions: both copies join, like quotes.
    let name = format!("{}.sessions", book.id);
    let (mine, dirty) = sessions::local_sessions(library, &book.id)?;
    let remote = hidden.get(&name).cloned();
    let step = data::step(!mine.sessions.is_empty(), dirty, remote.as_ref().map(|(_, v)| v.as_deref()), known(library, account, &name)?.as_deref());
    let mut send = step == data::Step::Send;
    if step == data::Step::Fetch {
        let (id, version) = remote.unwrap_or_default();
        let theirs: sessions::SessionsData = client.fetch(&id)?;
        if theirs.id == book.id {
            sessions::apply_sessions(library, &theirs)?;
            let (joined, _) = sessions::local_sessions(library, &book.id)?;
            send = joined.sessions != theirs.sessions;
            if !send {
                sessions::sessions_sent(library, &joined)?;
            }
        }
        remember(library, account, &name, &id, version.as_deref())?;
    }
    if send {
        let (joined, _) = sessions::local_sessions(library, &book.id)?;
        put(client, library, account, hidden, &name, &joined)?;
        sessions::sessions_sent(library, &joined)?;
    }
    if reading {
        report.reading += 1;
    }
    Ok(())
}

/// This profile's whole reading time, for the other profiles' ranking (the
/// hidden file "stats"): sent when it changed. Nothing here reads theirs.
fn send_stats(client: &Client, library: &Library, account: &str, hidden: &mut Hidden) -> Result<()> {
    let (seconds, last_at) = crate::reading_sessions::reading_total(&*library.db()?).map_err(|e| e.to_string())?;
    let stats = crate::reading_sessions::StatsData { version: 1, seconds, last_at };
    let body = serde_json::to_string(&stats).map_err(|e| e.to_string())?;
    let sent: Option<String> = library
        .db()?
        .query_row("SELECT body FROM stats_sent WHERE account=?1", [account], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    if hidden.contains_key("stats") && sent.as_deref() == Some(body.as_str()) {
        return Ok(());
    }
    put(client, library, account, hidden, "stats", &stats)?;
    library
        .db()?
        .execute("INSERT INTO stats_sent(account,body) VALUES(?1,?2) ON CONFLICT(account) DO UPDATE SET body=excluded.body", params![account, body])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// The page colors: the newest change wins.

fn sync_colors(client: &Client, library: &Library, account: &str, hidden: &mut Hidden, report: &mut SyncReport) -> Result<()> {
    let local = data::local_colors(library)?;
    // Colors chosen before they went to Drive count as old (time 0): sent
    // when Drive has none, and replaced by any chosen on another device.
    let local_set = local.as_ref().is_some_and(|(mine, _)| !(mine.ink.is_null() && mine.paper.is_null() && mine.presets.is_null()));
    let remote = hidden.get("colors").cloned();
    let step = data::step(local_set, local.as_ref().is_some_and(|(_, dirty)| *dirty), remote.as_ref().map(|(_, v)| v.as_deref()), known(library, account, "colors")?.as_deref());
    let mut send = step == data::Step::Send;
    if step == data::Step::Fetch {
        let (id, version) = remote.unwrap_or_default();
        let theirs: data::ColorsData = client.fetch(&id)?;
        if data::apply_colors(library, &theirs)? {
            report.colors = true;
        } else {
            send = local.as_ref().is_some_and(|(mine, _)| mine.updated_at > theirs.updated_at);
        }
        remember(library, account, "colors", &id, version.as_deref())?;
    }
    if send {
        if let Some((mine, _)) = data::local_colors(library)? {
            put(client, library, account, hidden, "colors", &mine)?;
            data::colors_sent(library, &mine)?;
        }
    }
    Ok(())
}

/// The collections: joined with the ones from other devices, then sent back
/// when this device has something Drive does not.
fn sync_collections(client: &Client, library: &Library, account: &str, hidden: &mut Hidden, report: &mut SyncReport) -> Result<()> {
    let (mine, dirty) = data::local_collections(library)?;
    let remote = hidden.get("collections").cloned();
    let step = data::step(!mine.is_empty(), dirty, remote.as_ref().map(|(_, v)| v.as_deref()), known(library, account, "collections")?.as_deref());
    let send = step == data::Step::Send;
    if step == data::Step::Fetch {
        let (id, version) = remote.unwrap_or_default();
        let theirs: data::CollectionsData = client.fetch(&id)?;
        if data::apply_collections(library, &theirs)? {
            report.collections = true;
        }
        remember(library, account, "collections", &id, version.as_deref())?;
        // What is here and not in their copy goes back to Drive.
        let (joined, _) = data::local_collections(library)?;
        let out = data::outgoing_collections(&joined, &theirs);
        if out != theirs {
            put(client, library, account, hidden, "collections", &out)?;
        }
        data::collections_sent(library, &joined)?;
        return Ok(());
    }
    if send {
        put(client, library, account, hidden, "collections", &mine)?;
        data::collections_sent(library, &mine)?;
    }
    Ok(())
}

/// The categories (categories.rs): every profile's, so one file for the
/// whole account. Joined with Drive's copy, then sent back when this device
/// has something it does not.
fn sync_categories(client: &Client, library: &Library, account: &str, hidden: &mut Hidden, report: &mut SyncReport) -> Result<()> {
    let root = &library.root;
    let (mine, dirty) = crate::categories::local(root)?;
    let remote = hidden.get("categories").cloned();
    let step = data::step(dirty, dirty, remote.as_ref().map(|(_, v)| v.as_deref()), known(library, account, "categories")?.as_deref());
    if step == data::Step::Fetch {
        let (id, version) = remote.unwrap_or_default();
        let theirs: crate::categories::Data = client.fetch(&id)?;
        if crate::categories::apply(root, &theirs)? {
            report.categories = true;
        }
        remember(library, account, "categories", &id, version.as_deref())?;
        // What is here and not in their copy goes back to Drive.
        let (joined, _) = crate::categories::local(root)?;
        if !crate::categories::same(&joined, &theirs) {
            put(client, library, account, hidden, "categories", &joined)?;
        }
        crate::categories::sent(root, &joined)?;
        return Ok(());
    }
    if step == data::Step::Send {
        put(client, library, account, hidden, "categories", &mine)?;
        crate::categories::sent(root, &mine)?;
    }
    Ok(())
}

/// The reviews (reviews.rs): every profile's, in one file, like the categories.
fn sync_reviews(client: &Client, library: &Library, account: &str, hidden: &mut Hidden, report: &mut SyncReport) -> Result<()> {
    let (mine, dirty) = crate::reviews::local(library, account)?;
    let remote = hidden.get("reviews").cloned();
    let step = data::step(dirty, dirty, remote.as_ref().map(|(_, v)| v.as_deref()), known(library, account, "reviews")?.as_deref());
    if step == data::Step::Fetch {
        let (id, version) = remote.unwrap_or_default();
        let theirs: crate::reviews::Data = client.fetch(&id)?;
        if crate::reviews::apply(library, account, &theirs)? {
            report.reviews = true;
        }
        remember(library, account, "reviews", &id, version.as_deref())?;
        let (joined, _) = crate::reviews::local(library, account)?;
        if joined != theirs {
            put(client, library, account, hidden, "reviews", &joined)?;
        }
        return crate::reviews::sent(library, account, &joined);
    }
    if step == data::Step::Send {
        put(client, library, account, hidden, "reviews", &mine)?;
        crate::reviews::sent(library, account, &mine)?;
    }
    Ok(())
}

/// Amigos was removed (09/12/2026). What it left in this account's Drive
/// goes: the friends' access to the EPUBs, the catalog and the invitation
/// (to the Drive trash) and the hidden file with the friends' names.
fn remove_friends(client: &Client, folder: &str, epubs: &[serde_json::Value], hidden: &[RemoteFile]) -> Result<()> {
    for file in epubs {
        let Some(id) = file["id"].as_str() else { continue };
        for permission in file["permissions"].as_array().into_iter().flatten() {
            let Some(permission_id) = permission["id"].as_str() else { continue };
            if permission["role"] != "owner" {
                match client.request("DELETE", &format!("{API}/{id}/permissions/{permission_id}")).call() {
                    Ok(_) | Err(ureq::Error::Status(404, _)) => {}
                    Err(error) => return Err(http_error(error)),
                }
            }
        }
    }
    let query = format!(
        "'{folder}' in parents and trashed=false and (appProperties has {{ key='codice' and value='catalog' }} or appProperties has {{ key='codice' and value='invite' }})"
    );
    for file in client.list(&query, "drive")? {
        client.trash(&file.id)?;
    }
    for file in hidden.iter().filter(|file| file.properties.get("codice").is_some_and(|kind| kind == "friends")) {
        client.delete(&file.id)?;
    }
    Ok(())
}

fn upload_book(client: &Client, library: &Library, book: &LocalBook, account: &str, folder: &str) -> Result<()> {
    let path = library.book_path(&book.id);
    let pdf = library.is_pdf(&book.id);
    let mime = if pdf { "application/pdf" } else { "application/epub+zip" };
    let file = fs::File::open(&path).map_err(|e| format!("Falha ao ler a cópia local: {e}"))?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    let metadata = serde_json::json!({
        "name": file_name(&book.title, &book.author, pdf),
        "parents": [folder],
        "mimeType": mime,
        "appProperties": { "codice": "book", "sha": book.id, "format": if pdf { "pdf" } else { "epub" } },
    });
    let drive_id = client.upload(metadata, mime, file, size)?.id;
    library
        .db()?
        .execute("UPDATE books SET drive_account=?2, drive_id=?3, drive_export=0 WHERE id=?1", params![book.id, account, drive_id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Marks books to go to Drive on the next sync. Books already there, or not
/// downloaded, are left as they are; the answer is how many were marked.
#[tauri::command]
pub fn drive_export(library: State<Library>, ids: Vec<String>) -> Result<usize> {
    let account: Option<String> = library
        .db()?
        .query_row("SELECT account FROM cloud WHERE singleton=1", [], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    let account = account.ok_or("Conecte uma conta Google para exportar.")?;
    let mut marked = 0;
    for id in &ids {
        valid_id(id)?;
        if !library.book_path(id).is_file() {
            continue;
        }
        marked += library
            .db()?
            .execute(
                "UPDATE books SET drive_export=1 WHERE id=?1 AND NOT (drive_id IS NOT NULL AND drive_account IS ?2)",
                params![id, account],
            )
            .map_err(|e| e.to_string())?;
    }
    Ok(marked)
}

#[tauri::command]
pub fn drive_auto_export(library: State<Library>) -> Result<bool> {
    auto_export(&library)
}

#[tauri::command]
pub fn drive_set_auto_export(library: State<Library>, on: bool) -> Result<()> {
    library
        .db()?
        .execute(
            "INSERT INTO drive_options(singleton, auto_export) VALUES(1, ?1)
             ON CONFLICT(singleton) DO UPDATE SET auto_export=excluded.auto_export",
            [on as i64],
        )
        .map_err(|e| e.to_string())?;
    // Turned on again: the books that stayed only here go on the next sync.
    if on {
        for book in local_books(&library)? {
            if book.drive_id.is_none() && library.book_path(&book.id).is_file() {
                library.db()?.execute("UPDATE books SET drive_export=1 WHERE id=?1", [&book.id]).map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(())
}

/// Drive files of deleted books: the EPUB goes to the Drive trash, the hidden
/// files are deleted.
fn trash_pending(client: &Client, library: &Library, account: &str) -> Result<()> {
    let pending: Vec<(String, bool)> = {
        let db = library.db()?;
        let mut query = db.prepare("SELECT drive_id, hidden FROM drive_trash WHERE account=?1").map_err(|e| e.to_string())?;
        let rows = query.query_map([account], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0))).map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?
    };
    for (id, hidden) in pending {
        if hidden {
            client.delete(&id)?;
        } else {
            client.trash(&id)?;
        }
        library.db()?.execute("DELETE FROM drive_trash WHERE drive_id=?1", [&id]).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Downloads a book's EPUB from Drive into the library, checking that it is
/// the same file by its content hash.
fn download(library: &Library, token: &str, id: &str, progress: &Channel<f64>) -> Result<()> {
    valid_id(id)?;
    let client = Client::new(token)?;
    let drive_id: Option<String> = library
        .db()?
        .query_row("SELECT drive_id FROM books WHERE id=?1", [id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    let drive_id = drive_id.ok_or("Este livro não está no Google Drive.")?;
    let target = library.book_path(id);
    if target.is_file() {
        return Ok(());
    }
    let response = client.download(&drive_id)?;
    let total: Option<u64> = response.header("Content-Length").and_then(|value| value.parse().ok());
    let mut reader = response.into_reader().take(archive::MAX_INPUT as u64 + 1);
    let mut temp = NamedTempFile::new_in(library.stage_dir()).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 256 * 1024];
    let mut received: u64 = 0;
    let mut reported = -1.0;
    loop {
        let read = reader.read(&mut buffer).map_err(|_| "A conexão com o Google Drive caiu durante o download.")?;
        if read == 0 {
            break;
        }
        hash.update(&buffer[..read]);
        temp.write_all(&buffer[..read]).map_err(|e| e.to_string())?;
        received += read as u64;
        if received > archive::MAX_INPUT as u64 {
            return Err("O limite é de 64 MiB por livro.".into());
        }
        if let Some(total) = total.filter(|total| *total > 0) {
            let fraction = (received as f64 / total as f64).min(1.0);
            if fraction - reported >= 0.01 {
                reported = fraction;
                let _ = progress.send(fraction);
            }
        }
    }
    if format!("{:x}", hash.finalize()) != id {
        return Err("O arquivo do Google Drive não corresponde a este livro.".into());
    }
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    let pdf = crate::library::is_pdf_file(temp.path());
    let target = library.book_path_as(id, pdf);
    temp.persist(&target).map_err(|e| e.to_string())?;
    // The other profiles of the device list it too, with these details.
    let details = library
        .db()?
        .query_row("SELECT title,author,publisher,language,description,cover FROM books WHERE id=?1", [id], |r| {
            Ok(crate::library::Metadata { title: r.get(0)?, author: r.get(1)?, publisher: r.get(2)?, language: r.get(3)?, description: r.get(4)?, cover: r.get(5)? })
        })
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(details) = details {
        library.write_sidecar(id, &details, if pdf { "pdf" } else { "epub" })?;
    }
    Ok(())
}

async fn blocking<T: Send + 'static>(run: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(run).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn cloud_account(library: State<Library>) -> Result<Option<String>> {
    // The device's account, also before a profile opens.
    Ok(library.profiles()?.account.clone())
}


/// Connects an account, or disconnects with `None`. Previews of the previous
/// account stay saved, hidden, until it connects again.
#[tauri::command]
pub fn cloud_set_account(library: State<Library>, account: Option<String>) -> Result<()> {
    if let Some(account) = &account {
        check_account(account)?;
    }
    // The account is the device's: every profile opened here uses it.
    {
        let mut store = library.profiles()?;
        store.account = account.clone();
        store.save(&library.root)?;
    }
    if !library.connected() {
        return Ok(());
    }
    let db = library.db()?;
    match account {
        Some(account) => {
            check_account(&account)?;
            db.execute(
                "INSERT INTO cloud(singleton,account) VALUES(1,?1) ON CONFLICT(singleton) DO UPDATE SET account=excluded.account,
                 folder_id=CASE WHEN cloud.account=excluded.account THEN cloud.folder_id END,
                 data_folder_id=CASE WHEN cloud.account=excluded.account THEN cloud.data_folder_id END",
                [&account],
            )
            .map_err(|e| e.to_string())?;
        }
        None => {
            db.execute("DELETE FROM cloud", []).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn drive_sync(app: tauri::AppHandle, token: String, account: String) -> Result<SyncReport> {
    blocking(move || sync(&app.state::<Drive>(), &app.state::<Library>(), &token, &account)).await
}

/// Whether anything made here still has to reach Drive, so that leaving the
/// app or a book syncs only when there is something to send.
#[tauri::command]
pub fn drive_pending(library: State<Library>) -> Result<bool> {
    pending(&library)
}

/// Something made here that Drive does not have yet.
pub(crate) fn pending(library: &Library) -> Result<bool> {
    library
        .db()?
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM cloud) AND (
                EXISTS(SELECT 1 FROM drive_trash) OR EXISTS(SELECT 1 FROM books WHERE drive_meta_dirty=1 OR items_dirty=1 OR sessions_dirty=1 OR (drive_export=1 AND drive_id IS NULL))
                OR EXISTS(SELECT 1 FROM book_state WHERE dirty=1) OR EXISTS(SELECT 1 FROM preferences WHERE colors_dirty=1)
                OR EXISTS(SELECT 1 FROM collections_sync WHERE dirty=1) OR ?1)",
            [crate::categories::dirty(&library.root) || crate::reviews::dirty(library)?],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn drive_download(app: tauri::AppHandle, token: String, id: String, progress: Channel<f64>) -> Result<()> {
    blocking(move || download(&app.state::<Library>(), &token, &id, &progress)).await
}

/// Sends the Drive files of a book deleted from the library to the Drive
/// trash (the EPUB) or deletes them (its hidden data). Without a token they
/// wait for the next sync.
#[tauri::command]
pub async fn drive_trash_pending(app: tauri::AppHandle, token: String, account: String) -> Result<()> {
    blocking(move || {
        let client = Client::new(&token)?;
        trash_pending(&client, &app.state::<Library>(), &account)
    })
    .await
}

/// Removes the downloaded EPUB of a book that is on Drive; the preview stays.
#[tauri::command]
pub fn remove_download(library: State<Library>, id: String) -> Result<()> {
    valid_id(&id)?;
    let on_drive: bool = library
        .db()?
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM books b JOIN cloud c ON c.account=b.drive_account WHERE b.id=?1 AND b.drive_id IS NOT NULL)",
            [&id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !on_drive {
        return Err("Este livro ainda não foi salvo no Google Drive.".into());
    }
    match fs::remove_file(library.book_path(&id)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}
