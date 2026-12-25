-- A description of each library image, written by the admins on the library page. Only they get it
-- (src/library.js, list). Empty until they fill it in.
ALTER TABLE library ADD COLUMN description TEXT NOT NULL DEFAULT '';
