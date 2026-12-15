//! Reading sessions, for the statistics: each sitting with a book, how long
//! it was read and how many pages were turned. The reader records the one in
//! progress as it goes (same id, longer each time); Drive joins the copies of
//! each device session by session (`<sha>.sessions`), keeping the longest
//! version of each. A session is never deleted alone: it goes with its book,
//! or all of them with "Zerar tempo de leitura" (reading_reset), after which
//! older ones coming back from Drive are left out.

use crate::library::{Library, Result};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Session {
    pub id: String,
    #[serde(rename = "startedAt")]
    pub started_at: i64,
    #[serde(rename = "endedAt")]
    pub ended_at: i64,
    pub seconds: i64,
    pub pages: i64,
    pub fraction: f64,
}

/// A session of a book, as the app lists them.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct BookSession {
    #[serde(rename = "bookId")]
    pub book_id: String,
    #[serde(flatten)]
    pub session: Session,
}

fn valid(session: &Session) -> bool {
    !session.id.is_empty()
        && session.id.len() <= 64
        && session.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        && session.started_at > 0
        && session.started_at <= session.ended_at
        && (0..=24 * 3600).contains(&session.seconds)
        && session.seconds * 1000 <= session.ended_at - session.started_at + 1000
        && (0..=100_000).contains(&session.pages)
        && session.fraction.is_finite()
        && (0.0..=1.0).contains(&session.fraction)
}

/// Keeps the session, or its longer version: the longest wins.
fn upsert(tx: &rusqlite::Transaction, book_id: &str, session: &Session) -> Result<usize> {
    tx.execute(
        "INSERT INTO reading_sessions(id,book_id,started_at,ended_at,seconds,pages,fraction)
         SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE EXISTS(SELECT 1 FROM books WHERE id=?2)
           AND ?3 >= COALESCE((SELECT at FROM reading_reset WHERE id=1), 0)
         ON CONFLICT(id) DO UPDATE SET ended_at=excluded.ended_at, seconds=excluded.seconds, pages=excluded.pages, fraction=excluded.fraction
         WHERE reading_sessions.book_id=excluded.book_id AND (excluded.seconds, excluded.ended_at, excluded.pages) > (reading_sessions.seconds, reading_sessions.ended_at, reading_sessions.pages)",
        params![session.id, book_id, session.started_at, session.ended_at, session.seconds, session.pages, session.fraction],
    )
    .map_err(err)
}

impl Library {
    pub fn record_session(&self, book_id: &str, session: &Session) -> Result<()> {
        if !valid(session) {
            return Err("Sessão de leitura inválida.".into());
        }
        let mut db = self.db()?;
        let tx = db.transaction().map_err(err)?;
        if upsert(&tx, book_id, session)? > 0 {
            tx.execute("UPDATE books SET sessions_dirty=1 WHERE id=?1", [book_id]).map_err(err)?;
        }
        tx.commit().map_err(err)
    }

    /// Every reading session deleted, of the books here and of those deleted
    /// before; from [at] on, older ones are no longer taken from Drive. Each
    /// book's list goes to Drive again, empty.
    pub fn reset_sessions(&self, at: i64) -> Result<()> {
        let mut db = self.db()?;
        let tx = db.transaction().map_err(err)?;
        tx.execute("DELETE FROM reading_sessions", []).map_err(err)?;
        tx.execute("DELETE FROM archived_sessions", []).map_err(err)?;
        tx.execute("INSERT INTO reading_reset(id,at) VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET at=excluded.at", [at]).map_err(err)?;
        tx.execute("UPDATE books SET sessions_dirty=1", []).map_err(err)?;
        tx.commit().map_err(err)
    }

    /// The sessions of a book, or of every book, oldest first.
    /// The sessions of a book or, with none, of all books, those of books
    /// deleted from the library included (archived_sessions).
    pub fn sessions(&self, book_id: Option<&str>) -> Result<Vec<BookSession>> {
        let db = self.db()?;
        let mut query = db
            .prepare(
                "SELECT book_id,id,started_at,ended_at,seconds,pages,fraction FROM reading_sessions WHERE ?1 IS NULL OR book_id=?1
                 UNION ALL SELECT book_id,id,started_at,ended_at,seconds,pages,fraction FROM archived_sessions a
                 WHERE ?1 IS NULL AND NOT EXISTS (SELECT 1 FROM reading_sessions r WHERE r.id=a.id)
                 ORDER BY 3, 2",
            )
            .map_err(err)?;
        let rows = query
            .query_map([book_id], |r| {
                Ok(BookSession {
                    book_id: r.get(0)?,
                    session: Session { id: r.get(1)?, started_at: r.get(2)?, ended_at: r.get(3)?, seconds: r.get(4)?, pages: r.get(5)?, fraction: r.get(6)? },
                })
            })
            .map_err(err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)
    }
}

