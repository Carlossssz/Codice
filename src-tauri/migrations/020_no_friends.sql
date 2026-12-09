-- Amigos was removed (09/12/2026): reading what friends share needs Google's
-- restricted scope drive.readonly, and with it a paid security review.
-- Migrations 012 to 019 had added it; only test builds ever had it in use.
-- leftovers: this account shared something with friends from this device;
-- the next sync takes it back on Drive (catalog, invitation, access to EPUBs).
ALTER TABLE cloud ADD COLUMN leftovers INTEGER NOT NULL DEFAULT 0;
UPDATE cloud SET leftovers = (EXISTS(SELECT 1 FROM share_catalog) OR EXISTS(SELECT 1 FROM friends));

-- Friends' books downloaded to read here (their files go in Library::open).
DELETE FROM books WHERE friend IS NOT NULL;
ALTER TABLE books DROP COLUMN friend;
ALTER TABLE books DROP COLUMN shared;
ALTER TABLE drive_feed DROP COLUMN friends;
DROP TABLE friends;
DROP TABLE friend_found;
DROP TABLE share_catalog;
DROP TABLE share_thumbs;

PRAGMA user_version = 20;
