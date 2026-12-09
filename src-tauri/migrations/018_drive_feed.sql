-- Drive's feed of changes, for the whole sync (it was read for friends only).
-- token: where the feed was last read. stale: counts changes the feed showed
-- that a full sync has not taken in yet (0 = nothing new on Drive).
-- synced_at: when a full sync last ended well (ms). friends: counts changes
-- to friends' files, so that Amigos knows when to read them again.
CREATE TABLE drive_feed (
    account TEXT PRIMARY KEY NOT NULL,
    token TEXT NOT NULL,
    stale INTEGER NOT NULL DEFAULT 1,
    synced_at INTEGER NOT NULL DEFAULT 0,
    friends INTEGER NOT NULL DEFAULT 0
);

DROP TABLE friend_changes;

PRAGMA user_version = 18;