#[tauri::command]
pub fn record_reading_session(state: State<Library>, book_id: String, session: Session) -> Result<()> {
    state.record_session(&book_id, &session)
}

#[tauri::command]
pub fn reset_reading_sessions(state: State<Library>) -> Result<()> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(err)?.as_millis() as i64;
    state.reset_sessions(now)
}

#[tauri::command]
pub fn list_reading_sessions(state: State<Library>, book_id: Option<String>) -> Result<Vec<BookSession>> {
    state.sessions(book_id.as_deref())
}

/// A book's sessions as they go to Drive.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SessionsData {
    pub version: u32,
    pub id: String,
    pub sessions: Vec<Session>,
}

/// This device's sessions of a book, in a fixed order, and whether they
/// changed since they were sent.
pub fn local_sessions(library: &Library, id: &str) -> Result<(SessionsData, bool)> {
    let dirty: bool = library
        .db()?
        .query_row("SELECT sessions_dirty FROM books WHERE id=?1", [id], |r| r.get::<_, i64>(0))
        .optional()
        .map_err(err)?
        .is_some_and(|dirty| dirty != 0);
    let mut sessions: Vec<Session> = library.sessions(Some(id))?.into_iter().map(|s| s.session).collect();
    sessions.sort_by(|a, b| a.id.cmp(&b.id));
    Ok((SessionsData { version: 1, id: id.into(), sessions }, dirty))
}

/// Joins the sessions from another device with the ones here.
pub fn apply_sessions(library: &Library, data: &SessionsData) -> Result<bool> {
    let mut db = library.db()?;
    let tx = db.transaction().map_err(err)?;
    let mut changed = 0;
    for session in data.sessions.iter().filter(|session| valid(session)) {
        changed += upsert(&tx, &data.id, session)?;
    }
    tx.commit().map_err(err)?;
    Ok(changed > 0)
}

/// Sent: unless a session changed again meanwhile.
pub fn sessions_sent(library: &Library, sent: &SessionsData) -> Result<()> {
    let (now, _) = local_sessions(library, &sent.id)?;
    if now.sessions == sent.sessions {
        library.db()?.execute("UPDATE books SET sessions_dirty=0 WHERE id=?1", [&sent.id]).map_err(err)?;
    }
    Ok(())
}

/// A database's whole reading time, in seconds (books deleted from the
/// library included), and when it last changed: the end of its last session,
/// or the reset, in ms.
pub(crate) fn reading_total(db: &rusqlite::Connection) -> rusqlite::Result<(i64, i64)> {
    db.query_row(
        "SELECT COALESCE((SELECT SUM(seconds) FROM reading_sessions),0)
              + COALESCE((SELECT SUM(seconds) FROM archived_sessions a WHERE NOT EXISTS(SELECT 1 FROM reading_sessions r WHERE r.id=a.id)),0),
                MAX(COALESCE((SELECT MAX(ended_at) FROM reading_sessions),0), COALESCE((SELECT MAX(ended_at) FROM archived_sessions),0),
                    COALESCE((SELECT at FROM reading_reset WHERE id=1),0))",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
}

/// A database's reading time in one book, and the end of its last session.
pub(crate) fn book_time(db: &rusqlite::Connection, book_id: &str) -> rusqlite::Result<(i64, i64)> {
    db.query_row(
        "SELECT COALESCE(SUM(seconds),0), COALESCE(MAX(ended_at),0) FROM reading_sessions WHERE book_id=?1",
        [book_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
}

/// The total a profile shares with the account's other profiles (its
/// hidden "stats" file), for the ranking.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct StatsData {
    pub version: u32,
    pub seconds: i64,
    #[serde(rename = "lastAt")]
    pub last_at: i64,
}
