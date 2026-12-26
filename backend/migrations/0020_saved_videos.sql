-- Videos saved for a first frame (src/saved-videos.js): given to users instead of generating them again.
-- The frame is a library image or the saved result of a character swap. Managed on the admin page.
CREATE TABLE videos (
  id          TEXT PRIMARY KEY,           -- a new one when the video is replaced
  library_id  TEXT UNIQUE REFERENCES library(id) ON DELETE CASCADE,
  swap_id     TEXT UNIQUE REFERENCES swaps(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,              -- in R2: saved-videos/<id>.mp4
  width       INTEGER NOT NULL,
  height      INTEGER NOT NULL,
  seconds     REAL NOT NULL,
  created_at  INTEGER NOT NULL,
  CHECK ((library_id IS NULL) <> (swap_id IS NULL))
);

-- The saved video a request was given, if any (as saved_swap).
ALTER TABLE requests ADD COLUMN saved_video TEXT;
-- The saved swap an upload is a copy of, through the user's request that was given it.
ALTER TABLE uploads ADD COLUMN swap_id TEXT;
