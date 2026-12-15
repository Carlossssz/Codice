//! Profiles (15/12/2026): each person who reads on the device, or in the
//! Google account, has a profile with its own name. The book files are shared
//! (the folder "books" and the folder "Códice" on Drive); everything else is
//! the profile's own: covers and details, positions, status, collections,
//! quotes, reading time, colors and appearances. Each profile keeps it in its
//! own database (profiles/<id>/library.sqlite3) and, on Drive, in hidden
//! files marked with its id (appProperties "profile").
//!
//! The list of profiles lives in profiles.json on the device and in the
//! hidden file "profiles" of the account, where it joins profile by profile
//! (the newest change wins; a deleted profile is remembered).
//!
//! Before profiles, there was one database (library.sqlite3) and hidden files
//! with no profile. They belong to the "legacy" profile: the first profile of
//! the account (or of the device) takes them, as they are.

use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::{Path, PathBuf},
};
use tauri::{Manager, State};

use crate::{
    drive::{check_account, Client, Drive, Result, API},
    library::{now_ms, valid_id, write_whole, Library},
};

/// The hidden files that hold a profile's data, by their kind (appProperties "codice").
pub(crate) const DATA_KINDS: [&str; 6] = ["details", "state", "items", "sessions", "colors", "collections"];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub name: String,
    /// The Google account the profile belongs to; None until one connects.
    #[serde(default)]
    pub account: Option<String>,
    /// It holds the data from before profiles (see the module's notes).
    #[serde(default)]
    pub legacy: bool,
    /// An emoji, or a small photo as a data URL; None shows the initial.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Deleted {
    pub id: String,
    pub at: i64,
    #[serde(default)]
    pub legacy: bool,
    #[serde(default)]
    pub account: Option<String>,
}

/// profiles.json.
#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Store {
    /// The profile in use.
    #[serde(default)]
    pub active: Option<String>,
    /// The Google account connected on this device.
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default)]
    pub profiles: Vec<Profile>,
    #[serde(default)]
    pub deleted: Vec<Deleted>,
    /// Deleted profiles whose hidden files on Drive are still to go.
    #[serde(default)]
    pub purge: Vec<Deleted>,
    /// The hidden file "profiles" of each account: its id and the checksum
    /// this device last sent or read.
    #[serde(default)]
    pub drive: HashMap<String, (String, Option<String>)>,
    /// A change made here that the account's file does not have yet.
    #[serde(default)]
    pub dirty: bool,
    /// The feed of changes showed a new "profiles" file (not kept).
    #[serde(skip)]
    pub due: bool,
}

/// What the account's hidden file "profiles" holds.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Remote {
    pub version: u32,
    pub profiles: Vec<RemoteProfile>,
    pub deleted: Vec<RemoteDeleted>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteProfile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub legacy: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RemoteDeleted {
    pub id: String,
    pub at: i64,
    #[serde(default)]
    pub legacy: bool,
}

fn path_of(root: &Path) -> PathBuf {
    root.join("profiles.json")
}

pub(crate) fn folder_of(root: &Path, id: &str) -> PathBuf {
    root.join("profiles").join(id)
}

fn valid_profile_id(id: &str) -> Result<()> {
    if id.len() == 12 && id.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) {
        Ok(())
    } else {
        Err("Perfil inválido.".into())
    }
}

/// Largest photo kept as a profile icon (a 192 px JPEG is about 12 KB).
const ICON_BYTES: usize = 60_000;
/// Largest animated GIF: it travels in the account's list of profiles.
const GIF_BYTES: usize = 600_000;

/// An emoji (a few characters), or a JPEG/PNG/WebP photo or a GIF as a data URL.
fn clean_icon(icon: Option<&str>) -> Result<Option<String>> {
    let Some(icon) = icon.map(str::trim).filter(|i| !i.is_empty()) else { return Ok(None) };
    let limit = if icon.starts_with("data:image/gif;base64,") {
        Some(GIF_BYTES)
    } else if ["data:image/jpeg;base64,", "data:image/png;base64,", "data:image/webp;base64,"].iter().any(|p| icon.starts_with(p)) {
        Some(ICON_BYTES)
    } else {
        None
    };
    let fits = if let Some(limit) = limit {
        icon.len() <= limit && icon.split_once(',').is_some_and(|(_, b)| b.bytes().all(|c| c.is_ascii_alphanumeric() || b"+/=".contains(&c)))
    } else {
        icon.chars().count() <= 12 && !icon.chars().any(|c| c.is_control() || c.is_ascii_alphanumeric())
    };
    if fits { Ok(Some(icon.to_string())) } else { Err("Este ícone não serve.".into()) }
}

fn clean_name(name: &str) -> Result<String> {
    let name: String = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) {
        return Err("Escolha um nome de 1 a 40 letras.".into());
    }
    Ok(name)
}

