-- PDF import (14/12/2026): each book says which kind of file it is, so that a
-- preview of a book kept in Google Drive knows it too. The file in the private
-- folder is "<sha>.epub" or "<sha>.pdf".
ALTER TABLE books ADD COLUMN format TEXT NOT NULL DEFAULT 'epub';

PRAGMA user_version = 24;
