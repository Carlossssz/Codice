-- Books another profile brought in came without their link to Drive, and the
-- feed's shortcut kept the full sync that finds it from running: one now.
UPDATE drive_feed SET stale=stale+1;
PRAGMA user_version = 28;
