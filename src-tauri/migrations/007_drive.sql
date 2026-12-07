-- Books kept in a Google Drive account. A book whose EPUB is not in the
-- private folder is a preview: cover and details only, downloaded on open.
ALTER TABLE books ADD COLUMN drive_account TEXT;
ALTER TABLE books ADD COLUMN drive_id TEXT;
ALTER TABLE books ADD COLUMN drive_meta_id TEXT;
ALTER TABLE books ADD COLUMN drive_meta_dirty INTEGER NOT NULL DEFAULT 0;

-- The connected account and its folders: "Códice" holds the EPUBs and
-- "Códice/Dados" one JSON file per book with its details and cover.
CREATE TABLE cloud (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    account TEXT NOT NULL,
    folder_id TEXT,
    data_folder_id TEXT
);

-- Drive files of deleted books, sent to the Drive trash on the next sync
-- when the deletion could not reach Drive at once.
CREATE TABLE drive_trash (
    drive_id TEXT PRIMARY KEY,
    account TEXT NOT NULL
);

PRAGMA user_version = 7;
