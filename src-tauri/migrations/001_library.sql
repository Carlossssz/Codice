CREATE TABLE books (
    id TEXT PRIMARY KEY CHECK(length(id) = 64),
    title TEXT NOT NULL, author TEXT NOT NULL, cover TEXT,
    publisher TEXT NOT NULL, language TEXT NOT NULL, description TEXT NOT NULL,
    added_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE positions (
    book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
    cfi TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE preferences (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), json TEXT NOT NULL);
PRAGMA user_version = 1;
