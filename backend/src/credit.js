// Prepaid credit: video prices, taking a video's price from the user's credit, and refunds.
// Amounts are integer US cents. The prices must match webapp/js/pricing.js (what the form shows).

import { fail } from "./util.js";

// Cents, by frames: 22 (1 s), 56 (2 s), 73 (3 s), 124 (5 s), 243 (10 s)
// (webapp/js/pricing.js explains). Not every combination is allowed (requests.js, maxFrames).
const PRICES = {
  turbo4: { small: [49, 59, 69, 89, 129], medium: [59, 79, 89, 119, 179], large: [79, 99, 129, 169, 279] },
  turbo8: { small: [59, 69, 89, 99, 149], medium: [69, 89, 109, 139, 229], large: [89, 129, 149, 199, 329] },
  full:   { small: [69, 89, 99, 129, 199], medium: [79, 109, 129, 179, 299], large: [99, 149, 189, 279, 449] },
};
const FRAMES = [22, 56, 73, 124, 243];

// Images, by quality (the owner's decisions, 2026-12-17 and 19): Low (turbo4) is free, Medium (full)
// $0.39 at any size, Max (the video model, src/requests.js imageJob) $0.59 to $0.99 by size. As webapp/js/pricing.js, IMAGE_PRICES.
const IMAGE_PRICES = {
  turbo4: { small: 0, medium: 0, large: 0 },
  full: { small: 39, medium: 39, large: 39 },
  max: { small: 59, medium: 79, large: 99 },
};

/** An image's price in cents. */
export const imagePriceCents = (input) => IMAGE_PRICES[input.quality][input.size];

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
export async function charge(env, userId, cents, what = "video") {
  if (!cents) return;
  const r = await env.DB.prepare("UPDATE users SET credit_cents = credit_cents - ? WHERE id = ? AND credit_cents >= ?")
    .bind(cents, userId, cents).run();
  if (!r.meta.changes) fail(402, `You don't have enough credit for this ${what}.`);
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
