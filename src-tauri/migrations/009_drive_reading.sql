-- What else of a book goes to Drive, besides the EPUB: its reading state and
-- its quotes and bookmarks, in the app's hidden Drive folder (appDataFolder).

-- Status and percentage are kept by the page (localStorage) and copied here;
-- the position is in positions. Times are milliseconds; the newest wins.
CREATE TABLE book_state (
    book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
    status TEXT,
    progress INTEGER,
    updated_at INTEGER NOT NULL DEFAULT 0,
    dirty INTEGER NOT NULL DEFAULT 0
);

-- Quotes and bookmarks merge across devices item by item; a deleted one is
-- remembered so that another device does not bring it back.
ALTER TABLE reading_items ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
CREATE TABLE reading_item_deletions (
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    cfi TEXT NOT NULL,
    excerpt TEXT NOT NULL,
    deleted_at INTEGER NOT NULL,
    PRIMARY KEY (book_id, cfi, excerpt)
);
ALTER TABLE books ADD COLUMN items_dirty INTEGER NOT NULL DEFAULT 0;
UPDATE books SET items_dirty = 1 WHERE id IN (SELECT book_id FROM reading_items);

-- The page colors (ink, paper and the saved appearances).
ALTER TABLE preferences ADD COLUMN colors_updated_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE preferences ADD COLUMN colors_dirty INTEGER NOT NULL DEFAULT 0;

-- The app's hidden files on Drive, by name ("<book>.details", "<book>.state",
-- "<book>.items", "colors"), with the version this device last sent or read.
CREATE TABLE drive_files (
    name TEXT PRIMARY KEY,
    account TEXT NOT NULL,
    file_id TEXT NOT NULL,
    version TEXT
);

-- Hidden files are deleted rather than sent to the trash.
ALTER TABLE drive_trash ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;

PRAGMA user_version = 9;
