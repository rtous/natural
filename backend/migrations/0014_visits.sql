-- Visits to a few pages, for the admin dashboard (src/visits.js, src/admin.js): the landing, and the
-- New video and New image forms. Only daily counts, split by whether the visitor was signed in.
CREATE TABLE page_views (
  day        TEXT NOT NULL,       -- UTC, YYYY-MM-DD
  page       TEXT NOT NULL,       -- landing | new-video | new-image
  signed_in  INTEGER NOT NULL,    -- 0 | 1
  views      INTEGER NOT NULL DEFAULT 0,   -- every load of the page
  visitors   INTEGER NOT NULL DEFAULT 0,   -- different visitors that day (page_visitors)
  PRIMARY KEY (day, page, signed_in)
);

-- Who was already counted today, to count visitors once a day: a keyed hash of the day, IP address
-- and browser (no cookie; it can't be turned back into the address, and changes every day). The cron
-- erases them after two days.
CREATE TABLE page_visitors (
  day        TEXT NOT NULL,
  page       TEXT NOT NULL,
  signed_in  INTEGER NOT NULL,
  visitor    TEXT NOT NULL,
  PRIMARY KEY (day, page, signed_in, visitor)
);

-- How often each library image is used: requests (videos and images) made with a copy of it
-- (src/requests.js, insertAndRun). The copy remembers where it came from.
ALTER TABLE uploads ADD COLUMN library_id TEXT;
ALTER TABLE library ADD COLUMN uses INTEGER NOT NULL DEFAULT 0;
ALTER TABLE library ADD COLUMN last_used_at INTEGER;
