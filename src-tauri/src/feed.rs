//! Drive's feed of changes: what changed on Drive since it was last read.
//!
//! A sync with nothing new on Drive and nothing to send stops after reading
//! it (one request instead of several). The app's own writes come back in the
//! feed too: those are recognized (the content this device wrote, an EPUB
//! already linked to its book) and do not count.

use rusqlite::{params, OptionalExtension};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::{
    drive::{http_error, valid_id, Client, Result, API},
    library::Library,
};

/// A full sync at least this often, in case the feed missed something.
const FULL_EVERY_MS: i64 = 6 * 60 * 60 * 1000;

pub(crate) fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn exists(library: &Library, sql: &str, args: impl rusqlite::Params) -> Result<bool> {
    library.db()?.query_row(sql, args, |r| r.get(0)).map_err(|e| e.to_string())
}

/// Reads the feed from where it stopped. Returns false when it starts only
/// now (first time on this device): then nothing is known of what came before.
pub(crate) fn read(client: &Client, library: &Library, account: &str) -> Result<bool> {
    let me = account.to_lowercase();
    let base = API.trim_end_matches("/files");
    let saved: Option<String> = library
        .db()?
        .query_row("SELECT token FROM drive_feed WHERE account=?1", [&me], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(mut token) = saved else {
        let start: serde_json::Value = client
            .get(&format!("{base}/changes/startPageToken"))
            .call()
            .map_err(http_error)?
            .into_json()
            .map_err(|e| e.to_string())?;
        let token = start["startPageToken"].as_str().ok_or("O Google Drive não informou as mudanças.")?;
        library
            .db()?
            .execute(
                "INSERT INTO drive_feed(account,token) VALUES(?1,?2) ON CONFLICT(account) DO UPDATE SET token=excluded.token, stale=stale+1",
                params![me, token],
            )
            .map_err(|e| e.to_string())?;
        return Ok(false);
    };
    let folder: Option<String> = library
        .db()?
        .query_row("SELECT folder_id FROM cloud WHERE singleton=1 AND account=?1", [account], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    for _ in 0..100 {
        let mut url = url::Url::parse(&format!("{base}/changes")).map_err(|e| e.to_string())?;
        url.query_pairs_mut()
            .append_pair("pageToken", &token)
            .append_pair("pageSize", "1000")
            .append_pair("spaces", "drive,appDataFolder")
            .append_pair("includeRemoved", "true")
            .append_pair("fields", "nextPageToken,newStartPageToken,changes(fileId,removed,file(trashed,ownedByMe,md5Checksum,appProperties))");
        let page: serde_json::Value = client.get(url.as_str()).call().map_err(http_error)?.into_json().map_err(|e| e.to_string())?;
        let mut stale = false;
        for change in page["changes"].as_array().into_iter().flatten() {
            let Some(id) = change["fileId"].as_str() else { continue };
            stale |= weigh(library, account, folder.as_deref(), id, change)?;
        }
        let next = page["nextPageToken"].as_str().or(page["newStartPageToken"].as_str());
        library
            .db()?
            .execute(
                "UPDATE drive_feed SET stale=stale+?2, token=COALESCE(?3,token) WHERE account=?1",
                params![me, stale as i64, next],
            )
            .map_err(|e| e.to_string())?;
        match page["nextPageToken"].as_str() {
            Some(more) => token = more.to_string(),
            None => break,
        }
    }
    Ok(true)
}

/// Whether one change matters to the sync.
fn weigh(library: &Library, account: &str, folder: Option<&str>, id: &str, change: &serde_json::Value) -> Result<bool> {
    let file = &change["file"];
    if change["removed"] == true || file["trashed"] == true {
        let mut stale = false;
        if folder == Some(id) {
            // The folder "Códice" is gone: the sync looks for it or makes it again.
            library
                .db()?
                .execute("UPDATE cloud SET folder_id=NULL WHERE singleton=1 AND account=?1", [account])
                .map_err(|e| e.to_string())?;
            stale = true;
        }
        return Ok(stale
            || exists(library, "SELECT EXISTS(SELECT 1 FROM books WHERE drive_id=?1)", [id])?
            || exists(library, "SELECT EXISTS(SELECT 1 FROM drive_files WHERE file_id=?1)", [id])?);
    }
    if file["ownedByMe"] != true {
        return Ok(false);
    }
    let kind = file["appProperties"]["codice"].as_str().unwrap_or("");
    let sha = file["appProperties"]["sha"].as_str().filter(|sha| valid_id(sha).is_ok());
    if kind == "profiles" {
        // The list of profiles joins on its own (profiles.rs), without a full sync.
        crate::profiles::seen(library, account, id, file["md5Checksum"].as_str())?;
        return Ok(false);
    }
    // Another profile's data does not concern the profile in use.
    // (The categories and the reviews are every profile's: no mark.)
    if kind != "book" && !crate::drive::SHARED_FILES.contains(&kind) && file["appProperties"]["profile"].as_str().map(String::from) != library.profiles()?.drive_mark() {
        return Ok(false);
    }
    let hidden = match (kind, sha) {
        ("book", Some(sha)) => {
            let linked = exists(library, "SELECT EXISTS(SELECT 1 FROM books WHERE id=?1 AND drive_id=?2)", params![sha, id])?;
            return Ok(!linked);
        }
        ("details" | "state" | "items" | "sessions", Some(sha)) => format!("{sha}.{kind}"),
        ("colors" | "collections" | "categories" | "reviews", _) => kind.to_string(),
        _ => return Ok(false),
    };
    // A hidden file: unless it has the content this device wrote or read.
    let known: Option<(String, Option<String>)> = library
        .db()?
        .query_row("SELECT file_id, version FROM drive_files WHERE name=?1 AND account=?2", params![hidden, account], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(|e| e.to_string())?;
    let same = known.is_some_and(|(known_id, version)| known_id == id && version.as_deref() == file["md5Checksum"].as_str());
    Ok(!same)
}

/// How many changes a full sync has not taken in yet, and whether one is due
/// anyway (none for a while).
pub(crate) fn stale(library: &Library, account: &str) -> Result<(i64, bool)> {
    let row: Option<(i64, i64)> = library
        .db()?
        .query_row("SELECT stale, synced_at FROM drive_feed WHERE account=?1", [account.to_lowercase()], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(match row {
        Some((stale, synced_at)) => (stale, now_ms() - synced_at > FULL_EVERY_MS),
        None => (1, true),
    })
}

/// A full sync took in every change up to `seen`; newer ones stay counted.
pub(crate) fn synced(library: &Library, account: &str, seen: i64) -> Result<()> {
    library
        .db()?
        .execute(
            "UPDATE drive_feed SET stale=stale-?2, synced_at=?3 WHERE account=?1",
            params![account.to_lowercase(), seen, now_ms()],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn own_writes_do_not_count() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::open_test(root.path());
        // Nothing made here: the check that skips a sync runs and says so.
        assert!(!crate::drive::pending(&library).unwrap());
        let me = "eu@gmail.com";
        let sha = "a".repeat(64);
        library
            .db()
            .unwrap()
            .execute("INSERT INTO drive_files(name,account,file_id,version) VALUES(?1,?2,'f1','7')", params![format!("{sha}.state"), me])
            .unwrap();
        let weigh = |change: serde_json::Value| weigh(&library, me, Some("pasta"), change["fileId"].as_str().unwrap(), &change).unwrap();
        let state = |checksum: &str| json!({ "fileId": "f1", "file": { "ownedByMe": true, "md5Checksum": checksum,
            "appProperties": { "codice": "state", "sha": sha } } });
        // The content this device wrote comes back: nothing to do.
        assert!(!weigh(state("7")));
        // Another device wrote it.
        assert!(weigh(state("8")));
        // Something else in the user's Drive, or shared by someone else.
        assert!(!weigh(json!({ "fileId": "x", "file": { "ownedByMe": true } })));
        assert!(!weigh(json!({ "fileId": "y", "file": { "ownedByMe": false, "appProperties": { "codice": "colors" } } })));
        // A hidden file deleted on another device; one this app never knew.
        assert!(weigh(json!({ "fileId": "f1", "removed": true })));
        assert!(!weigh(json!({ "fileId": "z", "removed": true })));
        // The folder "Códice" went to the trash.
        assert!(weigh(json!({ "fileId": "pasta", "file": { "trashed": true } })));
        // The reviews are every profile's.
        assert!(weigh(json!({ "fileId": "r", "file": { "ownedByMe": true, "md5Checksum": "1", "appProperties": { "codice": "reviews" } } })));
        // Another profile's file changed; the list of profiles changed.
        assert!(!weigh(json!({ "fileId": "f9", "file": { "ownedByMe": true, "md5Checksum": "1",
            "appProperties": { "codice": "state", "sha": sha, "profile": "0123456789ab" } } })));
        assert!(!weigh(json!({ "fileId": "p", "file": { "ownedByMe": true, "md5Checksum": "1", "appProperties": { "codice": "profiles" } } })));
        assert!(library.profiles().unwrap().due);
    }

    #[test]
    fn a_sync_takes_in_only_the_changes_it_saw() {
        let root = tempfile::tempdir().unwrap();
        let library = Library::open_test(root.path());

        let me = "eu@gmail.com";
        assert_eq!(stale(&library, me).unwrap(), (1, true));
        library.db().unwrap().execute("INSERT INTO drive_feed(account,token,stale) VALUES(?1,'t',2)", [me]).unwrap();
        let (seen, _) = stale(&library, me).unwrap();
        // A change arrives while the sync runs.
        library.db().unwrap().execute("UPDATE drive_feed SET stale=stale+1", []).unwrap();
        synced(&library, me, seen).unwrap();
        assert_eq!(stale(&library, me).unwrap(), (1, false));
        synced(&library, me, 1).unwrap();
        assert_eq!(stale(&library, me).unwrap(), (0, false));
    }
}