impl Store {
    /// Reads profiles.json. On the first start after the update, the account
    /// connected in the old database stays connected.
    pub fn load(root: &Path) -> Result<Self> {
        match fs::read(path_of(root)) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("Lista de perfis ilegível: {e}")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let legacy = root.join("library.sqlite3");
                let account = if legacy.is_file() {
                    Connection::open(&legacy)
                        .and_then(|db| db.query_row("SELECT account FROM cloud WHERE singleton=1", [], |r| r.get::<_, String>(0)))
                        .ok()
                } else {
                    None
                };
                Ok(Self { account, ..Self::default() })
            }
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn save(&self, root: &Path) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        write_whole(&path_of(root), &bytes)
    }

    /// The profiles shown on this device: those of the connected account and
    /// those made before any account connected (all, with none connected).
    pub fn visible(&self) -> Vec<Profile> {
        let mut list: Vec<Profile> = self
            .profiles
            .iter()
            .filter(|p| self.account.is_none() || p.account.is_none() || p.account == self.account)
            .cloned()
            .collect();
        list.sort_by_key(|p| p.created_at);
        list
    }

    pub fn find(&self, id: &str) -> Option<&Profile> {
        self.profiles.iter().find(|p| p.id == id)
    }

    /// The mark of the active profile's hidden files on Drive: None for the
    /// legacy profile, whose files have none.
    pub fn drive_mark(&self) -> Option<String> {
        let profile = self.find(self.active.as_deref()?)?;
        (!profile.legacy).then(|| profile.id.clone())
    }

    fn check_free(&self, name: &str, except: Option<&str>) -> Result<()> {
        let taken = self
            .visible()
            .iter()
            .any(|p| Some(p.id.as_str()) != except && p.name.to_lowercase() == name.to_lowercase());
        if taken {
            return Err("Já existe um perfil com esse nome.".into());
        }
        Ok(())
    }
}

/// Opens a profile: its database comes into use and its books are listed.
/// The first profile of the device (or the legacy profile of the account)
/// takes the database from before profiles.
pub(crate) fn activate(library: &Library, id: &str) -> Result<bool> {
    valid_profile_id(id)?;
    let root = library.root.clone();
    let mut store = library.profiles()?;
    let profile = store.find(id).cloned().ok_or("Este perfil não existe mais.")?;
    let folder = folder_of(&root, id);
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let path = folder.join("library.sqlite3");
    let old = root.join("library.sqlite3");
    let nobody_legacy = store.profiles.iter().all(|p| !p.legacy);
    let mut adopted = false;
    if old.is_file() && !path.exists() && (profile.legacy || nobody_legacy) {
        // Closed already: no profile was open before this one.
        library.set_connection(None)?;
        fs::rename(&old, &path).map_err(|e| e.to_string())?;
        for suffix in ["-wal", "-shm"] {
            let extra = root.join(format!("library.sqlite3{suffix}"));
            if extra.exists() {
                let _ = fs::rename(&extra, folder.join(format!("library.sqlite3{suffix}")));
            }
        }
        adopted = true;
        if let Some(mine) = store.profiles.iter_mut().find(|p| p.id == id) {
            if !mine.legacy {
                mine.legacy = true;
                mine.updated_at = now_ms();
                store.dirty = true;
            }
        }
    }
    let db = Library::connect(&path, library.books_dir())?;
    // The account connected on the device is the profile's too.
    match &store.account {
        Some(account) => db.execute(
            "INSERT INTO cloud(singleton,account) VALUES(1,?1) ON CONFLICT(singleton) DO UPDATE SET account=excluded.account,
             folder_id=CASE WHEN cloud.account=excluded.account THEN cloud.folder_id END,
             data_folder_id=CASE WHEN cloud.account=excluded.account THEN cloud.data_folder_id END",
            [account],
        ),
        None => db.execute("DELETE FROM cloud", []),
    }
    .map_err(|e| e.to_string())?;
    library.set_connection(Some(db))?;
    store.active = Some(id.to_string());
    store.save(&root)?;
    drop(store);
    library.share_books()?;
    Ok(adopted)
}

/// Closes the profile in use; the app shows the list of profiles.
pub(crate) fn leave(library: &Library) -> Result<()> {
    let mut store = library.profiles()?;
    library.set_connection(None)?;
    store.active = None;
    store.save(&library.root)
}

fn new_id(store: &Store) -> String {
    let mut salt = 0u32;
    loop {
        let seed = format!("{}:{}:{:?}:{salt}", now_ms(), std::process::id(), std::time::Instant::now());
        let id = format!("{:x}", Sha256::digest(seed.as_bytes()))[..12].to_string();
        if store.find(&id).is_none() && !store.deleted.iter().any(|d| d.id == id) {
            return id;
        }
        salt += 1;
    }
}

pub(crate) fn create(library: &Library, name: &str) -> Result<Profile> {
    let name = clean_name(name)?;
    let mut store = library.profiles()?;
    store.check_free(&name, None)?;
    let now = now_ms();
    let profile = Profile { id: new_id(&store), name, account: store.account.clone(), legacy: false, icon: None, created_at: now, updated_at: now };
    store.profiles.push(profile.clone());
    store.dirty = true;
    store.save(&library.root)?;
    Ok(profile)
}

pub(crate) fn rename(library: &Library, id: &str, name: &str) -> Result<()> {
    let name = clean_name(name)?;
    let mut store = library.profiles()?;
    store.check_free(&name, Some(id))?;
    let profile = store.profiles.iter_mut().find(|p| p.id == id).ok_or("Este perfil não existe mais.")?;
    if profile.name != name {
        profile.name = name;
        profile.updated_at = now_ms();
        store.dirty = true;
        store.save(&library.root)?;
    }
    Ok(())
}

