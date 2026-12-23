//! Avaliações (pedido do Carlos, 23/12/2026): each profile gives a book one
//! to five stars and, if it wants, a comment, and every profile sees them
//! all. They live in reviews.json beside profiles.json, not in a profile's
//! database, so another profile's review shows without opening it.
//!
//! Google Drive: the hidden file "reviews", with no profile mark, like the
//! categories. Joined review by review: the newest change wins, and a review
//! taken back stays recorded (no stars). Profiles of other Google accounts
//! used on this device are never sent, and a deleted profile's reviews go.
//! A book deleted keeps its reviews: they show again if it comes back.
use crate::library::{now_ms, valid_id, Library, Result};
use crate::profiles::Store;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

const LONGEST_COMMENT: usize = 2000;

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Review {
    /// 1 to 5; 0 is a review taken back.
    pub stars: u8,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub comment: String,
    pub updated_at: i64,
}

/// The file, here and on Drive (where `pending` is left out).
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug, Default)]
pub struct Data {
    /// By book, then by profile.
    #[serde(default)]
    pub reviews: BTreeMap<String, BTreeMap<String, Review>>,
    /// Changed here since last sent to Drive, "<book>/<profile>". One by one,
    /// because the profiles may be of different accounts.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub pending: BTreeSet<String>,
}

/// What the page sees.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookReview {
    id: String,
    name: String,
    icon: Option<String>,
    stars: u8,
    comment: String,
    updated_at: i64,
    /// The profile in use.
    current: bool,
}

/// One change at a time to the file.
static LOCK: Mutex<()> = Mutex::new(());

fn lock() -> std::sync::MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn path(root: &Path) -> PathBuf {
    root.join("reviews.json")
}

