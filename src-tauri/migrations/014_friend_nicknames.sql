-- The name the user gave a friend, in place of their Google name or e-mail.
-- Kept in Drive too (the hidden file "friends"), with the removed friends.
ALTER TABLE friends ADD COLUMN nickname TEXT NOT NULL DEFAULT '';

PRAGMA user_version = 14;
