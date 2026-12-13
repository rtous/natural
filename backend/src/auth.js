// Accounts and sessions: email + password (PBKDF2), and a session cookie.
//
// The cookie holds a random token; the database only has its SHA-256, so a leaked table can't be
// used to sign in. HttpOnly (no JavaScript access), Secure, SameSite=Lax (not sent on cross-site
// POSTs, which with the JSON-only API keeps other sites from acting for the user).

import { WELCOME_CENTS } from "./credit.js";
import { addressHash, isThrowaway, plainAddress, sendLink, tokenUser, useToken } from "./email.js";
import { fail, fromBase64, json, newId, now, readJson, sha256Hex, timingSafeEqual, toBase64, toBase64Url } from "./util.js";

const COOKIE = "sid";
const SESSION_DAYS = 30;
// The Workers runtime allows at most 100,000 PBKDF2 iterations. Each user's count is stored, so
// it can change later without breaking existing passwords.
const PBKDF2_ITERATIONS = 100_000;

async function hashPassword(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254;

function checkPassword(password) {
  if (password.length < 8) fail(400, "The password needs at least 8 characters.");
  if (password.length > 200) fail(400, "That password is too long.");
}

/** A new password's columns: pw_salt, pw_iter, pw_hash. */
async function passwordColumns(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { pw_salt: toBase64(salt), pw_iter: PBKDF2_ITERATIONS,
           pw_hash: toBase64(await hashPassword(password, salt, PBKDF2_ITERATIONS)) };
}

export async function passwordMatches(user, password) {
  const hash = await hashPassword(password.slice(0, 200), fromBase64(user.pw_salt), user.pw_iter);
  return timingSafeEqual(hash, fromBase64(user.pw_hash));
}

/** What the pages see of a user. welcome_cents: the free credit they get on confirming their email.
 * admin: only there for admins; it shows the Admin button (admin.js checks is_admin itself). */
export const publicUser = (u) => ({ name: u.name, email: u.email, plan: u.plan ? JSON.parse(u.plan) : null,
                                    credit_cents: u.credit_cents || 0, verified: !!u.verified_at,
                                    welcome_cents: u.welcome_due ? WELCOME_CENTS : 0,
                                    ...(u.is_admin ? { admin: true } : {}) });

function cookieOf(request, name) {
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

async function startSession(env, user) {
  const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const t = now();
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256Hex(token), user.id, t, t + SESSION_DAYS * 86400e3).run();
  return json(publicUser(user), 200, {
    "set-cookie": `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`,
  });
}

/** The signed-in user (a users row), or null. */
export async function sessionUser(request, env) {
  const token = cookieOf(request, COOKIE);
  if (!token) return null;
  return env.DB.prepare(
    "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?",
  ).bind(await sha256Hex(token), now()).first();
}

export async function requireUser(request, env) {
  const user = await sessionUser(request, env);
  if (!user) fail(401, "Please sign in.");
  return user;
}

/** POST /api/auth/signup. The free credit comes later, when the email is confirmed. */
export async function signUp(request, env, ctx) {
  const body = await readJson(request);
  const name = String(body.name || "").trim();
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!name) fail(400, "Please enter your name.");
  if (name.length > 100) fail(400, "That name is too long.");
  if (!validEmail(email)) fail(400, "Please enter a valid email address.");
  if (isThrowaway(email)) fail(400, "Please use a permanent email address.");
  checkPassword(password);
  if (await env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first())
    fail(409, "There is already an account with this email. Sign in instead.");

  const user = {
    id: newId("u_"), email, name, plan: null, created_at: now(), credit_cents: 0, welcome_due: 1,
    ...(await passwordColumns(password)),
  };
  try {
    await env.DB.prepare(
      "INSERT INTO users (id, email, name, pw_hash, pw_salt, pw_iter, plan, created_at, welcome_due) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(user.id, email, name, user.pw_hash, user.pw_salt, user.pw_iter, null, user.created_at, user.welcome_due).run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e))) fail(409, "There is already an account with this email. Sign in instead.");
    throw e;
  }
  // If it can't be sent, the page has a button to send it again.
  ctx.waitUntil(sendLink(env, request, user, "confirm").catch((e) => console.error(`Sign-up ${user.id}: ${e.message}`)));
  return startSession(env, user);
}

/** Marks the user's email as confirmed and gives the free credit, once per user and per address
 * (plainAddress), also after deleting the account that had it (welcome_claims). Returns the cents given. */
async function markVerified(env, user) {
  await env.DB.prepare("UPDATE users SET verified_at = ? WHERE id = ? AND verified_at IS NULL").bind(now(), user.id).run();
  if (!user.welcome_due) return 0;
  try {
    const r = await env.DB.prepare(
      `UPDATE users SET welcome_due = 0, welcome_key = ?, credit_cents = credit_cents + ? WHERE id = ? AND welcome_due = 1
       AND NOT EXISTS (SELECT 1 FROM welcome_claims WHERE address_hash = ?)`,
    ).bind(plainAddress(user.email), WELCOME_CENTS, user.id, await addressHash(env, user.email)).run();
    if (r.meta.changes) return WELCOME_CENTS;
  } catch (e) {
    if (!/UNIQUE/i.test(String(e))) throw e; // another account with a variation of this address already had it
  }
  await env.DB.prepare("UPDATE users SET welcome_due = 0 WHERE id = ?").bind(user.id).run();
  return 0;
}

const BAD_LINK = "This link has expired or isn't valid.";

/** POST /api/auth/confirm {token}: from the email's link, signed in or not. Opening it again is fine. */
export async function confirm(request, env) {
  const { token } = await readJson(request);
  const user = await tokenUser(env, token, "confirm");
  if (!user) fail(400, BAD_LINK);
  const given = await markVerified(env, user);
  return json({ already: !!user.verified_at, given_cents: given });
}

/** POST /api/auth/resend: the confirmation email again, to the signed-in user. */
export async function resend(request, env) {
  const user = await requireUser(request, env);
  if (user.verified_at) fail(409, "Your email is already confirmed.");
  await sendLink(env, request, user, "confirm");
  return json({ ok: true });
}

/** POST /api/auth/forgot {email}: emails a reset link. The answer is always the same, and doesn't
 * wait for the email, so it can't tell who has an account. */
export async function forgot(request, env, ctx) {
  const email = String((await readJson(request)).email || "").trim().toLowerCase();
  if (!validEmail(email)) fail(400, "Please enter a valid email address.");
  ctx.waitUntil((async () => {
    const user = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();
    if (user) await sendLink(env, request, user, "reset");
  })().catch((e) => console.error(`Password reset: ${e.message}`)));
  return json({ ok: true });
}

/** POST /api/auth/reset {token, password}: sets the password, signs out everywhere else, signs in here.
 * Having received the link also confirms the email. */
export async function reset(request, env) {
  const body = await readJson(request);
  const password = String(body.password || "");
  checkPassword(password);
  const user = await tokenUser(env, body.token, "reset");
  if (!user || !(await useToken(env, body.token))) fail(400, BAD_LINK);
  const pw = await passwordColumns(password);
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET pw_hash = ?, pw_salt = ?, pw_iter = ? WHERE id = ?").bind(pw.pw_hash, pw.pw_salt, pw.pw_iter, user.id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id),
    env.DB.prepare("UPDATE email_tokens SET used_at = ? WHERE user_id = ? AND kind = 'reset' AND used_at IS NULL").bind(now(), user.id),
  ]);
  await markVerified(env, user);
  return startSession(env, await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first());
}

export async function signIn(request, env) {
  const body = await readJson(request);
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!validEmail(email)) fail(400, "Please enter a valid email address.");
  if (!password) fail(400, "Please enter your password.");
  const user = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();
  // Unknown emails get the same message (and similar work), so this can't tell who has an account.
  if (!user) await hashPassword(password.slice(0, 200), new Uint8Array(16), PBKDF2_ITERATIONS);
  if (!user || !(await passwordMatches(user, password))) fail(401, "Wrong email or password.");
  return startSession(env, user);
}

/** The header that removes the session cookie. */
export const SIGNED_OUT = { "set-cookie": `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` };

export async function signOut(request, env) {
  const token = cookieOf(request, COOKIE);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
  return json({ ok: true }, 200, SIGNED_OUT);
}

export async function me(request, env) {
  return json(publicUser(await requireUser(request, env)));
}
