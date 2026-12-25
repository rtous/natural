-- The library's two sections: scenes and characters (src/library.js, KINDS). The images already
-- there are all scenes; admins move them on the library page.
ALTER TABLE library ADD COLUMN kind TEXT NOT NULL DEFAULT 'scene';   -- scene | character
