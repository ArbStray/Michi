-- contexts.auto_inject: the auto-inject flag 0008 retired and every write
-- since has stored as 0. No index, trigger or view names it, and it is in no
-- UNIQUE or foreign key, so SQLite (3.35+) drops it in place. Old backups that
-- still carry it import as before: routes/backup.ts reads the fields it knows.
ALTER TABLE contexts DROP COLUMN auto_inject;
