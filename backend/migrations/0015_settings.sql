-- Switches the admins set on the admin page (src/settings.js). One row per setting that was ever
-- changed; the others have their default, which is in the code.
CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,       -- JSON
  updated_at  INTEGER NOT NULL
);
