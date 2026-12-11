-- Prepaid credit, in US cents. Each video's price is taken from it when the video is requested,
-- and given back if the video fails or is cancelled before it starts (src/requests.js, src/credit.js).
-- There is no way to add credit yet: set it with scripts/demo-users.mjs or SQL.
ALTER TABLE users ADD COLUMN credit_cents INTEGER NOT NULL DEFAULT 0;
