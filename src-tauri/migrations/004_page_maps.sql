CREATE TABLE page_maps (
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    layout_key TEXT NOT NULL,
    map_json TEXT NOT NULL,
    PRIMARY KEY (book_id, layout_key)
);
PRAGMA user_version = 4;
