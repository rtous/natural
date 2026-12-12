// Prepaid credit: video prices, taking a video's price from the user's credit, and refunds.
// Amounts are integer US cents. The prices must match webapp/js/pricing.js (what the form shows).

import { fail } from "./util.js";

// Cents, by frames: 22 (1 s), 56 (2 s), 73 (3 s), 124 (5 s), 243 (10 s)
// (webapp/js/pricing.js explains). Not every combination is allowed (requests.js, maxFrames).
const PRICES = {
  turbo4: { small: [99, 119, 139, 169, 249], medium: [119, 149, 179, 229, 349], large: [149, 199, 249, 329, 549] },
  turbo8: { small: [119, 139, 169, 199, 299], medium: [139, 179, 219, 279, 449], large: [179, 249, 299, 399, 649] },
  full:   { small: [129, 169, 199, 249, 399], medium: [159, 219, 259, 349, 599], large: [199, 299, 369, 549, 899] },
};
const FRAMES = [22, 56, 73, 124, 243];

/** Free credit a new account gets when its email is confirmed (auth.js). "$10" is also written in
 * src/email.js and webapp/: index, signup, new, about, refunds and terms.html. */
export const WELCOME_CENTS = 1000;

/** The size a request is priced as: an explicit height x width counts as the size whose pixel
 * count it doesn't exceed (as webapp/js/pricing.js's tier()). */
export function tier(input) {
  if (input.size) return input.size;
  const px = input.height * input.width;
  if (px <= 320 * 544) return "small";
  if (px <= 480 * 832) return "medium";
  return "large";
}

/** The video's price in cents. checkInput() has already limited frames to FRAMES. */
export function priceCents(input) {
  const i = FRAMES.indexOf(input.frames);
  if (i < 0) throw new Error(`No price for ${input.frames} frames`);
  return PRICES[input.quality][tier(input)][i];
}

/** Takes `cents` from the user's credit, or fails if there isn't enough. One conditional UPDATE,
 * so two requests at once can't both spend the same credit. */
export async function charge(env, userId, cents) {
  const r = await env.DB.prepare("UPDATE users SET credit_cents = credit_cents - ? WHERE id = ? AND credit_cents >= ?")
    .bind(cents, userId, cents).run();
  if (!r.meta.changes) fail(402, "You don't have enough credit for this video.");
}

/** Gives a request's price back to its owner, once: the request's payment is marked refunded
 * first, and only the call that marks it pays back. Returns the row's new payment JSON. */
export async function refund(env, row) {
  const payment = row.payment ? JSON.parse(row.payment) : null;
  if (!payment?.cents || payment.refunded) return row.payment;
  const marked = JSON.stringify({ ...payment, refunded: true });
  const r = await env.DB.prepare(
    "UPDATE requests SET payment = ? WHERE id = ? AND json_extract(payment, '$.refunded') IS NULL",
  ).bind(marked, row.id).run();
  if (r.meta.changes) {
    await env.DB.prepare("UPDATE users SET credit_cents = credit_cents + ? WHERE id = ?").bind(payment.cents, row.user_id).run();
  }
  row.payment = marked;
  return marked;
}