/// Changes or clears a profile's icon.
pub(crate) fn set_icon(library: &Library, id: &str, icon: Option<&str>) -> Result<()> {
    let icon = clean_icon(icon)?;
    let mut store = library.profiles()?;
    let profile = store.profiles.iter_mut().find(|p| p.id == id).ok_or("Este perfil não existe mais.")?;
    if profile.icon != icon {
        profile.icon = icon;
        profile.updated_at = now_ms();
        store.dirty = true;
        store.save(&library.root)?;
    }
    Ok(())
}

/// Deletes a profile and its data on this device; on Drive, its hidden
/// files go on the next sync. The shared books stay.
pub(crate) fn delete(library: &Library, id: &str) -> Result<()> {
    valid_profile_id(id)?;
    let mut store = library.profiles()?;
    if store.active.as_deref() == Some(id) {
        return Err("Saia do perfil antes de excluí-lo.".into());
    }
    let profile = store.find(id).cloned().ok_or("Este perfil não existe mais.")?;
    store.profiles.retain(|p| p.id != id);
    let gone = Deleted { id: id.into(), at: now_ms(), legacy: profile.legacy, account: profile.account.clone() };
    if profile.account.is_some() {
        store.purge.push(gone.clone());
    }
    store.deleted.push(gone);
    store.dirty = true;
    store.save(&library.root)?;
    let _ = fs::remove_dir_all(folder_of(&library.root, id));
    Ok(())
}

/// Profile by profile, the newest change wins, and a deletion wins over
/// older changes. Returns the joined list of the account and whether a
/// local profile lost the legacy data to another one of the account.
pub(crate) fn merge(store: &mut Store, account: &str, remote: Option<&Remote>) -> (Remote, Vec<String>, Vec<String>) {
    for profile in store.profiles.iter_mut().filter(|p| p.account.is_none()) {
        profile.account = Some(account.to_string());
    }
    for gone in store.deleted.iter_mut().filter(|d| d.account.is_none()) {
        gone.account = Some(account.to_string());
    }
    let mine = |p: &Profile| p.account.as_deref() == Some(account);
    let local: BTreeMap<String, Profile> = store.profiles.iter().filter(|p| mine(p)).map(|p| (p.id.clone(), p.clone())).collect();
    let mut joined: BTreeMap<String, RemoteProfile> = local
        .values()
        .map(|p| (p.id.clone(), RemoteProfile {
            id: p.id.clone(), name: p.name.clone(), legacy: p.legacy, icon: p.icon.clone(), created_at: p.created_at, updated_at: p.updated_at,
        }))
        .collect();
    let mut gone: BTreeMap<String, RemoteDeleted> = store
        .deleted
        .iter()
        .filter(|d| d.account.as_deref() == Some(account))
        .map(|d| (d.id.clone(), RemoteDeleted { id: d.id.clone(), at: d.at, legacy: d.legacy }))
        .collect();
    if let Some(remote) = remote {
        for theirs in &remote.profiles {
            if valid_profile_id(&theirs.id).is_err() || clean_name(&theirs.name).is_err() {
                continue;
            }
            match joined.get(&theirs.id) {
                Some(ours) if ours.updated_at >= theirs.updated_at => {}
                _ => {
                    // An icon this version cannot show is left out, not the profile.
                    let icon = clean_icon(theirs.icon.as_deref()).unwrap_or(None);
                    joined.insert(theirs.id.clone(), RemoteProfile { icon, ..theirs.clone() });
                }
            }
        }
        for theirs in &remote.deleted {
            let entry = gone.entry(theirs.id.clone()).or_insert_with(|| theirs.clone());
            entry.at = entry.at.max(theirs.at);
        }
    }
    joined.retain(|id, p| gone.get(id).is_none_or(|d| d.at < p.updated_at));
    // The legacy data has one owner: the one the account's file names, or,
    // for a new file, the profile that took this device's old data, or the oldest.
    let named = remote.and_then(|r| r.profiles.iter().find(|p| p.legacy && joined.contains_key(&p.id)).map(|p| p.id.clone()));
    let claimed = joined.values().filter(|p| p.legacy).min_by_key(|p| p.created_at).map(|p| p.id.clone());
    let legacy_gone = remote.is_some_and(|r| r.deleted.iter().any(|d| d.legacy)) || gone.values().any(|d| d.legacy);
    let owner = match remote {
        Some(_) => named.or(claimed),
        None if legacy_gone => claimed,
        None => claimed.or_else(|| joined.values().min_by_key(|p| p.created_at).map(|p| p.id.clone())),
    };
    for profile in joined.values_mut() {
        profile.legacy = Some(&profile.id) == owner.as_ref();
    }
    let mut lost_legacy = Vec::new();
    let mut removed = Vec::new();
    for (id, before) in &local {
        match joined.get(id) {
            None => removed.push(id.clone()),
            Some(after) if before.legacy && !after.legacy => lost_legacy.push(id.clone()),
            _ => {}
        }
    }
    store.profiles.retain(|p| !mine(p));
    store.profiles.extend(joined.values().map(|p| Profile {
        id: p.id.clone(),
        name: p.name.clone(),
        account: Some(account.to_string()),
        legacy: p.legacy,
        icon: p.icon.clone(),
        created_at: p.created_at,
        updated_at: p.updated_at,
    }));
    store.deleted.retain(|d| d.account.as_deref() != Some(account));
    store.deleted.extend(gone.values().map(|d| Deleted { id: d.id.clone(), at: d.at, legacy: d.legacy, account: Some(account.to_string()) }));
    let out = Remote { version: 1, profiles: joined.into_values().collect(), deleted: gone.into_values().collect() };
    (out, removed, lost_legacy)
}

