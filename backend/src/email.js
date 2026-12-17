// Emails with a link: confirming an address, and resetting a password. Sent with Cloudflare Email
// Sending (the EMAIL binding in wrangler.jsonc; README.md, Email).

import { logAndFail } from "./errors.js";
import { fail, now, origin, sha256Hex, sign, toBase64Url } from "./util.js";

const FROM = { name: "Mandy Videos", email: "no-reply@mandyvideos.com" };
const REPLY_TO = "support@mandyvideos.com";
const HOUR = 3600e3;

// The user's name isn't used: anyone can type any address and any "name" on the sign-up page, so it
// would let them write to strangers from our address.
const KINDS = {
  confirm: {
    page: "confirm", validMs: 72 * HOUR,
    subject: "Confirm your email",
    intro: "Confirm your email address to get your $10 of free credit.",
    button: "Confirm my email",
    note: "The link works for 3 days. If you didn't create a Mandy Videos account, ignore this email.",
  },
  reset: {
    page: "reset", validMs: HOUR,
    subject: "Reset your password",
    intro: "Someone, hopefully you, asked to reset the password of your Mandy Videos account.",
    button: "Choose a new password",
    note: "The link works once, for 1 hour. If it wasn't you, ignore this email: your password stays as it is.",
  },
};

const PAUSE_MS = 60e3;        // between two emails of a kind to the same user
const MAX_PER_USER = 5;       // of a kind, per 24 h
const MAX_PER_DAY = 1000;     // all users together (MAX_EMAILS_PER_DAY): 3,000 a month are included in the plan

function html({ intro, button, note }, link) {
  return `<!doctype html><html lang="en"><body style="margin:0;padding:24px;background:#f5f5f5;font-family:Inter,Arial,sans-serif;color:#111">
<div style="max-width:440px;margin:0 auto;padding:32px;background:#fff;border-radius:16px">
<p style="margin:0 0 20px;font-size:18px;font-weight:600">Mandy Videos</p>
<p style="margin:0 0 24px;font-size:15px;line-height:1.5">${intro}</p>
<p style="margin:0 0 24px"><a href="${link}" style="display:inline-block;padding:12px 20px;background:#111;color:#fff;border-radius:10px;font-size:15px;font-weight:600;text-decoration:none">${button}</a></p>
<p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#666">${note}</p>
<p style="margin:0;font-size:12px;line-height:1.5;color:#666;word-break:break-all">If the button doesn't work, open this address: ${link}</p>
</div></body></html>`;
}

/** Sends the user a link of this kind. Fails (429) when too many were sent, or (502) when it can't be sent. */
export async function sendLink(env, request, user, kind) {
  const t = now();
  const { last, n } = await env.DB.prepare(
    "SELECT MAX(created_at) AS last, COUNT(*) AS n FROM email_tokens WHERE (user_id = ? OR address_hash = ?) AND kind = ? AND created_at > ?",
  ).bind(user.id, await addressHash(env, user.email), kind, t - 24 * HOUR).first();
  if (last && t - last < PAUSE_MS) fail(429, "We've just sent you an email. Please wait a minute before asking for another.");
  if (n >= MAX_PER_USER) fail(429, "We've sent you several emails today. Please check your spam folder, or write to support@mandyvideos.com.");
  const all = await env.DB.prepare("SELECT COUNT(*) AS n FROM email_tokens WHERE created_at > ?").bind(t - 24 * HOUR).first("n");
  if (all >= (Number(env.MAX_EMAILS_PER_DAY) || MAX_PER_DAY)) {
    await logAndFail(env, 503, "We can't send emails right now. Please try again later.", "email",
      `Email limit reached: ${all} in 24 h (MAX_EMAILS_PER_DAY)`, { user_id: user.id, kind });
  }

  const k = KINDS[kind];
  const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const hash = await sha256Hex(token);
  await env.DB.prepare("INSERT INTO email_tokens (token_hash, user_id, kind, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(hash, user.id, kind, t, t + k.validMs).run();
  // After the #, so the token never reaches a server's log; the page sends it in a POST, so that
  // mail scanners that only open links don't use it up.
  const link = `${origin(env, request)}/${k.page}#${token}`;
  try {
    await env.EMAIL.send({ to: user.email, from: FROM, replyTo: REPLY_TO, subject: k.subject,
                           html: html(k, link), text: `${k.intro}\n\n${k.button}: ${link}\n\n${k.note}\n` });
  } catch (e) {
    // It doesn't count: the user can try again at once.
    await env.DB.prepare("DELETE FROM email_tokens WHERE token_hash = ?").bind(hash).run();
    await logAndFail(env, 502, "We couldn't send the email. Please check the address, or try again in a few minutes.",
      "email", `Sending the ${kind} email failed: ${e.code || ""} ${e.message || e}`.replace(/  +/g, " "), { user_id: user.id, kind });
  }
}

/** The user a link is for, or null when it's unknown, expired or used. */
export async function tokenUser(env, token, kind) {
  return env.DB.prepare(
    `SELECT u.* FROM email_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = ? AND t.kind = ? AND t.expires_at > ? AND t.used_at IS NULL`,
  ).bind(await sha256Hex(String(token || "")), kind, now()).first();
}

/** Marks a link used. False when it already was: of two calls at once, only one goes on. */
export async function useToken(env, token) {
  const r = await env.DB.prepare("UPDATE email_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL")
    .bind(now(), await sha256Hex(String(token))).run();
  return r.meta.changes > 0;
}

// ---------------------------------------------------------------------------- addresses

/** The address without its variations, to give the free credit once: name+x@gmail.com and
 * n.a.m.e@gmail.com are the same inbox as name@gmail.com. */
export function plainAddress(email) {
  let [name, domain] = email.toLowerCase().split("@");
  name = name.split("+")[0] || name;
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") name = name.replace(/\./g, "");
  return `${name}@${domain}`;
}

/** What is kept of a deleted account's address (account.js): the same for its variations, and
 * unreadable without APP_SECRET. */
export const addressHash = (env, email) => sign(env, `address:${plainAddress(email)}`);

// The best-known throwaway inboxes. There are thousands: this only stops the easy ones.
const THROWAWAY = new Set(`10minutemail.com 1secmail.com burnermail.io discard.email dispostable.com dropmail.me emailondeck.com
  fakeinbox.com getnada.com grr.la guerrillamail.com guerrillamail.net guerrillamail.org guerrillamailblock.com inboxkitten.com
  mail.tm mailcatch.com maildrop.cc mailinator.com mailnesia.com minuteinbox.com mintemail.com moakt.com mohmal.com mytemp.email
  nada.email sharklasers.com spamgourmet.com temp-mail.io temp-mail.org tempail.com tempmail.com tempmail.net tempmailo.com
  throwawaymail.com trashmail.com trashmail.de yopmail.com yopmail.fr yopmail.net`.split(/\s+/));
export const isThrowaway = (email) => THROWAWAY.has(email.split("@")[1]);
