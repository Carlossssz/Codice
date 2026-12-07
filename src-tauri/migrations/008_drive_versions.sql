-- The Drive version of each book's details file when this device last sent
-- or read it. A different version on Drive means another device changed the
-- details, and the next sync brings them here.
ALTER TABLE books ADD COLUMN drive_meta_version TEXT;

PRAGMA user_version = 8;
