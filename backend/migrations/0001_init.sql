-- Accounts, sessions, uploaded reference images and video requests. Times are ms since 1970.

CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  pw_hash     TEXT NOT NULL,              -- PBKDF2-SHA256, base64
  pw_salt     TEXT NOT NULL,              -- base64
  pw_iter     INTEGER NOT NULL,
  plan        TEXT,                       -- JSON {name, price, since}; null: no plan (payments come later)
  created_at  INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash  TEXT PRIMARY KEY,           -- SHA-256 of the cookie's token: a leaked table can't sign in
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX sessions_expires ON sessions(expires_at);

CREATE TABLE uploads (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key           TEXT NOT NULL,            -- in the R2 bucket
  content_type  TEXT NOT NULL,
  size          INTEGER NOT NULL,
  used          INTEGER NOT NULL DEFAULT 0,   -- 1 once a request uses it; unused ones are deleted after a day
  created_at    INTEGER NOT NULL
);
CREATE INDEX uploads_user ON uploads(user_id, created_at);
CREATE INDEX uploads_unused ON uploads(used, created_at);

CREATE TABLE requests (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at     INTEGER NOT NULL,
  started_at     INTEGER,
  finished_at    INTEGER,
  status         TEXT NOT NULL,           -- queued | running | completed | failed | cancelled
  progress       REAL NOT NULL DEFAULT 0,
  stage          TEXT,                    -- from the endpoint's progress updates (runpod/README.md#progress)
  step           INTEGER,
  steps          INTEGER,
  error          TEXT,
  input          TEXT NOT NULL,           -- JSON: the endpoint's input, without the images
  reference      TEXT NOT NULL,           -- JSON {name, width, height, thumb}
  payment        TEXT,                    -- JSON {amount}; null while payments are off
  output         TEXT,                    -- JSON {width, height, frames, seconds}
  upload_key     TEXT,                    -- the reference image in R2
  runpod_job_id  TEXT,
  video_key      TEXT,                    -- the mp4 in R2
  checked_at     INTEGER,                 -- last time its RunPod status was read
  deleted_at     INTEGER                  -- removed by the user: hidden and its files deleted, but kept
                                          -- two days so it still counts toward the daily limit
);
CREATE INDEX requests_user ON requests(user_id, created_at);
CREATE INDEX requests_status ON requests(status, created_at);
