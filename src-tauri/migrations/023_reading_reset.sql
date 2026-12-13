-- Reading time reset (Tempo de leitura › Zerar, 13/12/2026): every session
-- here is deleted, and the moment is kept so that older sessions coming back
-- from Drive (each book's "<sha>.sessions") are left out. The emptied lists
-- are sent again.
CREATE TABLE reading_reset (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    at INTEGER NOT NULL -- ms
);

PRAGMA user_version = 23;
