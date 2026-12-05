ALTER TABLE reading_items ADD COLUMN color TEXT;
UPDATE reading_items SET color = '#f4cc55' WHERE excerpt <> '';
PRAGMA user_version = 5;
