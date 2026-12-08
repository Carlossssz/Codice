-- Collections go to Drive too, in one hidden file ("collections"). As with
-- quotes, each collection and each book in one merges across devices on its
-- own, the newest change winning; a deleted collection or a book taken out
-- of one is remembered so that another device does not bring it back.
-- Times are milliseconds; what existed before counts as old (0).
ALTER TABLE collections ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memberships ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
CREATE TABLE collection_deletions (
    id TEXT PRIMARY KEY NOT NULL,
    deleted_at INTEGER NOT NULL
);
CREATE TABLE membership_removals (
    collection_id TEXT NOT NULL,
    book_id TEXT NOT NULL,
    removed_at INTEGER NOT NULL,
    PRIMARY KEY (collection_id, book_id)
);
-- Whether the collections changed here since they were last sent.
CREATE TABLE collections_sync (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    dirty INTEGER NOT NULL DEFAULT 0
);
INSERT INTO collections_sync(singleton, dirty) VALUES(1, EXISTS(SELECT 1 FROM collections));

PRAGMA user_version = 11;
