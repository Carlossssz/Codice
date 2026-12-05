ALTER TABLE books ADD COLUMN activity_order INTEGER NOT NULL DEFAULT 0;

UPDATE books
SET activity_order = rank.activity
FROM (
    SELECT id, ROW_NUMBER() OVER (ORDER BY added_at, rowid) AS activity
    FROM books
) AS rank
WHERE books.id = rank.id;

CREATE INDEX books_activity_order ON books(activity_order DESC);
PRAGMA user_version = 6;