/// A profile that lost the legacy data keeps its own: what it knew of the
/// unmarked files on Drive is forgotten, and the next sync sends its data
/// as new files of its own.
fn forget_drive(db: &Connection) -> Result<()> {
    db.execute_batch("DELETE FROM drive_files; DELETE FROM drive_feed;").map_err(|e| e.to_string())
}

/// Joins the account's list of profiles with this device's, sends it back
/// when it changed and deletes on Drive the data of deleted profiles.
/// Returns true when the profile in use was deleted on another device.
pub(crate) fn sync(client: &Client, library: &Library, account: &str) -> Result<bool> {
    check_account(account)?;
    let found = client.list_values_in("appDataFolder", "trashed=false and appProperties has { key='codice' and value='profiles' }", "id,md5Checksum")?;
    let file = found.first().and_then(|f| Some((f["id"].as_str()?.to_string(), f["md5Checksum"].as_str().map(String::from))));
    let remote: Option<Remote> = match &file {
        Some((id, _)) => Some(client.fetch(id)?),
        None => None,
    };
    let mut store = library.profiles()?;
    let (out, removed, lost_legacy) = merge(&mut store, account, remote.as_ref());
    let root = library.root.clone();
    let mut gone = false;
    for id in &removed {
        if store.active.as_deref() == Some(id.as_str()) {
            library.set_connection(None)?;
            store.active = None;
            gone = true;
        }
        let _ = fs::remove_dir_all(folder_of(&root, id));
    }
    for id in &lost_legacy {
        if store.active.as_deref() == Some(id.as_str()) {
            forget_drive(&*library.db()?)?;
        } else if let Ok(db) = Connection::open(folder_of(&root, id).join("library.sqlite3")) {
            let _ = forget_drive(&db);
        }
    }
    let changed = remote.as_ref() != Some(&out);
    let mut known = file.clone();
    if changed {
        let bytes = serde_json::to_vec(&out).map_err(|e| e.to_string())?;
        known = Some(match &file {
            Some((id, _)) => (id.clone(), client.replace(id, "application/json", &bytes)?),
            None => {
                let metadata = serde_json::json!({ "name": "profiles.json", "parents": ["appDataFolder"], "mimeType": "application/json",
                    "appProperties": { "codice": "profiles" } });
                let created = client.upload(metadata, "application/json", bytes.as_slice(), bytes.len() as u64)?;
                (created.id, created.version)
            }
        });
    }
    if let Some(known) = known {
        store.drive.insert(account.to_lowercase(), known);
    }
    store.dirty = false;
    store.due = false;
    store.save(&root)?;
    // The data of deleted profiles, on Drive.
    let purge: Vec<Deleted> = store.purge.iter().filter(|d| d.account.as_deref() == Some(account)).cloned().collect();
    drop(store);
    if !purge.is_empty() {
        let hidden = client.list_values_in("appDataFolder", "trashed=false", "id,appProperties")?;
        for gone_profile in &purge {
            let ids: Vec<&str> = hidden
                .iter()
                .filter(|file| {
                    let kind = file["appProperties"]["codice"].as_str().unwrap_or("");
                    let mark = file["appProperties"]["profile"].as_str();
                    let theirs = if gone_profile.legacy { mark.is_none() } else { mark == Some(gone_profile.id.as_str()) };
                    theirs && DATA_KINDS.contains(&kind)
                })
                .filter_map(|file| file["id"].as_str())
                .collect();
            // One file per book and kind: a few at a time.
            let done = crate::drive::in_parallel(&ids, |id| match client.request("DELETE", &format!("{API}/{id}")).call() {
                Ok(_) | Err(ureq::Error::Status(404, _)) => Ok(()),
                Err(error) => Err(crate::drive::http_error(error)),
            });
            done.into_iter().collect::<Result<Vec<()>>>()?;

            let mut store = library.profiles()?;
            store.purge.retain(|d| d.id != gone_profile.id);
            store.save(&root)?;
        }
    }
    Ok(gone)
}

/// Whether the list of profiles should be joined with the account's now.
pub(crate) fn due(library: &Library, account: &str) -> Result<bool> {
    let store = library.profiles()?;
    Ok(store.dirty || store.due || !store.drive.contains_key(&account.to_lowercase()) || store.purge.iter().any(|d| d.account.as_deref() == Some(account)))
}