fn load(root: &Path) -> Result<Data> {
    match std::fs::read(path(root)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("Avaliações ilegíveis: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Data::default()),
        Err(e) => Err(format!("Falha ao ler as avaliações: {e}")),
    }
}

fn save(root: &Path, data: &Data) -> Result<()> {
    let target = path(root);
    let temporary = target.with_extension("json.tmp");
    let bytes = serde_json::to_vec(data).map_err(|e| e.to_string())?;
    std::fs::write(&temporary, bytes).map_err(|e| format!("Falha ao salvar as avaliações: {e}"))?;
    std::fs::rename(&temporary, &target).map_err(|e| format!("Falha ao salvar as avaliações: {e}"))
}

fn key(book: &str, profile: &str) -> String {
    format!("{book}/{profile}")
}

/// Whose reviews stay out of an account's file.
struct Out {
    /// Deleted profiles: their reviews leave this device too.
    gone: HashSet<String>,
    /// Profiles of other accounts: only kept here.
    foreign: HashSet<String>,
}

impl Out {
    fn of(store: &Store, account: Option<&str>) -> Self {
        Self {
            gone: store.deleted.iter().map(|d| d.id.clone()).filter(|id| store.find(id).is_none()).collect(),
            foreign: store.profiles.iter().filter(|p| p.account.is_some() && p.account.as_deref() != account).map(|p| p.id.clone()).collect(),
        }
    }

    fn sends(&self, profile: &str) -> bool {
        !self.gone.contains(profile) && !self.foreign.contains(profile)
    }
}

fn keep(data: &mut Data, wanted: impl Fn(&str) -> bool) {
    for reviews in data.reviews.values_mut() {
        reviews.retain(|profile, _| wanted(profile));
    }
    data.reviews.retain(|_, reviews| !reviews.is_empty());
    data.pending.retain(|key| key.split_once('/').is_some_and(|(_, profile)| wanted(profile)));
}

/// What goes to the account's file, and whether it has something new.
fn outgoing(data: &Data, out: &Out) -> (Data, bool) {
    let mut mine = data.clone();
    keep(&mut mine, |profile| out.sends(profile));
    let gone = data.reviews.values().flat_map(|reviews| reviews.keys()).any(|profile| out.gone.contains(profile));
    let dirty = gone || !mine.pending.is_empty();
    mine.pending.clear();
    (mine, dirty)
}

/// Theirs over mine where theirs is newer; what cannot be shown is left out.
fn join(mine: &mut Data, theirs: &Data, out: &Out) {
    for (book, reviews) in &theirs.reviews {
        if valid_id(book).is_err() {
            continue;
        }
        for (profile, review) in reviews {
            if !out.sends(profile) || review.stars > 5 || review.comment.chars().count() > LONGEST_COMMENT {
                continue;
            }
            let known = mine.reviews.entry(book.clone()).or_default();
            if known.get(profile).is_none_or(|ours| ours.updated_at < review.updated_at) {
                known.insert(profile.clone(), review.clone());
                mine.pending.remove(&key(book, profile));
            }
        }
    }
    keep(mine, |profile| !out.gone.contains(profile));
}

fn put(library: &Library, book: &str, stars: u8, comment: &str) -> Result<()> {
    valid_id(book)?;
    let comment = comment.trim();
    if comment.chars().count() > LONGEST_COMMENT {
        return Err("O comentário pode ter até 2.000 caracteres.".into());
    }
    let profile = library.profiles()?.active.clone().ok_or("Escolha um perfil.")?;
    let _guard = lock();
    let mut data = load(&library.root)?;
    let reviews = data.reviews.entry(book.to_string()).or_default();
    // Always newer than what it replaces, whatever the clocks say.
    let updated_at = reviews.get(&profile).map_or(0, |r| r.updated_at + 1).max(now_ms());
    reviews.insert(profile.clone(), Review { stars, comment: comment.into(), updated_at });
    data.pending.insert(key(book, &profile));
    save(&library.root, &data)
}

fn list(library: &Library, book: &str) -> Result<Vec<BookReview>> {
    valid_id(book)?;
    let (profiles, active) = {
        let store = library.profiles()?;
        (store.visible(), store.active.clone())
    };
    let _guard = lock();
    let mut reviews = load(&library.root)?.reviews.remove(book).unwrap_or_default();
    let mut found: Vec<BookReview> = profiles
        .into_iter()
        .filter_map(|p| {
            let review = reviews.remove(&p.id).filter(|r| r.stars > 0)?;
            Some(BookReview { current: Some(&p.id) == active.as_ref(), id: p.id, name: p.name, icon: p.icon,
                stars: review.stars, comment: review.comment, updated_at: review.updated_at })
        })
        .collect();
    found.sort_by_key(|r| (!r.current, -r.updated_at));
    Ok(found)
}

/// The book's reviews: the one of the profile in use first, then the newest.
#[tauri::command]
pub fn book_reviews(state: State<Library>, book_id: String) -> Result<Vec<BookReview>> {
    list(&state, &book_id)
}

#[tauri::command]
pub fn set_book_review(state: State<Library>, book_id: String, stars: u8, comment: String) -> Result<()> {
    if !(1..=5).contains(&stars) {
        return Err("Escolha de 1 a 5 estrelas.".into());
    }
    put(&state, &book_id, stars, &comment)
}

#[tauri::command]
pub fn remove_book_review(state: State<Library>, book_id: String) -> Result<()> {
    put(&state, &book_id, 0, "")
}

/// Something the connected account's file does not have yet.
pub(crate) fn dirty(library: &Library) -> Result<bool> {
    let out = {
        let store = library.profiles()?;
        Out::of(&store, store.account.as_deref())
    };
    let _guard = lock();
    Ok(outgoing(&load(&library.root)?, &out).1)
}

/// What this device has for the account, and whether it changed since sent.
pub(crate) fn local(library: &Library, account: &str) -> Result<(Data, bool)> {
    let out = Out::of(&*library.profiles()?, Some(account));
    let _guard = lock();
    Ok(outgoing(&load(&library.root)?, &out))
}

/// Joins the account's file with these. True when something here changed.
pub(crate) fn apply(library: &Library, account: &str, theirs: &Data) -> Result<bool> {
    let out = Out::of(&*library.profiles()?, Some(account));
    let _guard = lock();
    let before = load(&library.root)?;
    let mut data = before.clone();
    join(&mut data, theirs, &out);
    let changed = data != before;
    if changed {
        save(&library.root, &data)?;
    }
    Ok(changed)
}

/// Sent: a review changed again meanwhile still waits.
pub(crate) fn sent(library: &Library, account: &str, sent: &Data) -> Result<()> {
    let out = Out::of(&*library.profiles()?, Some(account));
    let _guard = lock();
    let before = load(&library.root)?;
    let mut data = before.clone();
    let now = &before.reviews;
    data.pending.retain(|key| {
        let Some((book, profile)) = key.split_once('/') else { return false };
        let review = |of: &BTreeMap<String, BTreeMap<String, Review>>| of.get(book).and_then(|r| r.get(profile)).cloned();
        review(&sent.reviews).is_none() || review(&sent.reviews) != review(now)
    });
    keep(&mut data, |profile| !out.gone.contains(profile));
    if data != before {
        save(&library.root, &data)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ME: &str = "eu@gmail.com";

    fn book() -> String {
        "a".repeat(64)
    }

    fn from(profile: &str, stars: u8, comment: &str, updated_at: i64) -> Data {
        let review = Review { stars, comment: comment.into(), updated_at };
        Data { reviews: [(book(), [(profile.to_string(), review)].into())].into(), ..Data::default() }
    }

    #[test]
    fn every_profile_sees_them_all() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::open_test(root.path());
        put(&library, &book(), 4, "  Muito bom.  ").unwrap();
        let other = crate::profiles::create(&library, "Outro").unwrap();
        crate::profiles::activate(&library, &other.id).unwrap();
        put(&library, &book(), 2, "").unwrap();
        let seen = list(&library, &book()).unwrap();
        assert_eq!(seen.iter().map(|r| (r.name.as_str(), r.stars, r.comment.as_str(), r.current)).collect::<Vec<_>>(),
            [("Outro", 2, "", true), ("Teste", 4, "Muito bom.", false)]);
        // Taken back: it no longer shows, but Drive still has to know.
        put(&library, &book(), 0, "").unwrap();
        assert_eq!(list(&library, &book()).unwrap().len(), 1);
        assert_eq!(local(&library, ME).unwrap().0.reviews[&book()][&other.id].stars, 0);
        assert!(put(&library, &book(), 3, &"x".repeat(LONGEST_COMMENT + 1)).is_err());
    }

    #[test]
    fn the_newest_wins_and_a_change_while_sending_still_waits() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::open_test(root.path());
        let me = library.profiles().unwrap().active.clone().unwrap();
        assert!(!dirty(&library).unwrap());
        put(&library, &book(), 4, "Primeira").unwrap();
        // An older copy of mine, and someone this device does not know yet.
        let mut theirs = from(&me, 1, "Velha", 5);
        theirs.reviews.get_mut(&book()).unwrap().insert("novo".into(), Review { stars: 5, comment: String::new(), updated_at: 9 });
        assert!(apply(&library, ME, &theirs).unwrap());
        let (mine, changed) = local(&library, ME).unwrap();
        assert!(changed);
        assert_eq!(mine.reviews[&book()][&me].comment, "Primeira");
        assert_eq!(mine.reviews[&book()]["novo"].stars, 5);
        put(&library, &book(), 3, "Segunda").unwrap();
        sent(&library, ME, &mine).unwrap();
        assert!(dirty(&library).unwrap());
        sent(&library, ME, &local(&library, ME).unwrap().0).unwrap();
        assert!(!dirty(&library).unwrap());
        // Newer on another device.
        assert!(apply(&library, ME, &from(&me, 1, "Nova", i64::MAX - 1)).unwrap());
        assert_eq!(list(&library, &book()).unwrap()[0].comment, "Nova");
        // The same again changes nothing.
        assert!(!apply(&library, ME, &from(&me, 1, "Nova", i64::MAX - 1)).unwrap());
    }

    #[test]
    fn other_accounts_and_deleted_profiles_stay_out() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::open_test(root.path());
        put(&library, &book(), 4, "").unwrap();
        let me = library.profiles().unwrap().active.clone().unwrap();
        library.profiles().unwrap().profiles[0].account = Some(ME.into());
        // With another account nothing goes, and it keeps waiting for its own.
        let (theirs, changed) = local(&library, "outra@gmail.com").unwrap();
        assert!(theirs.reviews.is_empty() && !changed);
        sent(&library, "outra@gmail.com", &theirs).unwrap();
        assert!(local(&library, ME).unwrap().1);
        // Nor can the other account's file change it.
        assert!(!apply(&library, "outra@gmail.com", &from(&me, 1, "", i64::MAX - 1)).unwrap());

        let other = crate::profiles::create(&library, "Outro").unwrap();
        crate::profiles::activate(&library, &other.id).unwrap();
        crate::profiles::delete(&library, &me).unwrap();
        let (mine, changed) = local(&library, ME).unwrap();
        assert!(mine.reviews.is_empty() && changed);
        sent(&library, ME, &mine).unwrap();
        assert!(load(root.path()).unwrap().reviews.is_empty());
        // The old file still has it: it does not come back.
        apply(&library, ME, &from(&me, 4, "", 9)).unwrap();
        assert!(load(root.path()).unwrap().reviews.is_empty());
    }
}
