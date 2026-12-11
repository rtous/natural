-- Credit bought with Stripe Checkout (src/stripe.js). One row per Checkout session: created
-- 'pending' when the user is sent to Stripe, 'paid' (and the credit added) when Stripe's webhook
-- confirms the payment. Amounts in US cents.
CREATE TABLE credit_purchases (
  id             TEXT PRIMARY KEY,          -- Stripe Checkout session id (cs_...)
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pack           TEXT NOT NULL,             -- the pack bought (src/stripe.js, PACKS)
  amount_cents   INTEGER NOT NULL,          -- what the user pays
  credit_cents   INTEGER NOT NULL,          -- what is added to their credit
  status         TEXT NOT NULL,             -- pending | paid | expired | failed
  livemode       INTEGER NOT NULL DEFAULT 0,  -- 0: Stripe test mode (sandbox)
  created_at     INTEGER NOT NULL,
  paid_at        INTEGER
);
CREATE INDEX credit_purchases_user ON credit_purchases(user_id, created_at);