/// The feed of changes showed the account's "profiles" file: a checksum
/// other than the one this device knows means another device changed it.
pub(crate) fn seen(library: &Library, account: &str, file_id: &str, checksum: Option<&str>) -> Result<()> {
    let mut store = library.profiles()?;
    let known = store.drive.get(&account.to_lowercase());
    if !known.is_some_and(|(id, version)| id == file_id && version.as_deref() == checksum) {
        store.due = true;
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileState {
    active: Option<Profile>,
    account: Option<String>,
    profiles: Vec<Profile>,
    /// Every profile kept on this device, of any account: the page keeps
    /// the settings of these and forgets the others'.
    known: Vec<String>,
}

#[tauri::command]
pub fn profile_state(library: State<Library>) -> Result<ProfileState> {
    let store = library.profiles()?;
    let active = store.active.as_deref().and_then(|id| store.find(id)).cloned().filter(|_| library.connected());
    Ok(ProfileState {
        active,
        account: store.account.clone(),
        profiles: store.visible(),
        known: store.profiles.iter().map(|p| p.id.clone()).collect(),
    })
}

#[tauri::command]
pub fn profile_create(library: State<Library>, name: String) -> Result<Profile> {
    create(&library, &name)
}

#[tauri::command]
pub fn profile_rename(library: State<Library>, id: String, name: String) -> Result<()> {
    rename(&library, &id, &name)
}

/// How far another profile of the account is in a book.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OtherReading {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    pub status: Option<String>,
    pub progress: Option<i64>,
    /// Time reading the book, in seconds.
    pub seconds: i64,
}

/// The mark of a profile's files on Drive ('' for the legacy profile).
fn mark_of(profile: &Profile) -> String {
    if profile.legacy { String::new() } else { profile.id.clone() }
}

/// A profile's own database on this device, when it was used here. Only the
/// profile in use is open, so nothing else writes to the others.
fn profile_db(root: &Path, id: &str) -> Option<Connection> {
    let path = folder_of(root, id).join("library.sqlite3");
    if !path.is_file() {
        return None;
    }
    let db = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX).ok()?;
    let _ = db.busy_timeout(std::time::Duration::from_millis(300));
    Some(db)
}

/// The account's profiles other than the one in use, and the data folder.
fn other_profiles(library: &Library) -> Result<(PathBuf, Vec<Profile>)> {
    let store = library.profiles()?;
    let active = store.active.clone();
    Ok((library.root.clone(), store.visible().into_iter().filter(|p| Some(&p.id) != active.as_ref()).collect()))
}

/// The reading of a book in the account's other profiles, as last seen here:
/// what was read from Drive when the book page opened before, or the
/// profile's own database when it was used on this device, whichever is
/// newer. No network. A profile that has not started the book is left out.
pub(crate) fn others_reading(library: &Library, book_id: &str) -> Result<Vec<OtherReading>> {
    valid_id(book_id)?;
    let (root, profiles) = other_profiles(library)?;
    let mut states: HashMap<String, (Option<String>, Option<i64>, i64)> = HashMap::new();
    let mut times: HashMap<String, (i64, i64)> = HashMap::new();
    {
        let db = library.db()?;
        let mut query = db
            .prepare("SELECT profile, status, progress, updated_at FROM other_states WHERE book_id=?1")
            .map_err(|e| e.to_string())?;
        let rows = query
            .query_map([book_id], |r| Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?, r.get(3)?))))
            .map_err(|e| e.to_string())?;
        states.extend(rows.flatten());
        let mut query = db
            .prepare("SELECT profile, seconds, last_at FROM other_sessions WHERE book_id=?1")
            .map_err(|e| e.to_string())?;
        let rows = query
            .query_map([book_id], |r| Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?))))
            .map_err(|e| e.to_string())?;
        times.extend(rows.flatten());
    }
    let mut found = Vec::new();
    for profile in profiles {
        let mark = mark_of(&profile);
        let mut state = states.remove(&mark);
        let mut time = times.remove(&mark);
        if let Some(db) = profile_db(&root, &profile.id) {
            let local = db
                .query_row("SELECT status, progress, updated_at FROM book_state WHERE book_id=?1", [book_id], |r| {
                    Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<i64>>(1)?, r.get::<_, i64>(2)?))
                })
                .optional();
            if let Ok(Some(local)) = local {
                if state.as_ref().is_none_or(|s| s.2 < local.2) {
                    state = Some(local);
                }
            }
            if let Ok(local) = crate::reading_sessions::book_time(&db, book_id) {
                if time.is_none_or(|t| t.1 < local.1) {
                    time = Some(local);
                }
            }
        }
        let (status, progress, _) = state.unwrap_or((None, None, 0));
        let seconds = time.map_or(0, |t| t.0);
        if progress.is_some_and(|p| p > 0) || status.as_deref() == Some("Lidos") || seconds > 0 {
            found.push(OtherReading { id: profile.id, name: profile.name, icon: profile.icon, status, progress, seconds });
        }
    }
    Ok(found)
}

/// The other profiles' files of one kind (and of one book), as (mark, id,
/// md5): one listing.
fn others_files(client: &Client, library: &Library, kind: &str, book_id: Option<&str>) -> Result<Vec<(String, String, Option<String>)>> {
    let mine = library.profiles()?.drive_mark().unwrap_or_default();
    let mut query = format!("trashed=false and appProperties has {{ key='codice' and value='{kind}' }}");
    if let Some(book_id) = book_id {
        query.push_str(&format!(" and appProperties has {{ key='sha' and value='{book_id}' }}"));
    }
    let files = client.list_values_in("appDataFolder", &query, "id,md5Checksum,appProperties")?;
    Ok(files
        .iter()
        .filter_map(|file| {
            let mark = file["appProperties"]["profile"].as_str().unwrap_or("").to_string();
            let id = file["id"].as_str()?.to_string();
            (mark != mine && (mark.is_empty() || valid_profile_id(&mark).is_ok())).then(|| (mark, id, file["md5Checksum"].as_str().map(String::from)))
        })
        .collect())
}

