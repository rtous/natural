-- Email confirmation and password reset (src/auth.js, src/email.js).
ALTER TABLE users ADD COLUMN verified_at INTEGER;                    -- when the email was confirmed; null: not yet
ALTER TABLE users ADD COLUMN welcome_due INTEGER NOT NULL DEFAULT 0; -- 1: gets the free credit on confirming
ALTER TABLE users ADD COLUMN welcome_key TEXT;                       -- the address the free credit went to, without its variations
CREATE UNIQUE INDEX users_welcome ON users(welcome_key);             -- one free credit per address
-- Accounts from before don't have to confirm, and get no more credit.
UPDATE users SET verified_at = created_at, welcome_key = email;

-- The links sent by email. Only the token's SHA-256 is stored, as for sessions.
CREATE TABLE email_tokens (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,              -- confirm | reset
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER                     -- reset links work once
);
CREATE INDEX email_tokens_user ON email_tokens(user_id, kind, created_at);
CREATE INDEX email_tokens_created ON email_tokens(created_at);
