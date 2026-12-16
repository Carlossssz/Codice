-- Export to Google Drive (16/12/2026). With "Exportar automaticamente" on
-- (the default, `drive_options.auto_export`), every downloaded book goes to
-- Drive, as before. With it off, a book goes only when the user asks (the
-- book's page or the selection): drive_export = 1 until a sync sends it.
ALTER TABLE books ADD COLUMN drive_export INTEGER NOT NULL DEFAULT 0;
CREATE TABLE drive_options (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  auto_export INTEGER NOT NULL DEFAULT 1
);

PRAGMA user_version = 27;
