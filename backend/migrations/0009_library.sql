-- Each user's library of reference images (src/library.js, webapp/library.html): kept until they
-- delete them, unlike uploads, which go with their request. 50 at most per user.
CREATE TABLE library (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,               -- the image in R2: library/<id>.jpg
  thumb_key   TEXT NOT NULL,               -- its preview for the grid: library/<id>_t.jpg
  name        TEXT NOT NULL,               -- the original file's name
  width       INTEGER NOT NULL,            -- of the stored image, read from the JPEG
  height      INTEGER NOT NULL,
  size        INTEGER NOT NULL,            -- bytes, image + preview
  created_at  INTEGER NOT NULL
);
CREATE INDEX library_user ON library(user_id, created_at);
