-- Results saved for character swaps of two library images (src/swaps.js): given to users instead of
-- generating them again. One for each shape of a combination. Managed on the admin page.
CREATE TABLE swaps (
  id            TEXT PRIMARY KEY,           -- a new one when the result is replaced
  scene_id      TEXT NOT NULL REFERENCES library(id) ON DELETE CASCADE,
  character_id  TEXT NOT NULL REFERENCES library(id) ON DELETE CASCADE,
  aspect        TEXT NOT NULL,              -- landscape | portrait | square, from the picture's size
  key           TEXT NOT NULL,              -- the result in R2: swaps/<id>.png
  thumb_key     TEXT NOT NULL,              -- its preview: swaps/<id>_t.jpg
  width         INTEGER NOT NULL,
  height        INTEGER NOT NULL,
  created_at    INTEGER NOT NULL,
  UNIQUE (scene_id, character_id, aspect)
);
CREATE INDEX swaps_character ON swaps(character_id);

-- The saved result a request was given, if any: the same user isn't given it twice.
ALTER TABLE requests ADD COLUMN saved_swap TEXT;

-- What New image starts with for visitors who aren't signed in (src/settings.js), the owner's choice.
INSERT OR IGNORE INTO settings (key, value, updated_at)
  SELECT 'swap_scene', json_quote(id), created_at FROM library WHERE name = 'ref_00004.jpg' LIMIT 1;
INSERT OR IGNORE INTO settings (key, value, updated_at)
  SELECT 'swap_character', json_quote(id), created_at FROM library WHERE name = 'ref_00003.jpeg' LIMIT 1;
