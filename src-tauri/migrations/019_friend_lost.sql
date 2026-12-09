-- A friend's catalog or invitation the feed of changes said this account can
-- no longer read. Drive's search takes minutes to notice and would bring it
-- back meanwhile; marked here, it stays out until the feed shows it again.
ALTER TABLE friend_found ADD COLUMN lost INTEGER NOT NULL DEFAULT 0;

PRAGMA user_version = 19;
