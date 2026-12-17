// Small helpers shared by the routes.

export class HttpError extends Error {
  constructor(status, message, { logged = false } = {}) {
    super(message);
    this.status = status;
    this.logged = logged; // already in the error log (errors.js)
  }
}

/** Stops the request with an error the user can read (the pages show `error` as it is). */
export function fail(status, message, opts) {
  throw new HttpError(status, message, opts);
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

/** The JSON body of a request. Requiring the JSON type also keeps plain cross-site form posts out. */
export async function readJson(request, maxBytes = 256 * 1024) {
  if (!(request.headers.get("content-type") || "").startsWith("application/json")) fail(415, "Expected JSON.");
  if (Number(request.headers.get("content-length") || 0) > maxBytes) fail(413, "The request is too large.");
  try {
    return await request.json();
  } catch {
    fail(400, "Invalid JSON.");
  }
}

export const now = () => Date.now();

/** A random id: prefix + 16 base-36 characters (~82 bits). */
export function newId(prefix) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return prefix + Array.from(bytes, (b) => (b % 36).toString(36)).join("");
}

export function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(b64) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(b64);
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export const toBase64Url = (bytes) => toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function sha256Hex(text) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  if (crypto.subtle.timingSafeEqual) return crypto.subtle.timingSafeEqual(a, b);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// ---------------------------------------------------------------------------- signed links
// Links the Worker gives out without a session: the reference image for RunPod to download,
// and the webhook RunPod calls when a job ends. Signed with APP_SECRET (HMAC-SHA256).

const keys = new Map();
async function hmacKey(secret) {
  if (!secret) throw new Error("APP_SECRET is not set (README.md, Secrets)");
  if (!keys.has(secret)) {
    keys.set(secret, await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]));
  }
  return keys.get(secret);
}

export async function sign(env, message) {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env.APP_SECRET), new TextEncoder().encode(message));
  return toBase64Url(new Uint8Array(sig));
}

export async function verify(env, message, signature) {
  const expected = new TextEncoder().encode(await sign(env, message));
  return timingSafeEqual(expected, new TextEncoder().encode(signature || ""));
}

/** Where this Worker is reachable, for the links given to RunPod. */
export const origin = (env, request) => env.PUBLIC_URL || new URL(request.url).origin;
