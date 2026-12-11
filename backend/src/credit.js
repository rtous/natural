// Prepaid credit: video prices, taking a video's price from the user's credit, and refunds.
// Amounts are integer US cents. The prices must match webapp/js/pricing.js (what the form shows).

import { fail } from "./util.js";

// Cents, by frames: 22 (1 s), 56 (2 s), 73 (3 s), 124 (5 s), 243 (10 s): the 1 s price x1, x1.5,
// x2, x3, x5, rounded to .49 / .99 (webapp/js/pricing.js explains). Not every combination is
// allowed (requests.js, maxFrames).
const PRICES = {
  turbo4: { small: [99, 149, 199, 299, 499],  medium: [149, 199, 299, 449, 749], large: [199, 299, 399, 599, 999] },
  turbo8: { small: [149, 199, 299, 449, 749], medium: [199, 299, 399, 599, 999], large: [299, 449, 599, 899, 1499] },
  full:   { small: [249, 349, 499, 749, 1249], medium: [349, 499, 699, 1049, 1749], large: [499, 749, 999, 1499, 2499] },
};
const FRAMES = [22, 56, 73, 124, 243];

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
