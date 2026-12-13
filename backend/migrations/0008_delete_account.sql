-- Deleting an account (src/account.js). Its row goes, and with it (ON DELETE CASCADE) its sessions,
-- uploads and requests. What follows is what has to outlive it.

-- Payments are kept, as tax law requires: without the reference to users, so they aren't deleted
-- with it. user_id is then only a random id; the buyer's details are in Stripe, under the session id.
CREATE TABLE credit_purchases_new (
  id             TEXT PRIMARY KEY,          -- Stripe Checkout session id (cs_...)
  user_id        TEXT NOT NULL,             -- the user may have deleted their account
  pack           TEXT NOT NULL,             -- the pack bought (src/stripe.js, PACKS)
  amount_cents   INTEGER NOT NULL,          -- what the user pays
  credit_cents   INTEGER NOT NULL,          -- what is added to their credit
  status         TEXT NOT NULL,             -- pending | paid | expired | failed
  livemode       INTEGER NOT NULL DEFAULT 0,  -- 0: Stripe test mode (sandbox)
  created_at     INTEGER NOT NULL,
  paid_at        INTEGER
);
INSERT INTO credit_purchases_new (id, user_id, pack, amount_cents, credit_cents, status, livemode, created_at, paid_at)
  SELECT id, user_id, pack, amount_cents, credit_cents, status, livemode, created_at, paid_at FROM credit_purchases;
DROP TABLE credit_purchases;
ALTER TABLE credit_purchases_new RENAME TO credit_purchases;
CREATE INDEX credit_purchases_user ON credit_purchases(user_id, created_at);

-- The emails sent in the last days stay counted (src/email.js, sendLink): otherwise signing up and
-- deleting the account again and again would send emails without limit. Their links stop working.
CREATE TABLE email_tokens_new (
  token_hash    TEXT PRIMARY KEY,
  user_id       TEXT REFERENCES users(id) ON DELETE SET NULL,  -- null: account deleted
  address_hash  TEXT,                     -- of a deleted account's address (src/email.js, addressHash)
  kind          TEXT NOT NULL,            -- confirm | reset
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  used_at       INTEGER                   -- reset links work once
);
INSERT INTO email_tokens_new (token_hash, user_id, kind, created_at, expires_at, used_at)
  SELECT token_hash, user_id, kind, created_at, expires_at, used_at FROM email_tokens;
DROP TABLE email_tokens;
ALTER TABLE email_tokens_new RENAME TO email_tokens;
CREATE INDEX email_tokens_user ON email_tokens(user_id, kind, created_at);
CREATE INDEX email_tokens_address ON email_tokens(address_hash, kind, created_at);
CREATE INDEX email_tokens_created ON email_tokens(created_at);

-- The addresses of deleted accounts that had the free credit, so that signing up again doesn't give
-- it again. Only a keyed hash: the address can't be read from it.
CREATE TABLE welcome_claims (
  address_hash  TEXT PRIMARY KEY,         -- src/email.js, addressHash
  created_at    INTEGER NOT NULL          -- when the account was deleted
);
