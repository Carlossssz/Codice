-- Friends' libraries. Each account keeps a catalog of its books in its Drive
-- folder, shared with its friends together with each shared EPUB.
-- A book can be kept out of it ("Não compartilhar"); the choice goes to Drive
-- with the book's details, so every device of the account follows it.
ALTER TABLE books ADD COLUMN shared INTEGER NOT NULL DEFAULT 1;

-- Small covers for the catalog, made once from each book's cover.
CREATE TABLE share_thumbs (
    book_id TEXT PRIMARY KEY NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    cover_hash TEXT NOT NULL,
    thumb TEXT
);

-- The catalog on Drive of each account, and the hash of what was last sent.
CREATE TABLE share_catalog (
    account TEXT PRIMARY KEY NOT NULL,
    file_id TEXT NOT NULL,
    hash TEXT
);

-- What the last sync saw: whom the catalog is shared with (outgoing), whose
-- catalog is shared with this account (incoming, with its books), and the
-- people removed here, whose catalogs stay hidden.
CREATE TABLE friends (
    account TEXT NOT NULL,
    email TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    outgoing INTEGER NOT NULL DEFAULT 0,
    catalog_id TEXT,
    catalog_version TEXT,
    books TEXT NOT NULL DEFAULT '[]',
    hidden INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account, email)
);

PRAGMA user_version = 12;
