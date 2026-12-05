CREATE TABLE reading_items (
    id INTEGER PRIMARY KEY,
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    cfi TEXT NOT NULL,
    label TEXT NOT NULL,
    excerpt TEXT NOT NULL DEFAULT '',
    UNIQUE (book_id, cfi, excerpt)
);
PRAGMA user_version = 3;
