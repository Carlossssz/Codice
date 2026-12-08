-- When a book was marked as read (milliseconds), shown in the library as
-- "Lido · dez 2026". It travels with the reading state to Drive. Books
-- already read take the time of their last change.
ALTER TABLE book_state ADD COLUMN finished_at INTEGER;
UPDATE book_state SET finished_at = updated_at
 WHERE status = 'Lidos' OR (status IS NULL AND progress = 100);

PRAGMA user_version = 10;
