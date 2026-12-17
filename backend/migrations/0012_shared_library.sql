-- The site's library of reference images (src/library.js, webapp/library.html): one for everyone,
-- managed by admins, picked from in the New video form. Unlike 0009's (one per user, dropped by 0010).
CREATE TABLE library (
  id          TEXT PRIMARY KEY,
  key         TEXT NOT NULL,               -- the image in R2: library/<id>.jpg
  thumb_key   TEXT NOT NULL,               -- its preview for the grid: library/<id>_t.jpg
  name        TEXT NOT NULL,               -- shown to users; the original file's name until renamed
  width       INTEGER NOT NULL,            -- of the stored image, read from the JPEG
  height      INTEGER NOT NULL,
  size        INTEGER NOT NULL,            -- bytes, image + preview
  added_by    TEXT REFERENCES users(id) ON DELETE SET NULL,   -- the admin who added it
  created_at  INTEGER NOT NULL
);
CREATE INDEX library_created ON library(created_at);
