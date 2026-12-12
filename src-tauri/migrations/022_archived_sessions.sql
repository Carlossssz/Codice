-- Reading sessions of books no longer in the library (12/12/2026): deleting a
-- book took its sessions with it, and the reading time of all time (Tempo de
-- leitura) and the days won went down. They stay here, on this device, for
-- the statistics of all books; a book's own statistics leave them out.
CREATE TABLE archived_sessions (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL, -- no longer in books
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    seconds INTEGER NOT NULL,
    pages INTEGER NOT NULL,
    fraction REAL NOT NULL
);

PRAGMA user_version = 22;
