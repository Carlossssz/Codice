-- Inviting no longer shares the books: the invitation is a file of its own,
-- shared with whom this account invited (invited), and a friend's invitation
-- shared with this account is invited_me. The books are shared once the
-- invited person accepts. people_dirty: a name or a removal not yet on Drive.
ALTER TABLE friends ADD COLUMN invited INTEGER NOT NULL DEFAULT 0;
ALTER TABLE friends ADD COLUMN invited_me INTEGER NOT NULL DEFAULT 0;
ALTER TABLE friends ADD COLUMN people_dirty INTEGER NOT NULL DEFAULT 0;

PRAGMA user_version = 15;
