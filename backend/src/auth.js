// Accounts and sessions: email + password (PBKDF2), and a session cookie.
//
// The cookie holds a random token; the database only has its SHA-256, so a leaked table can't be
// used to sign in. HttpOnly (no JavaScript access), Secure, SameSite=Lax (not sent on cross-site
// POSTs, which with the JSON-only API keeps other sites from acting for the user).

import { WELCOME_CENTS } from "./credit.js";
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

/** What the pages see of a user. */
export const publicUser = (u) => ({ name: u.name, email: u.email, plan: u.plan ? JSON.parse(u.plan) : null,
                                    credit_cents: u.credit_cents || 0 });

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

export async function signUp(request, env) {
  const body = await readJson(request);
  const name = String(body.name || "").trim();
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!name) fail(400, "Please enter your name.");
  if (name.length > 100) fail(400, "That name is too long.");
  if (!validEmail(email)) fail(400, "Please enter a valid email address.");
  if (password.length < 8) fail(400, "The password needs at least 8 characters.");
  if (password.length > 200) fail(400, "That password is too long.");
  if (await env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first())
    fail(409, "There is already an account with this email. Sign in instead.");

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const user = {
    id: newId("u_"), email, name, plan: null, created_at: now(), credit_cents: WELCOME_CENTS,
    pw_salt: toBase64(salt), pw_iter: PBKDF2_ITERATIONS,
    pw_hash: toBase64(await hashPassword(password, salt, PBKDF2_ITERATIONS)),
  };
  try {
    await env.DB.prepare(
      "INSERT INTO users (id, email, name, pw_hash, pw_salt, pw_iter, plan, created_at, credit_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(user.id, email, name, user.pw_hash, user.pw_salt, user.pw_iter, null, user.created_at, user.credit_cents).run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e))) fail(409, "There is already an account with this email. Sign in instead.");
    throw e;
  }
  return startSession(env, user);
}

export async function signIn(request, env) {
  const body = await readJson(request);
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!validEmail(email)) fail(400, "Please enter a valid email address.");
  if (!password) fail(400, "Please enter your password.");
  const user = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();
  // Unknown emails get the same message (and similar work), so this can't tell who has an account.
  const salt = user ? fromBase64(user.pw_salt) : new Uint8Array(16);
  const hash = await hashPassword(password.slice(0, 200), salt, user ? user.pw_iter : PBKDF2_ITERATIONS);
  if (!user || !timingSafeEqual(hash, fromBase64(user.pw_hash))) fail(401, "Wrong email or password.");
  return startSession(env, user);
}

export async function signOut(request, env) {
  const token = cookieOf(request, COOKIE);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
  return json({ ok: true }, 200, { "set-cookie": `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` });
}

export async function me(request, env) {
  return json(publicUser(await requireUser(request, env)));
}
