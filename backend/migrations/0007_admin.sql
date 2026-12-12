-- The admin dashboard (src/admin.js).
-- Who can see it: set by hand with SQL, never by the app (README.md, Admin dashboard).
ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;

-- Daily totals of the requests whose rows the cron has erased, so the all-time numbers don't go
-- down. Only counts: no user, prompt or file.
CREATE TABLE request_stats (
  day      TEXT NOT NULL,       -- UTC, YYYY-MM-DD, when they were requested
  status   TEXT NOT NULL,       -- as requests.status
  kind     TEXT NOT NULL,       -- reference | frames | prompt
  quality  TEXT NOT NULL,       -- turbo4 | turbo8 | full
  size     TEXT NOT NULL,       -- small | medium | large
  n        INTEGER NOT NULL,
  cents    INTEGER NOT NULL,    -- credit spent on them, without refunds
  run_ms   INTEGER NOT NULL,    -- completed ones: time from start to finish, added up
  PRIMARY KEY (day, status, kind, quality, size)
);
