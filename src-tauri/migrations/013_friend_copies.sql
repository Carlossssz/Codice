-- A friend's book downloaded to read: it stays on the friend's shelf, out of
-- the library, of the widgets and of this account's Drive, until the user adds
-- it to the library (friend = NULL). The friend's e-mail, in lower case.
ALTER TABLE books ADD COLUMN friend TEXT;

PRAGMA user_version = 13;
