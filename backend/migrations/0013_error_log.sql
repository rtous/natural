-- Errors users ran into, for the admin dashboard (src/errors.js, src/admin.js). The same error again
-- within 10 minutes (same source, message and user) adds to `count` instead of a new row. The cron
-- erases rows after 90 days.
CREATE TABLE error_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  source     TEXT NOT NULL,      -- payment | generation | email | server | browser
  message    TEXT NOT NULL,      -- what went wrong, technical (never shown to users)
  user_id    TEXT,               -- who ran into it, when known (no foreign key: kept when the account goes)
  details    TEXT,               -- JSON: route, Stripe session, request id, page...
  count      INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_at    INTEGER NOT NULL
);
CREATE INDEX error_log_last ON error_log(last_at);

-- When the cron last asked Stripe about a purchase still pending (src/stripe.js, reconcile).
ALTER TABLE credit_purchases ADD COLUMN checked_at INTEGER;