/// Of `files`, the ones not read before (another file or another md5 than
/// the `known` ones, by mark).
fn changed<'a>(files: &'a [(String, String, Option<String>)], known: &HashMap<String, (String, Option<String>)>) -> Vec<&'a (String, String, Option<String>)> {
    files
        .iter()
        .filter(|(mark, id, version)| known.get(mark).is_none_or(|(known_id, known_version)| known_id != id || known_version != version))
        .collect()
}

/// The (file, md5) of each mark already read, from a table keyed by profile.
fn known_files(library: &Library, sql: &str, args: impl rusqlite::Params) -> Result<HashMap<String, (String, Option<String>)>> {
    let db = library.db()?;
    let mut query = db.prepare(sql).map_err(|e| e.to_string())?;
    let rows = query
        .query_map(args, |r| Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?))))
        .map_err(|e| e.to_string())?;
    Ok(rows.flatten().collect())
}

/// Reads from Drive the other profiles' state and time in one book: one
/// listing of that book's state and sessions files each, then only the files
/// that changed since last time. Nothing else of the other profiles is read,
/// and nothing runs in the background.
pub(crate) fn fetch_others_reading(client: &Client, library: &Library, book_id: &str) -> Result<()> {
    valid_id(book_id)?;
    let (states, sessions) = std::thread::scope(|scope| {
        let sessions = scope.spawn(|| others_files(client, library, "sessions", Some(book_id)));
        (others_files(client, library, "state", Some(book_id)), sessions.join().unwrap_or_else(|_| Err("Falha ao ler o Drive.".into())))
    });
    let (states, sessions) = (states?, sessions?);
    let known_states = known_files(library, "SELECT profile, file_id, version FROM other_states WHERE book_id=?1", [book_id])?;
    let known_sessions = known_files(library, "SELECT profile, file_id, version FROM other_sessions WHERE book_id=?1", [book_id])?;
    let new_states = changed(&states, &known_states);
    let new_sessions = changed(&sessions, &known_sessions);
    let (read_states, read_sessions) = std::thread::scope(|scope| {
        let read_sessions = scope.spawn(|| crate::drive::in_parallel(&new_sessions, |(_, id, _)| client.fetch::<crate::reading_sessions::SessionsData>(id)));
        (
            crate::drive::in_parallel(&new_states, |(_, id, _)| client.fetch::<crate::drive_data::StateData>(id)),
            read_sessions.join().unwrap_or_default(),
        )
    });
    let db = library.db()?;
    for ((mark, id, version), data) in new_states.into_iter().zip(read_states) {
        let Ok(data) = data else { continue };
        if data.id != book_id {
            continue;
        }
        db.execute(
            "INSERT INTO other_states(profile,book_id,file_id,version,status,progress,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7)
             ON CONFLICT(profile,book_id) DO UPDATE SET file_id=excluded.file_id, version=excluded.version, status=excluded.status,
                progress=excluded.progress, updated_at=excluded.updated_at",
            rusqlite::params![mark, book_id, id, version, data.status, data.progress, data.updated_at],
        )
        .map_err(|e| e.to_string())?;
    }
    for ((mark, id, version), data) in new_sessions.into_iter().zip(read_sessions) {
        let Ok(data) = data else { continue };
        if data.id != book_id {
            continue;
        }
        let seconds: i64 = data.sessions.iter().map(|s| s.seconds.max(0)).sum();
        let last_at = data.sessions.iter().map(|s| s.ended_at).max().unwrap_or(0);
        db.execute(
            "INSERT INTO other_sessions(profile,book_id,file_id,version,seconds,last_at) VALUES(?1,?2,?3,?4,?5,?6)
             ON CONFLICT(profile,book_id) DO UPDATE SET file_id=excluded.file_id, version=excluded.version, seconds=excluded.seconds, last_at=excluded.last_at",
            rusqlite::params![mark, book_id, id, version, seconds, last_at],
        )
        .map_err(|e| e.to_string())?;
    }
    // A profile whose file is gone (deleted) leaves the book page.
    for mark in known_states.keys().filter(|mark| !states.iter().any(|(m, _, _)| m == *mark)) {
        db.execute("DELETE FROM other_states WHERE profile=?1 AND book_id=?2", [mark, book_id]).map_err(|e| e.to_string())?;
    }
    for mark in known_sessions.keys().filter(|mark| !sessions.iter().any(|(m, _, _)| m == *mark)) {
        db.execute("DELETE FROM other_sessions WHERE profile=?1 AND book_id=?2", [mark, book_id]).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// A profile in the ranking of reading time.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RankedProfile {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    pub seconds: i64,
    /// The profile in use.
    pub current: bool,
}

/// Every profile of the account with its whole reading time, the most first:
/// the one in use from its database, the others as last seen here (their
/// "stats" file read before, or their database when used on this device,
/// whichever is newer). No network.
pub(crate) fn ranking(library: &Library) -> Result<Vec<RankedProfile>> {
    let (root, profiles) = other_profiles(library)?;
    let current = {
        let store = library.profiles()?;
        let active = store.active.clone();
        store.visible().into_iter().find(|p| Some(&p.id) == active.as_ref())
    };
    let (mut totals, mine) = {
        let db = library.db()?;
        let mut query = db.prepare("SELECT profile, seconds, last_at FROM other_totals").map_err(|e| e.to_string())?;
        let rows = query
            .query_map([], |r| Ok((r.get::<_, String>(0)?, (r.get::<_, i64>(1)?, r.get::<_, i64>(2)?))))
            .map_err(|e| e.to_string())?;
        let totals: HashMap<String, (i64, i64)> = rows.flatten().collect();
        (totals, crate::reading_sessions::reading_total(&*db).map_err(|e| e.to_string())?.0)
    };
    let mut list = Vec::new();
    if let Some(profile) = current {
        list.push(RankedProfile { id: profile.id, name: profile.name, icon: profile.icon, seconds: mine, current: true });
    }
    for profile in profiles {
        let mut total = totals.remove(&mark_of(&profile));
        if let Some(local) = profile_db(&root, &profile.id).and_then(|db| crate::reading_sessions::reading_total(&db).ok()) {
            if total.is_none_or(|t| t.1 < local.1) {
                total = Some(local);
            }
        }
        list.push(RankedProfile { id: profile.id, name: profile.name, icon: profile.icon, seconds: total.map_or(0, |t| t.0), current: false });
    }
    list.sort_by(|a, b| b.seconds.cmp(&a.seconds).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(list)
}

/// Reads from Drive the other profiles' totals: one listing of the "stats"
/// files, then only the ones that changed since last time.
pub(crate) fn fetch_ranking(client: &Client, library: &Library) -> Result<()> {
    let files = others_files(client, library, "stats", None)?;
    let known = known_files(library, "SELECT profile, file_id, version FROM other_totals", [])?;
    let new = changed(&files, &known);
    let read = crate::drive::in_parallel(&new, |(_, id, _)| client.fetch::<crate::reading_sessions::StatsData>(id));
    let db = library.db()?;
    for ((mark, id, version), data) in new.into_iter().zip(read) {
        let Ok(data) = data else { continue };
        db.execute(
            "INSERT INTO other_totals(profile,file_id,version,seconds,last_at) VALUES(?1,?2,?3,?4,?5)
             ON CONFLICT(profile) DO UPDATE SET file_id=excluded.file_id, version=excluded.version, seconds=excluded.seconds, last_at=excluded.last_at",
            rusqlite::params![mark, id, version, data.seconds.max(0), data.last_at],
        )
        .map_err(|e| e.to_string())?;
    }
    for mark in known.keys().filter(|mark| !files.iter().any(|(m, _, _)| m == *mark)) {
        db.execute("DELETE FROM other_totals WHERE profile=?1", [mark]).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// What is known here, at once.
#[tauri::command]
pub async fn profiles_book_reading(app: tauri::AppHandle, book_id: String) -> Result<Vec<OtherReading>> {
    tauri::async_runtime::spawn_blocking(move || others_reading(&app.state::<Library>(), &book_id))
        .await
        .map_err(|e| e.to_string())?
}

/// The same after asking Drive about this one book. It does not wait for a
/// sync in progress: it only reads the other profiles' files.
#[tauri::command]
pub async fn profiles_book_reading_fetch(app: tauri::AppHandle, token: String, book_id: String) -> Result<Vec<OtherReading>> {
    tauri::async_runtime::spawn_blocking(move || {
        let library = app.state::<Library>();
        fetch_others_reading(&Client::new(&token)?, &library, &book_id)?;
        others_reading(&library, &book_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The ranking as known here, at once.
#[tauri::command]
pub async fn profiles_ranking(app: tauri::AppHandle) -> Result<Vec<RankedProfile>> {
    tauri::async_runtime::spawn_blocking(move || ranking(&app.state::<Library>()))
        .await
        .map_err(|e| e.to_string())?
}

/// The ranking after asking Drive for the other profiles' totals.
#[tauri::command]
pub async fn profiles_ranking_fetch(app: tauri::AppHandle, token: String) -> Result<Vec<RankedProfile>> {
    tauri::async_runtime::spawn_blocking(move || {
        let library = app.state::<Library>();
        fetch_ranking(&Client::new(&token)?, &library)?;
        ranking(&library)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn profile_set_icon(
library: State<Library>, id: String, icon: Option<String>) -> Result<()> {
    set_icon(&library, &id, icon.as_deref())
}

#[tauri::command]
pub fn profile_delete(library: State<Library>, id: String) -> Result<()> {
    delete(&library, &id)
}

/// Opens a profile. Waits for a sync of the previous one to end. Returns
/// whether it took the data from before profiles (the page then moves its
/// own settings from before profiles to it).
#[tauri::command]
pub async fn profile_activate(app: tauri::AppHandle, id: String) -> Result<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        let drive = app.state::<Drive>();
        let _busy = drive.busy.lock().map_err(|_| "Sincronização indisponível.")?;
        activate(&app.state::<Library>(), &id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn profile_leave(app: tauri::AppHandle) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let drive = app.state::<Drive>();
        let _busy = drive.busy.lock().map_err(|_| "Sincronização indisponível.")?;
        leave(&app.state::<Library>())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Joins the list of profiles with the account's, before the user picks one.
#[tauri::command]
pub async fn profiles_sync(app: tauri::AppHandle, token: String, account: String) -> Result<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        let drive = app.state::<Drive>();
        let _busy = drive.busy.lock().map_err(|_| "Sincronização indisponível.")?;
        let client = Client::new(&token)?;
        sync(&client, &app.state::<Library>(), &account)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(id: &str, name: &str, at: i64, legacy: bool) -> Profile {
        Profile { id: id.into(), name: name.into(), account: None, legacy, icon: None, created_at: at, updated_at: at }

    }

    #[test]
    fn profiles_join_by_newest_change_and_remember_deletions() {
        let me = "eu@gmail.com";
        let mut store = Store { profiles: vec![profile("aaaaaaaaaaaa", "Ana", 1, true), profile("bbbbbbbbbbbb", "Bia", 2, false)], ..Store::default() };
        // A new account file: the device's profiles join it, Ana keeps the old data.
        let (out, removed, lost) = merge(&mut store, me, None);
        assert_eq!(out.profiles.len(), 2);
        assert!(out.profiles.iter().any(|p| p.id == "aaaaaaaaaaaa" && p.legacy));
        assert!(removed.is_empty() && lost.is_empty());
        // Another device renamed Bia later and deleted Ana.
        let remote = Remote {
            version: 1,
            profiles: vec![RemoteProfile { id: "bbbbbbbbbbbb".into(), name: "Beatriz".into(), legacy: false, icon: None, created_at: 2, updated_at: 9 }],
            deleted: vec![RemoteDeleted { id: "aaaaaaaaaaaa".into(), at: 5, legacy: true }],
        };
        let (out, removed, _) = merge(&mut store, me, Some(&remote));
        assert_eq!(removed, vec!["aaaaaaaaaaaa".to_string()]);
        assert_eq!(out.profiles.len(), 1);
        assert_eq!(store.visible()[0].name, "Beatriz");
        assert!(!out.profiles[0].legacy);
    }

    #[test]
    fn the_account_decides_who_keeps_the_old_data() {
        let me = "eu@gmail.com";
        let mut store = Store { profiles: vec![profile("cccccccccccc", "Caio", 3, true)], ..Store::default() };
        let remote = Remote {
            version: 1,
            profiles: vec![RemoteProfile { id: "dddddddddddd".into(), name: "Davi".into(), legacy: true, icon: None, created_at: 1, updated_at: 1 }],
            deleted: vec![],
        };
        let (out, _, lost) = merge(&mut store, me, Some(&remote));
        assert_eq!(lost, vec!["cccccccccccc".to_string()]);
        assert!(out.profiles.iter().all(|p| p.legacy == (p.id == "dddddddddddd")));
    }
    #[test]
    fn icons_are_an_emoji_or_a_small_photo() {
        assert_eq!(clean_icon(Some(" 📚 ")).unwrap(), Some("📚".to_string()));
        assert_eq!(clean_icon(Some("")).unwrap(), None);
        assert_eq!(clean_icon(None).unwrap(), None);
        assert!(clean_icon(Some("data:image/jpeg;base64,/9j/4AAQ+/=")).unwrap().is_some());
        assert!(clean_icon(Some("abc")).is_err());
        assert!(clean_icon(Some("data:text/html;base64,PGI+")).is_err());
        assert!(clean_icon(Some("data:image/png;base64,\"x")).is_err());
        assert!(clean_icon(Some(&format!("data:image/png;base64,{}", "A".repeat(ICON_BYTES)))).is_err());
        assert!(clean_icon(Some(&format!("data:image/gif;base64,{}", "R0lG".repeat(ICON_BYTES / 4)))).unwrap().is_some());
        assert!(clean_icon(Some(&format!("data:image/gif;base64,{}", "A".repeat(GIF_BYTES)))).is_err());

    }

    #[test]
    fn the_newest_icon_wins_and_a_bad_one_is_dropped() {
        let me = "eu@exemplo.com";
        let mut store = Store::default();
        store.profiles.push(Profile { icon: Some("🦊".into()), ..profile("aaaaaaaaaaaa", "Ana", 5, false) });
        let remote = Remote {
            version: 1,
            profiles: vec![
                RemoteProfile { id: "aaaaaaaaaaaa".into(), name: "Ana".into(), legacy: false, icon: Some("🐢".into()), created_at: 5, updated_at: 8 },
                RemoteProfile { id: "bbbbbbbbbbbb".into(), name: "Bia".into(), legacy: false, icon: Some("<script>".into()), created_at: 6, updated_at: 6 },
            ],
            deleted: vec![],
        };
        let (out, _, _) = merge(&mut store, me, Some(&remote));
        let icon = |id: &str| store.profiles.iter().find(|p| p.id == id).unwrap().icon.clone();
        assert_eq!(icon("aaaaaaaaaaaa"), Some("🐢".into()));
        assert_eq!(icon("bbbbbbbbbbbb"), None);
        assert_eq!(out.profiles.len(), 2);
    }
}
